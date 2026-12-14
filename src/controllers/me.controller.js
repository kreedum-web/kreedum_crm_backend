// Things a logged-in person does on their own account.
const { ApiError } = require('../utils/ApiError');
const { WEEK_DAYS } = require('../utils/time');
const { notifyAdmins } = require('../services/notify');
const { assertOurPhoto } = require('../utils/cloudinary');
const Settings = require('../models/Settings');
const { lockState } = require('../services/nightLock');

// GET /api/me
// Also returns the night-lock state, so the app knows whether to show the lock screen.
async function getMe(req, res) {
  const settings = req.settings || (await Settings.get());
  res.json({ success: true, user: req.user.toPublic(), lock: lockState(settings, req.user) });
}

// POST /api/me/unlock-request   { reason? }   (locked employee asks admin to open the app)
async function requestUnlock(req, res) {
  const user = req.user;
  const settings = req.settings || (await Settings.get());
  const lock = lockState(settings, user);
  if (!lock.locked) return res.json({ success: true, message: 'The app is already open' });
  if (user.lastUnlockRequestAt && Date.now() - user.lastUnlockRequestAt < 5 * 60000) {
    throw new ApiError(429, 'Request already sent. Please wait a few minutes before asking again.');
  }
  user.lastUnlockRequestAt = new Date();
  await user.save();
  const reason = (req.valid?.reason || '').trim();
  await notifyAdmins({
    type: 'unlock_request',
    title: `${user.name} wants to use the app tonight`,
    body: reason ? `Reason: ${reason}` : 'Open their profile to unlock the app for them.',
    data: { employeeId: String(user._id) },
  });
  res.json({ success: true, message: 'Request sent to admin' });
}

// PUT /api/me/fcm-token   { fcmToken }   (the app calls this after login)
async function saveFcmToken(req, res) {
  req.user.fcmToken = req.valid.fcmToken;
  await req.user.save();
  res.json({ success: true });
}

// POST /api/me/weekly-off   { day: 0-6 }
// First time: set directly. After that: becomes a request the admin approves.
async function requestWeeklyOff(req, res) {
  const { day } = req.valid;
  const user = req.user;
  user.weeklyOff = user.weeklyOff || {};

  if (user.weeklyOff.day === undefined || user.weeklyOff.day === null) {
    user.weeklyOff.day = day;
    await user.save();
    return res.json({ success: true, message: `Weekly off set to ${WEEK_DAYS[day]}`, user: user.toPublic() });
  }
  if (user.weeklyOff.day === day) throw new ApiError(400, `${WEEK_DAYS[day]} is already your weekly off`);

  user.weeklyOff.requestedDay = day;
  user.weeklyOff.requestedAt = new Date();
  await user.save();
  await notifyAdmins({
    type: 'weekly_off_request',
    title: 'Weekly off change request',
    body: `${user.name} wants to change weekly off from ${WEEK_DAYS[user.weeklyOff.day]} to ${WEEK_DAYS[day]}.`,
    data: { screen: 'employee', employeeId: user._id },
  });
  res.json({ success: true, message: `Request to change weekly off to ${WEEK_DAYS[day]} sent to admin`, user: user.toPublic() });
}

// DELETE /api/me/weekly-off/request   (cancel a pending change)
async function cancelWeeklyOffRequest(req, res) {
  const user = req.user;
  if (user.weeklyOff?.requestedDay === undefined || user.weeklyOff?.requestedDay === null) {
    throw new ApiError(400, 'No pending weekly off request');
  }
  user.weeklyOff.requestedDay = undefined;
  user.weeklyOff.requestedAt = undefined;
  await user.save();
  res.json({ success: true, user: user.toPublic() });
}

// PUT /api/me/photo   { photoUrl }   (my profile picture)
async function setPhoto(req, res) {
  assertOurPhoto(req.valid.photoUrl);
  req.user.photoUrl = req.valid.photoUrl;
  await req.user.save();
  res.json({ success: true, user: req.user.toPublic() });
}

// DELETE /api/me/photo   (go back to using the face photo)
async function clearPhoto(req, res) {
  req.user.photoUrl = undefined;
  await req.user.save();
  res.json({ success: true, user: req.user.toPublic() });
}

// DELETE /api/me/fcm-token   (the app calls this on logout, so the phone stops getting pushes)
async function clearFcmToken(req, res) {
  req.user.fcmToken = undefined;
  await req.user.save();
  res.json({ success: true });
}

module.exports = { requestUnlock, setPhoto, clearPhoto, clearFcmToken, getMe, saveFcmToken, requestWeeklyOff, cancelWeeklyOffRequest };
