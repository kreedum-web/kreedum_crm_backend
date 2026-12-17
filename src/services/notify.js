// One function to notify people: saves to their in-app list AND sends a phone push.
//
//   await notify(userId, { type: 'ticket_assigned', title: 'New ticket T-12', body: '...', data: { ticketId } })
//   await notifyAdmins({ ... }, { except: req.user._id })
//
// It never throws. If something goes wrong it logs the error and the main
// action (assigning a ticket, approving leave...) still succeeds.
const User = require('../models/User');
const Notification = require('../models/Notification');
const push = require('./push');

// Notifications that change someone's ticket list (the widget reloads after them).
const WIDGET_TYPES = /^(ticket_|follow_up_due)/;

// FCM only accepts string values in `data`.
function stringify(data = {}) {
  return Object.fromEntries(Object.entries(data).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]));
}

// Options: alarm (ring with the alarm sound), tag (replace earlier push with same tag),
// inbox: false (push only, don't add to the in-app list, for repeating alarms).
// channel: Android channel with its own sound (e.g. 'checkin_admin_v1', see push.js).
async function notifyUsers(userIds, { type, title, body, data = {}, alarm = false, tag, inbox = true, channel }) {
  try {
    const ids = [...new Set(userIds.filter(Boolean).map(String))];
    if (!ids.length) return [];

    const users = await User.find({ _id: { $in: ids }, status: 'active' }).select('+fcmToken');
    const payload = stringify({ ...data, type });

    return await Promise.all(users.map(async (user) => {
      const n = inbox ? await Notification.create({ user: user._id, type, title, body, data: payload }) : null;
      if (user.fcmToken) {
        // Each person separately: one failing phone must not stop the others.
        try {
          const result = await push.send(user.fcmToken, {
            title, body, alarm, tag, channel,
            data: { ...payload, ...(n ? { notificationId: String(n._id) } : {}) },
          });
          // Ticket news: also nudge the home-screen widget to reload (silent push).
          if (result.ok && WIDGET_TYPES.test(type)) {
            push.send(user.fcmToken, { silent: true, data: { type: 'widget_refresh' } }).catch(() => {});
          }
          if (result.ok && n) {
            n.pushed = true;
            await n.save();
          } else if (result.deadToken) {
            // Phone token no longer valid: forget it. The app sends a fresh one next time it opens.
            user.fcmToken = undefined;
            await user.save();
          }
        } catch (err) {
          console.error(`push to ${user.name} failed:`, err.message);
        }
      }
      return n;
    }));
  } catch (err) {
    console.error('notify failed:', err.message);
    return [];
  }
}

const notify = (userId, msg) => notifyUsers([userId], msg);

// All active admins, optionally skipping the person who did the action.
async function notifyAdmins(msg, { except } = {}) {
  try {
    const admins = await User.find({ role: 'admin', status: 'active' });
    const ids = admins.map((a) => a._id).filter((id) => String(id) !== String(except));
    return notifyUsers(ids, msg);
  } catch (err) {
    console.error('notifyAdmins failed:', err.message);
    return [];
  }
}

module.exports = { notify, notifyUsers, notifyAdmins };
