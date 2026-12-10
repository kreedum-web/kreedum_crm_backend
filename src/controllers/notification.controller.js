// The bell icon: list, unread count, mark as read, and a test push.
const mongoose = require('mongoose');
const Notification = require('../models/Notification');
const { ApiError } = require('../utils/ApiError');
const { notify } = require('../services/notify');

// GET /api/notifications?unread=true&page=1&limit=30
async function list(req, res) {
  const { unread, page, limit } = req.valid;
  const filter = { user: req.user._id };
  if (unread) filter.read = false;
  const [total, unreadCount, items] = await Promise.all([
    Notification.countDocuments(filter),
    Notification.countDocuments({ user: req.user._id, read: false }),
    Notification.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit),
  ]);
  res.json({ success: true, total, unreadCount, page, limit, notifications: items.map((n) => n.toPublic()) });
}

// GET /api/notifications/unread-count   (for the red badge on the bell)
async function unreadCount(req, res) {
  const count = await Notification.countDocuments({ user: req.user._id, read: false });
  res.json({ success: true, unreadCount: count });
}

// POST /api/notifications/:id/read
async function markRead(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new ApiError(400, 'Invalid id');
  const n = await Notification.findOne({ _id: req.params.id, user: req.user._id });
  if (!n) throw new ApiError(404, 'Notification not found');
  if (!n.read) {
    n.read = true;
    n.readAt = new Date();
    await n.save();
  }
  res.json({ success: true, notification: n.toPublic() });
}

// POST /api/notifications/read-all
async function markAllRead(req, res) {
  const result = await Notification.updateMany({ user: req.user._id, read: false }, { $set: { read: true, readAt: new Date() } });
  res.json({ success: true, updated: result.modifiedCount ?? 0 });
}

// POST /api/notifications/test   (send yourself a test push to check the setup)
async function sendTest(req, res) {
  const [n] = await notify(req.user._id, {
    type: 'test',
    title: 'Test notification',
    body: `Hi ${req.user.name}, push notifications are working.`,
  });
  res.json({ success: true, savedInApp: Boolean(n), pushedToPhone: Boolean(n?.pushed),
    hint: n?.pushed ? undefined : 'Not pushed: check the app has sent its FCM token and the server has Firebase configured.' });
}

module.exports = { list, unreadCount, markRead, markAllRead, sendTest };
