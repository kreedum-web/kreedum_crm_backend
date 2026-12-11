// One document per employee per day they checked in.
// Days with NO document (absent, weekly off, holiday) are worked out when the
// calendar is requested, so no nightly job is needed.
const mongoose = require('mongoose');

// Details captured at check-in and at check-out.
const punchSchema = new mongoose.Schema(
  {
    time: { type: Date, required: true }, // server time, never the phone's
    minutes: { type: Number }, // minutes since midnight in office time, e.g. 750 = 12:30
    lat: Number,
    lng: Number,
    accuracy: Number, // GPS accuracy in metres reported by the phone
    distanceMeters: Number, // distance from the shop
    photoUrl: String, // selfie taken at this moment
    faceScore: Number, // similarity to the registered face (0–1)
  },
  { _id: false }
);

const attendanceSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    date: { type: String, required: true }, // 'YYYY-MM-DD' in office timezone
    checkIn: punchSchema,
    checkOut: punchSchema,
    // present | late | half_day are set automatically at check-in.
    // The admin can also set absent / leave / weekly_off / holiday manually.
    status: {
      type: String,
      enum: ['present', 'late', 'half_day', 'absent', 'leave', 'weekly_off', 'holiday'],
      required: true,
    },
    workedMinutes: { type: Number },
    onOffDay: { type: Boolean, default: false }, // worked on their weekly off or a holiday
    photosDeletedAt: { type: Date }, // selfies removed from Cloudinary after the retention period

    // If the admin changes anything, we keep a note of who and why.
    adminEdit: {
      by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      at: Date,
      note: String,
      previousStatus: String,
    },
  },
  { timestamps: true }
);

// An employee can only have ONE attendance record per date.
attendanceSchema.index({ user: 1, date: 1 }, { unique: true });
attendanceSchema.index({ date: 1 });

module.exports = mongoose.model('Attendance', attendanceSchema);
