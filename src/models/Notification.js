// The in-app notification list (the bell icon). Every push we send is also saved
// here, so nothing is lost if the phone was off or notifications were muted.
const mongoose = require('mongoose');

const notificationSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    title: { type: String, required: true },
    body: { type: String, required: true },
    // What it's about, so the app knows which screen to open when tapped.
    // e.g. ticket_assigned, ticket_status, ticket_comment, leave_request, leave_decided,
    //      face_pending, face_decided, weekly_off_request, weekly_off_decided,
    //      check_in_reminder, check_out_reminder, follow_up_due, ticket_overdue, test
    type: { type: String, required: true },
    data: { type: Map, of: String, default: {} }, // e.g. { ticketId: '...', screen: 'ticket' }
    read: { type: Boolean, default: false },
    readAt: Date,
    pushed: { type: Boolean, default: false }, // did the phone push succeed?
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

notificationSchema.index({ user: 1, createdAt: -1 });
notificationSchema.index({ user: 1, read: 1 });
// Old notifications are deleted automatically after 90 days.
notificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 3600 });

notificationSchema.methods.toPublic = function toPublic() {
  return {
    id: this._id,
    title: this.title,
    body: this.body,
    type: this.type,
    data: Object.fromEntries(this.data || []),
    read: this.read,
    createdAt: this.createdAt,
  };
};

module.exports = mongoose.model('Notification', notificationSchema);
