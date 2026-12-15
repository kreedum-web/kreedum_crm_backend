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
    // Tuned for the app's face model (face_detection_tflite, 256-number embeddings,
    // whose authors suggest 0.34 as the "same person" cut-off). 0.45 is a bit stricter.
    // If genuine employees get rejected, lower it a little; if it ever accepts the
    // wrong person, raise it. The admin can change it in the app's settings.
    faceMatchThreshold: { type: Number, default: 0.45, min: 0.3, max: 0.99 },

    // Check-in/out selfies are deleted from Cloudinary after this many days
    // (keeps the free Cloudinary plan from filling up). Face photos are kept.
    selfieRetentionDays: { type: Number, default: 30, min: 7, max: 365 },

    // Daily reminder notifications.
    remindersEnabled: { type: Boolean, default: true },
    checkInReminderAt: { type: String, default: '12:00' }, // to those not checked in yet
    checkOutReminderAt: { type: String, default: '20:30' }, // to those who forgot to check out

    // Task accept alarm: a ticket assigned to someone rings on their phone every
    // N minutes until they tap Accept. Only rings between From and Until (no 3 am alarms).
    acceptAlarmEnabled: { type: Boolean, default: true },
    acceptAlarmEveryMinutes: { type: Number, default: 2, min: 1, max: 60 },
    acceptAlarmFrom: { type: String, default: '09:00' },
    acceptAlarmUntil: { type: String, default: '21:00' },
    // Not accepted after this many minutes: admins (and whoever assigned it) are told, once.
    acceptEscalateAfterMinutes: { type: Number, default: 30, min: 5, max: 1440 },

    // Night lock: employees can't use the app between these times (office time).
    // The app opens again by itself at nightUnlockAt. Admin can open it for one person.
    nightLockEnabled: { type: Boolean, default: false },
    nightLockAt: { type: String, default: '21:00' },
    nightUnlockAt: { type: String, default: '08:00' },

    // Deleted tickets stay in the trash this many days, then are deleted for good.
    trashRetentionDays: { type: Number, default: 30, min: 1, max: 365 },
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
