// Tickets: assign work, track its status, talk about it, set follow-ups.
//
// Who can do what:
//   Admin    – everything: create for anyone (starts Open), edit, reassign, any status,
//              approve/reject employee tickets, review Done tickets and mark them Completed.
//   Employee – sees tickets they created, and tickets assigned to them once approved.
//              Can create a ticket for themselves OR someone else: it waits for admin approval.
//              Can move their tickets: open / in_progress / waiting / done.
//              "Done" needs a note, photo or PDF as proof, and goes to admin for review.
//              Only admin can complete (verify), cancel or reopen.
const mongoose = require('mongoose');
const { Ticket, ACTIVE } = require('../models/Ticket');
const TicketActivity = require('../models/TicketActivity');
const User = require('../models/User');
const Settings = require('../models/Settings');
const { nextSeq } = require('../models/Counter');
const { ApiError } = require('../utils/ApiError');
const { assertOurPhoto } = require('../utils/cloudinary');
const { localParts } = require('../utils/time');
const { zonedToDate } = require('../services/attendance.service');
const { notifyUsers, notifyAdmins } = require('../services/notify');
const categories = require('../models/Category');

// The ticket type must be one of the admin's types (Settings → Ticket types).
async function checkType(key) {
  if (key === undefined) return;
  const c = await categories.resolve('ticket_type', key);
  if (!c || c.key !== key) throw new ApiError(400, 'Unknown ticket type. Pick one from the list.');
}

const STATUS_LABEL = {
  pending_approval: 'Waiting for approval', open: 'Open', in_progress: 'In progress', waiting: 'Waiting',
  done: 'Submitted for review', verified: 'Completed', cancelled: 'Cancelled', rejected: 'Rejected',
};
const NOT_APPROVED = ['pending_approval', 'rejected'];
const short = (text, n = 80) => (text && text.length > n ? `${text.slice(0, n - 1)}…` : text);

// Everyone involved in a ticket (assignee + creator), minus the person who just acted.
function othersOn(ticket, actor) {
  return [ticket.assignedTo, ticket.createdBy]
    .map((p) => String(p?._id || p))
    .filter((id) => id !== String(actor._id));
}

const isAdmin = (user) => user.role === 'admin';
const EMPLOYEE_STATUSES = ['open', 'in_progress', 'waiting', 'done'];
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function log(ticket, by, kind, extra = {}) {
  return TicketActivity.create({ ticket: ticket._id, by: by._id, kind, ...extra });
}

function checkAttachments(list = []) {
  list.forEach((a) => assertOurPhoto(a.url));
  return list;
}

// Loads a ticket and makes sure this user is allowed to see it.
async function ticketFor(user, id) {
  if (!mongoose.isValidObjectId(id)) throw new ApiError(400, 'Invalid id');
  const ticket = await Ticket.findById(id);
  if (!ticket) throw new ApiError(404, 'Ticket not found');
  if (!isAdmin(user)) {
    const isCreator = String(ticket.createdBy) === String(user._id);
    // The assignee only sees it once the admin has approved it.
    const isAssignee = String(ticket.assignedTo) === String(user._id) && !NOT_APPROVED.includes(ticket.status);
    if (!isCreator && !isAssignee) throw new ApiError(404, 'Ticket not found'); // don't reveal that it exists
  }
  return ticket;
}

async function activeAssignee(id) {
  if (!mongoose.isValidObjectId(id)) throw new ApiError(400, 'Invalid assignee');
  const u = await User.findById(id);
  if (!u || u.status !== 'active') throw new ApiError(400, 'Assignee not found or blocked');
  return u;
}

// Which tickets this user may see in lists.
function scopeFilter(user) {
  return isAdmin(user)
    ? {}
    : { $or: [{ createdBy: user._id }, { assignedTo: user._id, status: { $nin: NOT_APPROVED } }] };
}

// End of today (office time) as a real Date.
async function endOfToday() {
  const settings = await Settings.get();
  const { date } = localParts(new Date(), settings.timezone);
  return zonedToDate(date, 24 * 60 - 1, settings.timezone);
}

// ---------------------------------------------------------------------------

// POST /api/tickets
async function create(req, res) {
  const data = req.valid;
  const me = req.user;
  await checkType(data.type);

  const assignee = await activeAssignee(data.assignedTo || me._id);
  const assigneeId = assignee._id;
  // Employees can suggest anyone, but the admin must approve before work starts.
  const needsApproval = !isAdmin(me);

  const ticket = new Ticket({
    ...data,
    status: needsApproval ? 'pending_approval' : 'open',
    attachments: checkAttachments(data.attachments),
    assignedTo: assigneeId,
    createdBy: me._id,
    number: await nextSeq('ticket'),
  });
  if (!needsApproval) {
    ticket.approvedBy = me._id;
    ticket.approvedAt = new Date();
    ticket.requestAccept(me);
  }
  await ticket.save();
  await log(ticket, me, 'created', { text: data.description, to: assignee.name });

  if (needsApproval) {
    await notifyAdmins({
      type: 'ticket_approval',
      title: `Approve ticket T-${ticket.number}?`,
      body: `${me.name}${String(assigneeId) === String(me._id) ? '' : ` → ${assignee.name}`}: ${short(ticket.title)}`,
      data: { screen: 'ticket', ticketId: ticket._id },
    }, { except: me._id });
  } else if (String(assigneeId) !== String(me._id)) {
    await notifyAssigned(ticket, `${me.name}: ${short(ticket.title)}${ticket.dueAt ? ' (has a due date)' : ''}`);
  }
  res.status(201).json({ success: true, ticket: ticket.toPublic() });
}

// GET /api/tickets?status=&assignedTo=&type=&priority=&overdue=&search=&sort=&page=&limit=
async function list(req, res) {
  const { status, assignedTo, type, priority, overdue, search, sort, page, limit } = req.valid;
  const and = [scopeFilter(req.user)];

  if (status === 'active') and.push({ status: { $in: ACTIVE } });
  else if (status === 'to_accept') and.push({ status: { $in: ACTIVE }, 'accept.required': true, 'accept.acceptedAt': null });
  else if (status) and.push({ status: { $in: status.split(',') } });
  if (assignedTo) and.push({ assignedTo });
  if (type) and.push({ type });
  if (priority) and.push({ priority });
  if (overdue) and.push({ status: { $in: ACTIVE }, dueAt: { $lt: new Date() } });
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    const or = [{ title: rx }, { 'customer.name': rx }, { 'customer.phone': rx }];
    const num = Number(search.replace(/^t-?/i, ''));
    if (Number.isInteger(num) && num > 0) or.push({ number: num });
    and.push({ $or: or });
  }

  const filter = { $and: and };
  const sortBy = sort === 'due' ? { dueAt: 1, priority: -1 } : { lastActivityAt: -1 };
  const [total, tickets] = await Promise.all([
    Ticket.countDocuments(filter),
    Ticket.find(filter).sort(sortBy).skip((page - 1) * limit).limit(limit)
      .populate('assignedTo', 'name').populate('createdBy', 'name'),
  ]);
  res.json({ success: true, total, page, limit, tickets: tickets.map((t) => t.toPublic()) });
}

// GET /api/tickets/summary?assignedTo=   (numbers for Home / profile screens)
async function summary(req, res) {
  const filter = { ...scopeFilter(req.user) };
  if (req.valid.assignedTo) filter.assignedTo = req.valid.assignedTo;
  res.json({ success: true, summary: await ticketSummary(filter) });
}

async function ticketSummary(filter) {
  const tickets = await Ticket.find(filter);
  const now = new Date();
  const end = await endOfToday();
  const weekAgo = new Date(now - 7 * 86400000);
  const s = { pending_approval: 0, open: 0, in_progress: 0, waiting: 0, done: 0, verified: 0, cancelled: 0, rejected: 0,
    active: 0, overdue: 0, dueToday: 0, followUpsDue: 0, doneLast7Days: 0, toAccept: 0 };
  for (const t of tickets) {
    s[t.status] += 1;
    if (t.awaitingAccept) s.toAccept += 1;
    if (ACTIVE.includes(t.status)) {
      s.active += 1;
      if (t.dueAt && t.dueAt < now) s.overdue += 1;
      else if (t.dueAt && t.dueAt <= end) s.dueToday += 1;
      if (t.followUpAt && t.followUpAt <= end) s.followUpsDue += 1;
    }
    if (t.doneAt && t.doneAt >= weekAgo) s.doneLast7Days += 1;
  }
  return s;
}

// GET /api/tickets/follow-ups   (active tickets whose follow-up is due today or earlier)
async function followUpsDue(req, res) {
  const filter = { $and: [scopeFilter(req.user), { status: { $in: ACTIVE }, followUpAt: { $lte: await endOfToday() } }] };
  const tickets = await Ticket.find(filter).sort({ followUpAt: 1 }).populate('assignedTo', 'name');
  res.json({ success: true, count: tickets.length, tickets: tickets.map((t) => t.toPublic()) });
}

// GET /api/tickets/:id   (ticket + full timeline)
async function getOne(req, res) {
  const ticket = await ticketFor(req.user, req.params.id);
  await ticket.populate([{ path: 'assignedTo', select: 'name' }, { path: 'createdBy', select: 'name' }]);
  const activity = await TicketActivity.find({ ticket: ticket._id }).sort({ createdAt: 1 }).populate('by', 'name');
  res.json({ success: true, ticket: ticket.toPublic(), timeline: activity.map((a) => a.toPublic()) });
}

// PATCH /api/tickets/:id   (admin: edit details, reassign, priority, due date)
async function update(req, res) {
  const ticket = await ticketFor(req.user, req.params.id);
  const data = req.valid;
  const me = req.user;
  await checkType(data.type);

  if (data.assignedTo && String(data.assignedTo) !== String(ticket.assignedTo)) {
    const [oldU, newU] = await Promise.all([User.findById(ticket.assignedTo), activeAssignee(data.assignedTo)]);
    ticket.assignedTo = newU._id;
    if (ACTIVE.includes(ticket.status)) ticket.requestAccept(me);
    await log(ticket, me, 'assigned', { from: oldU?.name, to: newU.name });
    if (ticket.awaitingAccept) {
      await notifyAssigned(ticket, `${me.name}: ${short(data.title || ticket.title)}`);
    } else if (String(newU._id) !== String(me._id)) {
      await notifyUsers([newU._id], {
        type: 'ticket_assigned',
        title: `Ticket T-${ticket.number} assigned to you`,
        body: `${me.name}: ${short(data.title || ticket.title)}`,
        data: { screen: 'ticket', ticketId: ticket._id },
      });
    }
  }
  if (data.priority && data.priority !== ticket.priority) {
    await log(ticket, me, 'priority', { from: ticket.priority, to: data.priority });
    ticket.priority = data.priority;
  }
  if (data.dueAt !== undefined && String(data.dueAt) !== String(ticket.dueAt)) {
    await log(ticket, me, 'due', { from: ticket.dueAt?.toISOString(), to: data.dueAt?.toISOString() });
    ticket.dueAt = data.dueAt || undefined;
    ticket.overdueNotifiedAt = undefined; // new deadline: warn again if it's missed
  }
  const edited = [];
  for (const f of ['title', 'description', 'type']) {
    if (data[f] !== undefined && data[f] !== ticket[f]) { ticket[f] = data[f]; edited.push(f); }
  }
  if (data.customer) { ticket.customer = { ...ticket.customer?.toObject?.(), ...data.customer }; edited.push('customer'); }
  if (edited.length) await log(ticket, me, 'edited', { text: `Changed ${edited.join(', ')}` });

  ticket.lastActivityAt = new Date();
  await ticket.save();
  res.json({ success: true, ticket: ticket.toPublic() });
}

// POST /api/tickets/:id/status   { status, note?, attachments?, outcome? }
async function changeStatus(req, res) {
  const ticket = await ticketFor(req.user, req.params.id);
  const { status, note, outcome } = req.valid;
  const attachments = checkAttachments(req.valid.attachments);
  const me = req.user;
  const from = ticket.status;

  if (status === from) throw new ApiError(400, `Ticket is already ${STATUS_LABEL[status]}`);
  if (NOT_APPROVED.includes(from) || NOT_APPROVED.includes(status)) {
    throw new ApiError(400, from === 'pending_approval'
      ? 'This ticket is waiting for admin approval'
      : 'Use Approve / Reject for tickets waiting for approval');
  }

  if (!isAdmin(me)) {
    if (!EMPLOYEE_STATUSES.includes(status)) throw new ApiError(403, 'Only admin can complete or cancel tickets');
    if (!ACTIVE.includes(from)) throw new ApiError(403, 'This ticket is closed. Ask admin to reopen it.');
  }
  if (status === 'verified' && from !== 'done') throw new ApiError(400, 'Only a ticket submitted for review can be marked complete');
  if (status === 'done') {
    if (!note && !attachments.length) throw new ApiError(400, 'Add a note, photo or PDF showing the work is done');
    if (ticket.type === 'lead' && !outcome) throw new ApiError(400, 'For a lead, choose the outcome: won or lost');
  }

  // The assignee working on it counts as accepting it.
  const autoAccepted = ticket.awaitingAccept && String(ticket.assignedTo) === String(me._id);
  if (autoAccepted) ticket.accept.acceptedAt = new Date();

  ticket.status = status;
  if (status === 'done') { ticket.doneAt = new Date(); if (outcome) ticket.outcome = outcome; }
  if (status === 'verified') ticket.verifiedAt = new Date();
  if (ACTIVE.includes(status)) { ticket.doneAt = undefined; ticket.verifiedAt = undefined; } // reopened
  if (attachments.length) ticket.attachments.push(...attachments);
  ticket.lastActivityAt = new Date();
  await ticket.save();

  if (autoAccepted) await log(ticket, me, 'accepted');
  await log(ticket, me, 'status', { from, to: status, text: note, attachments });
  const msg = {
    type: 'ticket_status',
    title: status === 'done' ? `Review T-${ticket.number}: work submitted` : `T-${ticket.number} is now ${STATUS_LABEL[status]}`,
    body: `${me.name}${note ? `: ${short(note)}` : ` changed "${short(ticket.title, 50)}"`}`,
    data: { screen: 'ticket', ticketId: ticket._id },
  };
  await notifyUsers(othersOn(ticket, me), msg);
  // Work submitted: every admin should see it to review, even on tickets they didn't create.
  if (status === 'done') {
    const others = new Set(othersOn(ticket, me));
    const admins = await User.find({ role: 'admin', status: 'active' });
    await notifyUsers(admins.map((a) => String(a._id)).filter((id) => id !== String(me._id) && !others.has(id)), msg);
  }
  res.json({ success: true, ticket: ticket.toPublic() });
}

// POST /api/tickets/:id/approve   { assignedTo?, note? }   (admin)
async function approve(req, res) {
  const ticket = await ticketFor(req.user, req.params.id);
  if (ticket.status !== 'pending_approval') throw new ApiError(400, 'This ticket is not waiting for approval');
  const me = req.user;
  const { assignedTo, note } = req.valid;

  if (assignedTo && String(assignedTo) !== String(ticket.assignedTo)) {
    const [oldU, newU] = await Promise.all([User.findById(ticket.assignedTo), activeAssignee(assignedTo)]);
    ticket.assignedTo = newU._id;
    await log(ticket, me, 'assigned', { from: oldU?.name, to: newU.name });
  }
  ticket.status = 'open';
  ticket.approvedBy = me._id;
  ticket.approvedAt = new Date();
  ticket.lastActivityAt = new Date();
  ticket.requestAccept(me);
  await ticket.save();
  await log(ticket, me, 'approved', { text: note });

  const assignee = await User.findById(ticket.assignedTo);
  if (String(ticket.createdBy) !== String(ticket.assignedTo)) {
    await notifyUsers([ticket.createdBy], {
      type: 'ticket_status',
      title: `T-${ticket.number} approved`,
      body: `Assigned to ${assignee?.name || 'someone'}${note ? `: ${short(note)}` : ''}`,
      data: { screen: 'ticket', ticketId: ticket._id },
    });
  }
  if (ticket.awaitingAccept) {
    await notifyAssigned(ticket, short(ticket.title));
  } else if (String(ticket.assignedTo) !== String(me._id)) {
    await notifyUsers([ticket.assignedTo], {
      type: 'ticket_assigned',
      title: `T-${ticket.number} approved, you can start`,
      body: short(ticket.title),
      data: { screen: 'ticket', ticketId: ticket._id },
    });
  }
  res.json({ success: true, message: 'Ticket approved', ticket: ticket.toPublic() });
}

// First "please accept" push: rings with the alarm sound. The scheduler repeats it.
function notifyAssigned(ticket, body) {
  return notifyUsers([ticket.assignedTo], {
    type: 'ticket_accept',
    title: `New ${ticket.priority === 'urgent' ? 'URGENT ' : ''}task T-${ticket.number}: tap to accept`,
    body,
    data: { screen: 'ticket', ticketId: ticket._id },
    alarm: true,
    tag: `accept-${ticket._id}`,
  });
}

// POST /api/tickets/:id/accept   (the assignee)
async function accept(req, res) {
  const ticket = await ticketFor(req.user, req.params.id);
  const me = req.user;
  if (String(ticket.assignedTo) !== String(me._id)) throw new ApiError(403, 'Only the person this task is assigned to can accept it');
  if (!ticket.awaitingAccept) {
    return res.json({ success: true, message: 'Already accepted', ticket: ticket.toPublic() });
  }
  ticket.accept.acceptedAt = new Date();
  ticket.lastActivityAt = new Date();
  await ticket.save();
  await log(ticket, me, 'accepted');

  // Tell whoever assigned it (and the creator, if different).
  const tell = [...new Set([ticket.accept.requestedBy, ticket.createdBy].filter(Boolean).map(String))].filter((id) => id !== String(me._id));
  const mins = Math.round((ticket.accept.acceptedAt - ticket.accept.requestedAt) / 60000);
  await notifyUsers(tell, {
    type: 'ticket_status',
    title: `${me.name} accepted T-${ticket.number}`,
    body: `${short(ticket.title, 60)}${mins >= 1 ? ` (after ${mins} min)` : ''}`,
    data: { screen: 'ticket', ticketId: ticket._id },
  });
  res.json({ success: true, message: 'Task accepted', ticket: ticket.toPublic() });
}

// POST /api/tickets/:id/reject   { note }   (admin)
async function reject(req, res) {
  const ticket = await ticketFor(req.user, req.params.id);
  if (ticket.status !== 'pending_approval') throw new ApiError(400, 'This ticket is not waiting for approval');
  ticket.status = 'rejected';
  ticket.lastActivityAt = new Date();
  await ticket.save();
  await log(ticket, req.user, 'rejected', { text: req.valid.note });
  await notifyUsers([ticket.createdBy], {
    type: 'ticket_status',
    title: `T-${ticket.number} was not approved`,
    body: short(req.valid.note, 120),
    data: { screen: 'ticket', ticketId: ticket._id },
  });
  res.json({ success: true, message: 'Ticket rejected', ticket: ticket.toPublic() });
}

// POST /api/tickets/:id/comments   { text, attachments? }
async function addComment(req, res) {
  const ticket = await ticketFor(req.user, req.params.id);
  const attachments = checkAttachments(req.valid.attachments);
  const activity = await log(ticket, req.user, 'comment', { text: req.valid.text, attachments });
  if (attachments.length) ticket.attachments.push(...attachments);
  ticket.lastActivityAt = new Date();
  await ticket.save();
  activity.by = req.user;
  await notifyUsers(othersOn(ticket, req.user), {
    type: 'ticket_comment',
    title: `${req.user.name} commented on T-${ticket.number}`,
    body: short(req.valid.text, 120),
    data: { screen: 'ticket', ticketId: ticket._id },
  });
  res.status(201).json({ success: true, comment: activity.toPublic() });
}

// PUT /api/tickets/:id/follow-up   { at, note? }   |   DELETE to clear it
async function setFollowUp(req, res) {
  const ticket = await ticketFor(req.user, req.params.id);
  if (!ACTIVE.includes(ticket.status)) throw new ApiError(400, 'Cannot set a follow-up on a closed ticket');
  ticket.followUpAt = req.valid.at;
  ticket.followUpNote = req.valid.note;
  ticket.followUpNotifiedAt = undefined; // a new reminder will be sent at the new time
  ticket.lastActivityAt = new Date();
  await ticket.save();
  await log(ticket, req.user, 'follow_up', { to: req.valid.at.toISOString(), text: req.valid.note });
  res.json({ success: true, ticket: ticket.toPublic() });
}

async function clearFollowUp(req, res) {
  const ticket = await ticketFor(req.user, req.params.id);
  if (!ticket.followUpAt) throw new ApiError(400, 'No follow-up set');
  ticket.followUpAt = undefined;
  ticket.followUpNote = undefined;
  await ticket.save();
  await log(ticket, req.user, 'follow_up', { from: 'set', to: 'cleared' });
  res.json({ success: true, ticket: ticket.toPublic() });
}

module.exports = { accept, approve, reject, create, list, summary, ticketSummary, followUpsDue, getOne, update, changeStatus, addComment, setFollowUp, clearFollowUp };
