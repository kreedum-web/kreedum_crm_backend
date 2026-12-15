// One document per person who can log in: the admin(s) and every employee.
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const govIdUtil = require('../utils/govId');

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    // Phone number is the login ID. Stored as 10 digits, e.g. "9876543210".
    phone: { type: String, required: true, unique: true, trim: true },
    email: { type: String, trim: true, lowercase: true },
    // Never store the real password, only a bcrypt hash of it.
    // `select: false` means it is NOT returned by queries unless asked for.
    passwordHash: { type: String, required: true, select: false },

    role: { type: String, enum: ['admin', 'employee'], default: 'employee' },
    designation: { type: String, trim: true }, // e.g. "Sales Executive"
    department: { type: String, trim: true }, // e.g. "Sales"
    joinedOn: { type: Date },

    // active = can use the app, blocked = cannot log in at all.
    status: { type: String, enum: ['active', 'blocked'], default: 'active' },
    blockedReason: { type: String },
    blockedAt: { type: Date },

    // Weekly off: 0 = Sunday ... 6 = Saturday.
    // Employee asks for a change -> stored in `requestedDay` until admin approves.
    weeklyOff: {
      day: { type: Number, min: 0, max: 6 },
      requestedDay: { type: Number, min: 0, max: 6 },
      requestedAt: { type: Date },
    },

    // Government ID PHOTO (Aadhaar / PAN / … card) for paperwork. Uploaded once,
    // stored protected in Cloudinary (no public link), kept permanently and NEVER
    // changed or deleted: there is no API to replace or remove it.
    govIdPhoto: {
      idType: { type: String }, // aadhaar | pan | voter_id | driving_licence | passport | other
      publicId: { type: String },
      format: { type: String },
      uploadedAt: { type: Date },
      uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    },

    // (Older version) government ID NUMBER, encrypted. No longer collected, kept for
    // anyone who was added with one.
    govId: {
      type: { type: String },
      last4: { type: String },
      enc: { type: String, select: false },
      hash: { type: String, select: false },
      setAt: { type: Date },
      setBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    },

    // Profile photo chosen by the person. If empty, the approved face photo is used.
    photoUrl: { type: String },

    // Face registration for check-in (photo is kept: admin needs it to approve).
    face: {
      status: { type: String, enum: ['none', 'pending', 'approved', 'rejected'], default: 'none' },
      embedding: { type: [Number], select: false },
      photoUrl: { type: String },
      registeredAt: { type: Date },
      decidedAt: { type: Date }, // when admin approved/rejected
      rejectedReason: { type: String },
    },

    // The one phone this employee is allowed to use (device binding).
    deviceId: { type: String },
    // Firebase token used to send push notifications to their phone.
    fcmToken: { type: String, select: false },

    // Bumped whenever we want to log the user out everywhere
    // (password reset, block). Old login tokens stop working.
    tokenVersion: { type: Number, default: 0 },

    // This person's own shift timings ("HH:MM"). Empty = the company's (Attendance settings).
    timings: {
      shiftStart: { type: String },
      lateAfter: { type: String },
      halfDayAfter: { type: String },
    },

    // Night lock: admin opened the app for this person until this time.
    lockOverrideUntil: { type: Date },
    lastUnlockRequestAt: { type: Date },
    lastLoginAt: { type: Date },
  },
  { timestamps: true } // adds createdAt and updatedAt automatically
);

userSchema.methods.setPassword = async function setPassword(plain) {
  this.passwordHash = await bcrypt.hash(plain, 10);
};

userSchema.methods.checkPassword = function checkPassword(plain) {
  return bcrypt.compare(plain, this.passwordHash);
};

// What we send to the app. Hides internal fields.
userSchema.methods.toPublic = function toPublic() {
  return {
    id: this._id,
    name: this.name,
    phone: this.phone,
    email: this.email,
    role: this.role,
    designation: this.designation,
    department: this.department,
    joinedOn: this.joinedOn,
    status: this.status,
    blockedReason: this.blockedReason,
    weeklyOff: this.weeklyOff,
    // Own shift timings; missing ones use the company's.
    timings: {
      shiftStart: this.timings?.shiftStart || null,
      lateAfter: this.timings?.lateAfter || null,
      halfDayAfter: this.timings?.halfDayAfter || null,
    },
    govId: govIdUtil.masked(this.govId), // older number-based ID, or null
    // Only whether the ID photo exists. Admins get a viewing link from /employees/:id/gov-id.
    govIdPhoto: this.govIdPhoto?.publicId
      ? { idType: this.govIdPhoto.idType, label: govIdUtil.label(this.govIdPhoto.idType), uploadedAt: this.govIdPhoto.uploadedAt }
      : null,
    // The picture to show for this person anywhere in the app.
    photoUrl: this.photoUrl || this.face?.photoUrl,
    face: {
      status: this.face?.status || 'none',
      photoUrl: this.face?.photoUrl,
      registeredAt: this.face?.registeredAt,
      rejectedReason: this.face?.rejectedReason,
    },
    deviceBound: Boolean(this.deviceId),
    lastLoginAt: this.lastLoginAt,
    createdAt: this.createdAt,
  };
};

userSchema.index({ role: 1, status: 1 });
// One government ID can belong to only one person.
userSchema.index({ 'govId.hash': 1 }, { unique: true, partialFilterExpression: { 'govId.hash': { $type: 'string' } } });

module.exports = mongoose.model('User', userSchema);
