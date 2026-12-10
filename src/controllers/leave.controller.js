// Leave requests. Every request needs admin approval (no fixed limit).
const mongoose = require('mongoose');
const Leave = require('../models/Leave');
const User = require('../models/User');
const Settings = require('../models/Settings');
const { ApiError } = require('../utils/ApiError');
const { localParts, datesBetween } = require('../utils/time');
const { notify, notifyAdmins } = require('../services/notify');

const range = (l) => (l.from === l.to ? l.from : `${l.from} to ${l.to}`);

const MAX_BACKDATE_DAYS = 2; // can ask for leave up to 2 days in the past (e.g. sudden illness)
const MAX_DAYS = 30; // one request can cover at most 30 days

function daysAgo(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d - n)).toISOString().slice(0, 10);
}

async function leaveOr404(id) {
  if (!mongoose.isValidObjectId(id)) throw new ApiError(400, 'Invalid id');
  const leave = await Leave.findById(id);
  if (!leave) throw new ApiError(404, 'Leave request not found');
  return leave;
}

// POST /api/leaves   { from, to?, type, reason }
async function apply(req, res) {
  const { from, type, reason } = req.valid;
  const to = type === 'half' ? from : req.valid.to || from;
  if (to < from) throw new ApiError(400, '"To" date cannot be before "from" date');

  const settings = await Settings.get();
  const today = localParts(new Date(), settings.timezone).date;
  if (from < daysAgo(today, MAX_BACKDATE_DAYS)) {
    throw new ApiError(400, `Leave can only be requested up to ${MAX_BACKDATE_DAYS} days in the past`);
  }
  const dates = datesBetween(from, to);
  if (dates.length > MAX_DAYS) throw new ApiError(400, `One request can cover at most ${MAX_DAYS} days`);

  // No two pending/approved requests on the same dates.
  const clash = await Leave.findOne({ user: req.user._id, status: { $in: ['pending', 'approved'] }, from: { $lte: to }, to: { $gte: from } });
  if (clash) throw new ApiError(409, `You already have a ${clash.status} leave from ${clash.from} to ${clash.to}`);

  const leave = await Leave.create({
    user: req.user._id, from, to, type, reason, days: type === 'half' ? 0.5 : dates.length,
  });
  await notifyAdmins({
    type: 'leave_request',
    title: 'Leave request',
    body: `${req.user.name} asked for ${type === 'half' ? 'a half day' : `${leave.days} day(s)`} leave (${range(leave)}): ${reason}`,
    data: { screen: 'leave', leaveId: leave._id },
  });
  res.status(201).json({ success: true, message: 'Leave request sent to admin', leave: leave.toPublic(req.user) });
}

// GET /api/leaves/me?status=
async function mine(req, res) {
  const filter = { user: req.user._id };
  if (req.valid.status) filter.status = req.valid.status;
  const leaves = await Leave.find(filter).sort({ from: -1 });
  res.json({ success: true, count: leaves.length, leaves: leaves.map((l) => l.toPublic(req.user)) });
}

// DELETE /api/leaves/:id   (employee cancels while still pending)
async function cancel(req, res) {
  const leave = await leaveOr404(req.params.id);
  if (String(leave.user) !== String(req.user._id)) throw new ApiError(403, 'This is not your leave request');
  if (leave.status !== 'pending') throw new ApiError(400, `Only pending requests can be cancelled (this one is ${leave.status})`);
  leave.status = 'cancelled';
  await leave.save();
  res.json({ success: true, message: 'Leave request cancelled', leave: leave.toPublic(req.user) });
}

// GET /api/leaves?status=pending&user=<id>   (admin)
async function list(req, res) {
  const { status, user } = req.valid;
  const filter = {};
  if (status) filter.status = status;
  if (user) filter.user = user;
  const leaves = await Leave.find(filter).sort({ status: 1, from: 1 }).populate('user', 'name designation');
  res.json({ success: true, count: leaves.length, leaves: leaves.map((l) => l.toPublic()) });
}

// POST /api/leaves/:id/approve | /reject   { note? }   (admin)
async function decide(req, res) {
  const approve = req.path.endsWith('/approve');
  const leave = await leaveOr404(req.params.id);
  if (leave.status !== 'pending') throw new ApiError(400, `This request is already ${leave.status}`);

  leave.status = approve ? 'approved' : 'rejected';
  leave.decidedBy = req.user._id;
  leave.decidedAt = new Date();
  leave.adminNote = req.valid.note;
  await leave.save();
  await notify(leave.user, {
    type: 'leave_decided',
    title: approve ? 'Leave approved' : 'Leave rejected',
    body: `Your leave for ${range(leave)} was ${approve ? 'approved' : 'rejected'}${leave.adminNote ? `: ${leave.adminNote}` : '.'}`,
    data: { screen: 'leave', leaveId: leave._id },
  });
  const user = await User.findById(leave.user);
  res.json({ success: true, message: approve ? 'Leave approved' : 'Leave rejected', leave: leave.toPublic(user) });
}

module.exports = { apply, mine, cancel, list, decide };
