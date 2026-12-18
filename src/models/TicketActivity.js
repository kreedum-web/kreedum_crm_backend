// The timeline of a ticket: every comment and every change, with who and when.
// This is what answers "what happened to the work I assigned?".
const mongoose = require('mongoose');
const { attachmentSchema } = require('./Ticket');

const activitySchema = new mongoose.Schema(
  {
    ticket: { type: mongoose.Schema.Types.ObjectId, ref: 'Ticket', required: true },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    // created | comment | status | assigned | priority | due | follow_up | edited | approved | rejected
    kind: { type: String, required: true },
    text: { type: String, trim: true }, // the comment, or a note with a change
    from: { type: String }, // old value (for changes)
    to: { type: String }, // new value
    attachments: [attachmentSchema],
    hasVoice: { type: Boolean, default: false }, // has a voice note that still exists (for cleanup)
    // Swipe-to-reply: a small copy of the comment being answered (shown as a quote).
    replyTo: {
      id: { type: mongoose.Schema.Types.ObjectId, ref: 'TicketActivity' },
      byName: String,
      text: String, // first 120 characters
      kind: String, // text | image | pdf | audio | link
    },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

activitySchema.index({ ticket: 1, createdAt: 1 });

activitySchema.methods.toPublic = function toPublic() {
  const b = this.by;
  return {
    id: this._id,
    kind: this.kind,
    by: b && b.name ? { id: b._id, name: b.name, photoUrl: b.photoUrl || b.face?.photoUrl } : { id: b },
    text: this.text,
    from: this.from,
    to: this.to,
    attachments: this.attachments,
    replyTo: this.replyTo?.id ? this.replyTo : undefined,
    at: this.createdAt,
  };
};

module.exports = mongoose.model('TicketActivity', activitySchema);
