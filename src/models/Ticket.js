// A piece of work assigned to someone: a task, a lead, a customer complaint...
const mongoose = require('mongoose');

const TYPES = ['task', 'lead', 'complaint', 'order_followup', 'other'];
const PRIORITIES = ['low', 'medium', 'high', 'urgent'];
// Created by an employee -> pending_approval -> (admin approves) open / (admin rejects) rejected.
// open -> in_progress -> waiting (on customer/supplier) -> done (= submitted for admin review)
//   -> verified (admin reviewed and closed it: "Completed").
const STATUSES = ['pending_approval', 'open', 'in_progress', 'waiting', 'done', 'verified', 'cancelled', 'rejected'];
const ACTIVE = ['open', 'in_progress', 'waiting']; // still needs work

// Photos, PDFs and voice notes. A voice note is deleted 7 days after someone other
// than the sender first plays it (heardAt), or straight away when the ticket goes
// to the trash; then url is cleared and deletedAt is set ("voice note expired").
const attachmentSchema = new mongoose.Schema(
  {
    url: String,
    name: String,
    type: { type: String, enum: ['image', 'pdf', 'audio'], default: 'image' },
    duration: Number, // seconds (voice notes)
    heardAt: Date,
    deletedAt: Date,
  },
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
    // 1 low … 4 urgent. Kept in step with priority so lists can sort urgent first.
    priorityRank: { type: Number, default: 2 },
    status: { type: String, enum: STATUSES, default: 'open' },

    // One or more people doing the work. (Queries like { assignedTo: id } match
    // anyone in the list.)
    assignedTo: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
      validate: [(v) => Array.isArray(v) && v.length > 0, 'Assign the ticket to at least one person'],
    },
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
    hasVoice: { type: Boolean, default: false }, // has a voice note that still exists (for cleanup)

    // Small to-do list inside the ticket ("Quote sent", "Payment received"…).
    checklist: [
      {
        text: { type: String, required: true, trim: true },
        done: { type: Boolean, default: false },
        doneBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        doneAt: Date,
      },
    ],
    // People @mentioned in a comment who are not assignees or the creator:
    // they can open the ticket and get its later updates.
    watchers: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],

    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    approvedAt: Date,
    doneAt: Date,
    verifiedAt: Date,
    lastActivityAt: { type: Date, default: Date.now },
    // So each reminder is sent only once (cleared when the date is changed).
    followUpNotifiedAt: Date,
    overdueNotifiedAt: Date,

    // Accept: when work is given to someone else, each of them must tap "Accept".
    // Until then their phone rings every few minutes (see services/scheduler.js).
    accept: {
      pending: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }], // still have to accept
      accepted: [{ _id: false, user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, at: Date }],
      requestedAt: Date, // when it was (last) assigned (escalation timer starts here)
      requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      lastAlarmAt: Date,
      alarms: { type: Number, default: 0 },
      escalatedAt: Date,
      // Older single-assignee tickets:
      required: Boolean,
      acceptedAt: Date,
    },

    // Trash: admin deleted it. Hidden everywhere; admin can restore it or delete
    // it for good. Deleted for good automatically after Settings.trashRetentionDays.
    deletedAt: { type: Date },
    deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

ticketSchema.index({ assignedTo: 1, status: 1 });
ticketSchema.index({ status: 1, dueAt: 1 });
ticketSchema.index({ 'accept.pending': 1, status: 1 });
ticketSchema.index({ deletedAt: 1 });
ticketSchema.index({ priorityRank: -1, lastActivityAt: -1 });

const rankOf = (p) => PRIORITIES.indexOf(p) + 1 || 2;
ticketSchema.pre('save', function setRank() {
  this.priorityRank = rankOf(this.priority);
});

const idOf = (p) => String(p?._id || p);

// Ids (strings) of everyone the ticket is assigned to.
ticketSchema.methods.assigneeIds = function assigneeIds() {
  const list = Array.isArray(this.assignedTo) ? this.assignedTo : [this.assignedTo];
  return list.filter(Boolean).map(idOf);
};

ticketSchema.methods.isAssignee = function isAssignee(userId) {
  return this.assigneeIds().includes(idOf(userId));
};

ticketSchema.methods.isWatcher = function isWatcher(userId) {
  return (this.watchers || []).map(idOf).includes(idOf(userId));
};

// Ids of assignees who still have to tap Accept (only while the ticket is active).
ticketSchema.methods.pendingIds = function pendingIds() {
  if (!ACTIVE.includes(this.status) || this.deletedAt) return [];
  const a = this.accept || {};
  let pending = (a.pending || []).map(idOf);
  if (!pending.length && a.required && !a.acceptedAt) pending = this.assigneeIds(); // older tickets
  const current = new Set(this.assigneeIds());
  return pending.filter((id) => current.has(id));
};

// Still waiting for someone to tap Accept?
ticketSchema.virtual('awaitingAccept').get(function awaitingAccept() {
  return this.pendingIds().length > 0;
});

ticketSchema.methods.awaitingAcceptBy = function awaitingAcceptBy(userId) {
  return this.pendingIds().includes(idOf(userId));
};

// Called whenever people are given this work. [by] = who gave it.
// [newIds] = the people who were just added (default: everyone assigned).
// Accept is needed only from people who got it from someone else (not from
// yourself, not from the person who created it for themselves).
ticketSchema.methods.requestAccept = function requestAccept(by, newIds = this.assigneeIds()) {
  const byId = idOf(by);
  const creator = idOf(this.createdBy);
  const current = new Set(this.assigneeIds());
  const old = this.accept || {};
  const keepPending = (old.pending || []).map(idOf).filter((id) => current.has(id));
  const add = newIds.map(idOf).filter((id) => current.has(id) && id !== byId && id !== creator);
  const pending = [...new Set([...keepPending, ...add])];
  const now = new Date();
  this.accept = {
    pending,
    accepted: (old.accepted || []).filter((x) => current.has(idOf(x.user)) && !add.includes(idOf(x.user))),
    requestedAt: add.length ? now : old.requestedAt,
    requestedBy: add.length ? by?._id || by : old.requestedBy,
    lastAlarmAt: add.length ? now : old.lastAlarmAt,
    alarms: add.length ? 0 : old.alarms || 0,
    escalatedAt: add.length ? undefined : old.escalatedAt,
  };
  return add; // who has to accept now
};

// This assignee accepted (or started working on it).
ticketSchema.methods.markAccepted = function markAccepted(userId) {
  const id = idOf(userId);
  if (!this.awaitingAcceptBy(id)) return false;
  const a = this.accept;
  if (!(a.pending || []).length && a.required) a.pending = this.assigneeIds(); // older tickets
  a.pending = a.pending.filter((p) => idOf(p) !== id);
  a.accepted.push({ user: id, at: new Date() });
  if (a.required) a.acceptedAt = a.pending.length ? undefined : new Date();
  return true;
};

ticketSchema.virtual('isOverdue').get(function isOverdue() {
  return Boolean(this.dueAt && ACTIVE.includes(this.status) && this.dueAt < new Date());
});

ticketSchema.methods.toPublic = function toPublic() {
  const person = (p) => (p && p.name ? { id: p._id, name: p.name, photoUrl: p.photoUrl || p.face?.photoUrl } : p ? { id: p } : null);
  const assignees = (Array.isArray(this.assignedTo) ? this.assignedTo : [this.assignedTo]).filter(Boolean).map(person);
  return {
    id: this._id,
    number: this.number,
    code: `T-${this.number}`,
    title: this.title,
    description: this.description,
    type: this.type,
    priority: this.priority,
    status: this.status,
    assignees, // everyone doing the work
    assignedTo: assignees[0] || null, // first one (older app versions)
    createdBy: person(this.createdBy),
    dueAt: this.dueAt,
    isOverdue: this.isOverdue,
    followUpAt: this.followUpAt,
    followUpNote: this.followUpNote,
    customer: this.customer?.name || this.customer?.phone ? this.customer : undefined,
    outcome: this.outcome,
    awaitingAccept: this.awaitingAccept,
    pendingAccept: this.pendingIds(), // ids still to accept
    acceptedBy: (this.accept?.accepted || []).map((x) => ({ id: idOf(x.user), at: x.at })),
    deletedAt: this.deletedAt,
    attachments: this.attachments,
    checklist: (this.checklist || []).map((c) => ({ id: c._id, text: c.text, done: c.done, doneAt: c.doneAt })),
    watchers: (this.watchers || []).map(person),
    // For "time taken": when it was approved, given to people, submitted and completed.
    approvedAt: this.approvedAt,
    acceptRequestedAt: this.accept?.requestedAt,
    doneAt: this.doneAt,
    verifiedAt: this.verifiedAt,
    lastActivityAt: this.lastActivityAt,
    createdAt: this.createdAt,
  };
};

const Ticket = mongoose.model('Ticket', ticketSchema);
// Fill priorityRank on tickets made before it existed (runs at start-up, cheap).
async function backfillPriorityRank() {
  for (const p of PRIORITIES) {
    await Ticket.updateMany({ priority: p, priorityRank: { $ne: rankOf(p) } }, { $set: { priorityRank: rankOf(p) } });
  }
}

module.exports = { attachmentSchema, Ticket, backfillPriorityRank, TYPES, PRIORITIES, STATUSES, ACTIVE };
