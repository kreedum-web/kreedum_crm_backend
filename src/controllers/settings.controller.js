// Attendance rules and office location.
const Settings = require('../models/Settings');
const { ApiError } = require('../utils/ApiError');
const { checkTimeOrder } = require('../validators/schemas');

function toPublic(s) {
  return { timezone: s.timezone, shiftStart: s.shiftStart, lateAfter: s.lateAfter, halfDayAfter: s.halfDayAfter, office: s.office, faceMatchThreshold: s.faceMatchThreshold,
    remindersEnabled: s.remindersEnabled, selfieRetentionDays: s.selfieRetentionDays, checkInReminderAt: s.checkInReminderAt, checkOutReminderAt: s.checkOutReminderAt,
    acceptAlarmEnabled: s.acceptAlarmEnabled, acceptAlarmEveryMinutes: s.acceptAlarmEveryMinutes, acceptAlarmFrom: s.acceptAlarmFrom,
    acceptAlarmUntil: s.acceptAlarmUntil, acceptEscalateAfterMinutes: s.acceptEscalateAfterMinutes,
    nightLockEnabled: s.nightLockEnabled, nightLockAt: s.nightLockAt, nightUnlockAt: s.nightUnlockAt,
    trashRetentionDays: s.trashRetentionDays, updatedAt: s.updatedAt };
}

// GET /api/settings   (everyone; the app needs these to show rules)
async function get(_req, res) {
  const s = await Settings.get();
  res.json({ success: true, settings: toPublic(s) });
}

// PATCH /api/settings   (admin)
async function update(req, res) {
  const s = await Settings.get();
  const { office, ...times } = req.valid;
  // Check the new times together with the current ones BEFORE changing anything.
  const next = { shiftStart: s.shiftStart, lateAfter: s.lateAfter, halfDayAfter: s.halfDayAfter, ...times };
  if (!checkTimeOrder(next)) {
    throw new ApiError(400, 'Times must be in order: shift start ≤ late after < half day after');
  }
  const lockAt = times.nightLockAt ?? s.nightLockAt;
  const unlockAt = times.nightUnlockAt ?? s.nightUnlockAt;
  if (lockAt === unlockAt) throw new ApiError(400, 'Night lock and unlock times must be different');
  Object.assign(s, times);
  if (office) s.office = { ...s.office.toObject(), ...office };
  await s.save();
  res.json({ success: true, settings: toPublic(s) });
}

module.exports = { get, update };
