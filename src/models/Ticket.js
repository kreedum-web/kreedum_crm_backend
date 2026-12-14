// A piece of work assigned to someone: a task, a lead, a customer complaint...
const mongoose = require('mongoose');

const TYPES = ['task', 'lead', 'complaint', 'order_followup', 'other'];
const PRIORITIES = ['low', 'medium', 'high', 'urgent'];
// Created by an employee -> pending_approval -> (admin approves) open / (admin rejects) rejected.
// open -> in_progress -> waiting (on customer/supplier) -> done (= submitted for admin review)
//   -> verified (admin reviewed and closed it: "Completed").
const STATUSES = ['pending_approval', 'open', 'in_progress', 'waiting', 'done', 'verified', 'cancelled', 'rejected'];
const ACTIVE = ['open', 'in_progress', 'waiting']; // still needs work

const attachmentSchema = new mongoose.Schema(
  { url: String, name: String, type: { type: String, enum: ['image', 'pdf'], default: 'image' } },
  { _id: false }
);

const ticketSchema = new mongoose.Schema(
  {
    number: { type: Number, required: true, unique: true }, // shown as T-12
    title: { type: String, required: true, trim: true },
    description: { type: String, trim: true },
    // Key of a ticket type (models/Category.js, group 'ticket_type'); admin can add more.
    type: { type: String, default: 'task', trim: true },
    priority: { type: String, enum: PRIORITIES, default: 'medium' },
    status: { type: String, enum: STATUSES, default: 'open' },

    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },

    dueAt: { type: Date }, // deadline
    followUpAt: { type: Date }, // next reminder, e.g. "call customer again on 15 Dec"
    followUpNote: { type: String, trim: true },

    // Useful for leads / complaints / order follow-ups.
    customer: {
      name: { type: String, trim: true },
      phone: { type: String, trim: true },
    },
    outcome: { type: String, enum: ['won', 'lost'] }, // for leads, set when done

    attachments: [attachmentSchema],
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    approvedAt: Date,
    doneAt: Date,
    verifiedAt: Date,
    lastActivityAt: { type: Date, default: Date.now },
    // So each reminder is sent only once (cleared when the date is changed).
    followUpNotifiedAt: Date,
    overdueNotifiedAt: Date,

    // Accept: when work is given to someone else, they must tap "Accept".
    // Until then their phone rings every few minutes (see services/scheduler.js).
    accept: {
      required: { type: Boolean, default: false },
      requestedAt: Date, // when it was assigned (escalation timer starts here)
      requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      acceptedAt: Date,
      lastAlarmAt: Date,
      alarms: { type: Number, default: 0 },
      escalatedAt: Date,
    },
  },
  { timestamps: true }
);

ticketSchema.index({ assignedTo: 1, status: 1 });
ticketSchema.index({ status: 1, dueAt: 1 });
ticketSchema.index({ 'accept.required': 1, 'accept.acceptedAt': 1 });

// Still waiting for the assignee to tap Accept?
ticketSchema.virtual('awaitingAccept').get(function awaitingAccept() {
  return Boolean(this.accept?.required && !this.accept?.acceptedAt && ACTIVE.includes(this.status));
});

// Called whenever the ticket is (re)assigned. [by] = who gave the work.
// Accept is needed only when it goes to someone else (not to yourself, not
// to the person who created it for themselves).
ticketSchema.methods.requestAccept = function requestAccept(by) {
  const assignee = String(this.assignedTo?._id || this.assignedTo);
  const self = assignee === String(by?._id || by) || assignee === String(this.createdBy?._id || this.createdBy);
  const now = new Date();
  this.accept = self
    ? { required: false }
    : { required: true, requestedAt: now, requestedBy: by?._id || by, lastAlarmAt: now, alarms: 0 };
};

ticketSchema.virtual('isOverdue').get(function isOverdue() {
  return Boolean(this.dueAt && ACTIVE.includes(this.status) && this.dueAt < new Date());
});

ticketSchema.methods.toPublic = function toPublic() {
  const person = (p) => (p && p.name ? { id: p._id, name: p.name } : p ? { id: p } : null);
  return {
    id: this._id,
    number: this.number,
    code: `T-${this.number}`,
    title: this.title,
    description: this.description,
    type: this.type,
    priority: this.priority,
    status: this.status,
    assignedTo: person(this.assignedTo),
    createdBy: person(this.createdBy),
    dueAt: this.dueAt,
    isOverdue: this.isOverdue,
    followUpAt: this.followUpAt,
    followUpNote: this.followUpNote,
    customer: this.customer?.name || this.customer?.phone ? this.customer : undefined,
    outcome: this.outcome,
    awaitingAccept: this.awaitingAccept,
    acceptedAt: this.accept?.acceptedAt,
    attachments: this.attachments,
    doneAt: this.doneAt,
    verifiedAt: this.verifiedAt,
    lastActivityAt: this.lastActivityAt,
    createdAt: this.createdAt,
  };
};

const Ticket = mongoose.model('Ticket', ticketSchema);
module.exports = { Ticket, TYPES, PRIORITIES, STATUSES, ACTIVE };
