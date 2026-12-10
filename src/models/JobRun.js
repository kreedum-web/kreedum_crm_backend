// Remembers which scheduled jobs already ran, e.g. "check-in reminder for 2026-12-10".
// The unique key means a reminder is sent ONCE even if the server restarts
// or (later) two copies of the server run at the same time.
const mongoose = require('mongoose');

const jobRunSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    ranAt: { type: Date, default: Date.now },
  },
  { versionKey: false }
);
// Keep 30 days of history, then delete automatically.
jobRunSchema.index({ ranAt: 1 }, { expireAfterSeconds: 30 * 24 * 3600 });

const JobRun = mongoose.model('JobRun', jobRunSchema);

// Returns true the first time it's called with a key, false every time after.
async function claimOnce(key) {
  try {
    await JobRun.create({ key });
    return true;
  } catch (err) {
    if (err.code === 11000) return false;
    throw err;
  }
}

module.exports = { JobRun, claimOnce };
