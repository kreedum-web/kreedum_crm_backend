// App-wide settings the admin can change. There is only ever ONE settings document.
const mongoose = require('mongoose');

const settingsSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'global', unique: true },
    timezone: { type: String, default: 'Asia/Kolkata' },

    // Attendance rules (24-hour "HH:mm").
    shiftStart: { type: String, default: '11:00' }, // when the shift begins
    lateAfter: { type: String, default: '12:30' }, // check-in after this = Late
    halfDayAfter: { type: String, default: '14:00' }, // check-in after this = Half day

    // Where check-in is allowed. Admin sets the shop's coordinates.
    // Until lat/lng are set, location is recorded but not enforced.
    office: {
      name: { type: String, default: 'Krishna Plaza, Aminabad' },
      lat: { type: Number },
      lng: { type: Number },
      radiusMeters: { type: Number, default: 150 },
    },

    // How similar the check-in face must be to the registered face (0–1).
    // Higher = stricter. Tune after real testing: if genuine employees get
    // rejected, lower it a little; if it ever accepts the wrong person, raise it.
    faceMatchThreshold: { type: Number, default: 0.7, min: 0.3, max: 0.99 },

    // Daily reminder notifications.
    remindersEnabled: { type: Boolean, default: true },
    checkInReminderAt: { type: String, default: '12:00' }, // to those not checked in yet
    checkOutReminderAt: { type: String, default: '20:30' }, // to those who forgot to check out
  },
  { timestamps: true }
);

// Returns the settings, creating them with defaults the first time.
settingsSchema.statics.get = async function get() {
  return this.findOneAndUpdate(
    { key: 'global' },
    { $setOnInsert: { key: 'global' } },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
  );
};

module.exports = mongoose.model('Settings', settingsSchema);
