// Ring: admin makes phones ring with the alarm sound until each person taps it.
const mongoose = require('mongoose');
const Ring = require('../models/Ring');
const User = require('../models/User');
const { Ticket, ACTIVE } = require('../models/Ticket');
const { ApiError } = require('../utils/ApiError');
const { notifyUsers } = require('../services/notify');

const short = (text, n = 80) => (text && text.length > n ? `${text.slice(0, n - 1)}…` : text);

// POST /api/rings   { all? | userIds? | ticketId?, message? }   (admin)
async function createRing(req, res) {
  const { all, userIds, ticketId, message } = req.valid;
  const me = req.user;
  let kind;
  let ticket = null;
  let people;

  if (ticketId) {
    kind = 'ticket';
    ticket = await Ticket.findById(ticketId);
    if (!ticket || ticket.deletedAt) throw new ApiError(404, 'Ticket not found');
    if (!ACTIVE.includes(ticket.status)) throw new ApiError(400, 'This ticket is not active');
    people = await User.find({ _id: { $in: ticket.assigneeIds() }, status: 'active' });
  } else if (all) {
    kind = 'all';
    people = await User.find({ role: 'employee', status: 'active' });
  } else {
    kind = 'people';
    people = await User.find({ _id: { $in: userIds }, status: 'active' });
  }
  people = people.filter((u) => String(u._id) !== String(me._id)); // never ring yourself
  if (!people.length) throw new ApiError(400, ticket ? 'The assignee is you or not active' : 'Nobody to ring');

  const withPhone = await User.find({ _id: { $in: people.map((u) => u._id) } }).select('+fcmToken');
  const hasPhone = new Set(withPhone.filter((u) => u.fcmToken).map((u) => String(u._id)));

  const ring = await Ring.create({
    from: me._id,
    kind,
    ticket: ticket?._id,
    message,
    recipients: people.map((u) => ({ user: u._id, name: u.name, delivered: hasPhone.has(String(u._id)) })),
  });

  const title = ticket ? `🔔 Reminder: T-${ticket.number}` : `🔔 ${me.name} is calling you`;
  const body = [message, ticket ? short(ticket.title, 80) : null].filter(Boolean).join(' · ') || 'Tap to stop the alarm';
  await notifyUsers(people.map((u) => u._id), {
    type: 'ring',
    title,
    body,
    data: { ringId: String(ring._id), ...(ticket ? { ticketId: String(ticket._id), screen: 'ticket' } : {}) },
    alarm: true,
    tag: `ring-${ring._id}`,
  });

  const missing = people.length - hasPhone.size;
  res.status(201).json({
    success: true,
    message: `Ringing ${people.length} ${people.length === 1 ? 'person' : 'people'}${missing ? ` (${missing} not reachable: app not opened since install)` : ''}`,
    ring: ring.toPublic(),
  });
}

// POST /api/rings/:id/seen   (the person whose phone rang)
async function markSeen(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new ApiError(400, 'Invalid id');
  const ring = await Ring.findById(req.params.id);
  if (!ring) throw new ApiError(404, 'Not found');
  const me = ring.recipients.find((r) => String(r.user) === String(req.user._id));
  if (!me) throw new ApiError(403, 'This ring was not for you');
  if (!me.seenAt) {
    me.seenAt = new Date();
    await ring.save();
    // Tell the admin who rang (a normal notification, no alarm).
    const seen = ring.recipients.filter((r) => r.seenAt).length;
    await notifyUsers([ring.from], {
      type: 'ring_seen',
      title: `${req.user.name} saw your ring`,
      body: ring.recipients.length > 1 ? `${seen} of ${ring.recipients.length} have seen it` : (ring.message || 'Tapped the alarm'),
      data: { ringId: String(ring._id), screen: 'ring' },
    });
  }
  res.json({ success: true, ring: { id: ring._id, ticketId: ring.ticket, message: ring.message } });
}

// GET /api/rings   (admin) – recent rings with who has seen them
async function listRings(req, res) {
  const rings = await Ring.find({}).sort({ createdAt: -1 }).limit(req.valid.limit);
  res.json({ success: true, rings: rings.map((r) => r.toPublic()) });
}

// GET /api/rings/:id   (admin)
async function getRing(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new ApiError(400, 'Invalid id');
  const ring = await Ring.findById(req.params.id);
  if (!ring) throw new ApiError(404, 'Not found');
  res.json({ success: true, ring: ring.toPublic() });
}

module.exports = { createRing, markSeen, listRings, getRing };
