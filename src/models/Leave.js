// A leave request: employee asks, admin approves or rejects.
const mongoose = require('mongoose');

const leaveSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    from: { type: String, required: true }, // 'YYYY-MM-DD'
    to: { type: String, required: true }, // 'YYYY-MM-DD' (same as from for one day)
    type: { type: String, enum: ['full', 'half'], default: 'full' }, // half = half-day leave (one date only)
    days: { type: Number, required: true }, // 0.5 for a half day
    reason: { type: String, required: true, trim: true },

    status: { type: String, enum: ['pending', 'approved', 'rejected', 'cancelled'], default: 'pending' },
    decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    decidedAt: { type: Date },
    adminNote: { type: String, trim: true },
  },
  { timestamps: true }
);

leaveSchema.index({ user: 1, from: 1 });
leaveSchema.index({ status: 1, from: 1 });

leaveSchema.methods.toPublic = function toPublic(userDoc) {
  const u = userDoc || this.user;
  return {
    id: this._id,
    employee: u && u.name ? { id: u._id, name: u.name, designation: u.designation } : { id: this.user },
    from: this.from,
    to: this.to,
    type: this.type,
    days: this.days,
    reason: this.reason,
    status: this.status,
    adminNote: this.adminNote,
    decidedAt: this.decidedAt,
    createdAt: this.createdAt,
  };
};

module.exports = mongoose.model('Leave', leaveSchema);
