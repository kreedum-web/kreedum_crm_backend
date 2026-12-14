// "Ring": the admin makes phones ring with the alarm sound (ticket reminder,
// one person, or everyone). Each person's phone rings until they tap it;
// `seenAt` records when they did.
const mongoose = require('mongoose');

const ringSchema = new mongoose.Schema(
  {
    from: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    kind: { type: String, enum: ['ticket', 'people', 'all'], required: true },
    ticket: { type: mongoose.Schema.Types.ObjectId, ref: 'Ticket' },
    message: { type: String, trim: true },
    recipients: [
      {
        _id: false,
        user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
        name: String,
        seenAt: Date,
        delivered: { type: Boolean, default: false }, // had a phone to ring
      },
    ],
  },
  { timestamps: true }
);
ringSchema.index({ createdAt: -1 });
ringSchema.index({ 'recipients.user': 1, createdAt: -1 });

ringSchema.methods.toPublic = function toPublic() {
  return {
    id: this._id,
    kind: this.kind,
    ticketId: this.ticket,
    message: this.message,
    createdAt: this.createdAt,
    recipients: this.recipients.map((r) => ({ userId: r.user, name: r.name, seenAt: r.seenAt, delivered: r.delivered })),
    seen: this.recipients.filter((r) => r.seenAt).length,
    total: this.recipients.length,
  };
};

module.exports = mongoose.model('Ring', ringSchema);
