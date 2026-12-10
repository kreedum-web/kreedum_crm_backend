// Things a logged-in person does on their own account.
const { ApiError } = require('../utils/ApiError');
const { WEEK_DAYS } = require('../utils/time');

// GET /api/me
async function getMe(req, res) {
  res.json({ success: true, user: req.user.toPublic() });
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
  // TODO (notifications step): push a notification to admin here.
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

module.exports = { getMe, saveFcmToken, requestWeeklyOff, cancelWeeklyOffRequest };
