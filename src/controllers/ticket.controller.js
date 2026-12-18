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
const { Ticket, ACTIVE, PRIORITIES } = require('../models/Ticket');
const TicketActivity = require('../models/TicketActivity');
const User = require('../models/User');
const Settings = require('../models/Settings');
const Resource = require('../models/Resource');
const { nextSeq } = require('../models/Counter');
const { ApiError } = require('../utils/ApiError');
const { assertOurPhoto, deletePhotos } = require('../utils/cloudinary');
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
  const watchers = (ticket.watchers || []).map((w) => String(w?._id || w));
  return [...new Set([...ticket.assigneeIds(), String(ticket.createdBy?._id || ticket.createdBy), ...watchers])]
    .filter((id) => id !== String(actor._id));
}

// Fields to load for a person shown on a ticket (name + picture).
const PERSON = 'name photoUrl face.photoUrl';
const names = (users) => users.map((u) => u.name).join(', ');

const isAdmin = (user) => user.role === 'admin';
const EMPLOYEE_STATUSES = ['open', 'in_progress', 'waiting', 'done'];
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function log(ticket, by, kind, extra = {}) {
  return TicketActivity.create({ ticket: ticket._id, by: by._id, kind, ...extra });
}

function checkAttachments(list = []) {
  // Links (from Quick links) can point anywhere; files must be uploaded through the app.
  list.forEach((a) => { if (a.type !== 'link') assertOurPhoto(a.url); });
  return list;
}
const isVoice = (a) => a.type === 'audio';
const hasLiveVoice = (list = []) => list.some((a) => isVoice(a) && a.url && !a.deletedAt);

// Deletes every voice note of a ticket (used when it goes to the trash).
async function removeVoiceNotes(ticket) {
  const activities = await TicketActivity.find({ ticket: ticket._id, hasVoice: true });
  const docs = [ticket, ...activities];
  const urls = docs.flatMap((d) => (d.attachments || []).filter((a) => isVoice(a) && a.url && !a.deletedAt).map((a) => a.url));
  if (!urls.length) return 0;
  await deletePhotos(urls).catch(() => {}); // files: best effort
  const now = new Date();
  for (const d of docs) {
    for (const a of d.attachments || []) {
      if (isVoice(a) && a.url && !a.deletedAt) { a.url = undefined; a.deletedAt = now; }
    }
    d.hasVoice = false;
    if (d !== ticket) await d.save();
  }
  return urls.length;
}

// Loads a ticket and makes sure this user is allowed to see it.
// Tickets in the trash are hidden (only the trash screen shows them: {trashed: true}).
async function ticketFor(user, id, { trashed = false } = {}) {
  if (!mongoose.isValidObjectId(id)) throw new ApiError(400, 'Invalid id');
  const ticket = await Ticket.findById(id);
  if (!ticket || Boolean(ticket.deletedAt) !== trashed) throw new ApiError(404, 'Ticket not found');
  if (!isAdmin(user)) {
    const isCreator = String(ticket.createdBy) === String(user._id);
    // Assignees only see it once the admin has approved it.
    const isAssignee = (ticket.isAssignee(user._id) || ticket.isWatcher(user._id)) && !NOT_APPROVED.includes(ticket.status);
    if (!isCreator && !isAssignee) throw new ApiError(404, 'Ticket not found'); // don't reveal that it exists
  }
  return ticket;
}

// The people a ticket is for: checks each one exists and isn't blocked.
// Accepts `assignees` (list) or the older single `assignedTo`.
async function activeAssignees(ids) {
  const unique = [...new Set(ids.map(String))];
  if (!unique.length) throw new ApiError(400, 'Choose who the ticket is for');
  if (unique.some((id) => !mongoose.isValidObjectId(id))) throw new ApiError(400, 'Invalid assignee');
  const users = await User.find({ _id: { $in: unique } });
  if (users.length !== unique.length || users.some((u) => u.status !== 'active')) {
    throw new ApiError(400, 'Assignee not found or blocked');
  }
  return unique.map((id) => users.find((u) => String(u._id) === id)); // keep the chosen order
}
const wantedAssignees = (data) => (data.assignees?.length ? data.assignees : data.assignedTo ? [data.assignedTo] : null);

// Which tickets this user may see in lists (never trashed ones).
function scopeFilter(user) {
  return isAdmin(user)
    ? { deletedAt: null }
    : {
      deletedAt: null,
      $or: [
        { createdBy: user._id },
        { assignedTo: user._id, status: { $nin: NOT_APPROVED } },
        { watchers: user._id, status: { $nin: NOT_APPROVED } }, // @mentioned
      ],
    };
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

  const people = await activeAssignees(wantedAssignees(data) || [me._id]);
  const ids = people.map((u) => String(u._id));
  // Employees can suggest anyone, but the admin must approve before work starts.
  const needsApproval = !isAdmin(me);

  const { assignees: _a, ...rest } = data;
  const ticket = new Ticket({
    ...rest,
    status: needsApproval ? 'pending_approval' : 'open',
    attachments: checkAttachments(data.attachments),
    hasVoice: hasLiveVoice(data.attachments),
    assignedTo: ids,
    createdBy: me._id,
    number: await nextSeq('ticket'),
  });
  if (!needsApproval) {
    ticket.approvedBy = me._id;
    ticket.approvedAt = new Date();
    ticket.requestAccept(me);
  }
  await ticket.save();
  await log(ticket, me, 'created', { text: data.description, to: names(people) });

  if (needsApproval) {
    const forOthers = ids.length > 1 || ids[0] !== String(me._id);
    await notifyAdmins({
      type: 'ticket_approval',
      title: `Approve ticket T-${ticket.number}?`,
      body: `${me.name}${forOthers ? ` → ${names(people)}` : ''}: ${short(ticket.title)}`,
      data: { screen: 'ticket', ticketId: ticket._id },
    }, { except: me._id });
  } else {
    await notifyAssigned(ticket, ticket.pendingIds(), `${me.name}: ${short(ticket.title)}${ticket.dueAt ? ' (has a due date)' : ''}`);
  }
  res.status(201).json({ success: true, ticket: ticket.toPublic() });
}

// GET /api/tickets?status=&assignedTo=&type=&priority=&overdue=&search=&sort=&page=&limit=
async function list(req, res) {
  const { status, assignedTo, type, priority, overdue, dueToday, search, sort, page, limit } = req.valid;
  const and = [scopeFilter(req.user)];

  if (status === 'active') and.push({ status: { $in: ACTIVE } });
  else if (status === 'to_accept') {
    // Someone still has to accept. (Employees: tickets *they* still have to accept.)
    const mine = isAdmin(req.user) ? {} : { assignedTo: req.user._id };
    const pending = isAdmin(req.user) ? { 'accept.pending.0': { $exists: true } } : { 'accept.pending': req.user._id };
    and.push({ status: { $in: ACTIVE }, $or: [pending, { 'accept.required': true, 'accept.acceptedAt': null, ...mine }] });
  }
  else if (status) and.push({ status: { $in: status.split(',') } });
  if (assignedTo) and.push({ assignedTo });
  if (type) and.push({ type });
  if (priority) and.push({ priority });
  if (overdue) and.push({ status: { $in: ACTIVE }, dueAt: { $lt: new Date() } });
  if (dueToday) and.push({ status: { $in: ACTIVE }, dueAt: { $gte: new Date(), $lte: await endOfToday() } });
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    const or = [{ title: rx }, { description: rx }, { 'customer.name': rx }, { 'customer.phone': rx }];
    // ...or the name of someone it's assigned to.
    const people = await User.find({ name: rx }).select('_id');
    if (people.length) or.push({ assignedTo: { $in: people.map((u) => u._id) } });
    const num = Number(search.replace(/^t-?/i, ''));
    if (Number.isInteger(num) && num > 0) or.push({ number: num });
    and.push({ $or: or });
  }

  const filter = { $and: and };
  const sortBy = {
    priority: { priorityRank: -1, lastActivityAt: -1 }, // urgent → high → medium → low
    due: { dueAt: 1, priorityRank: -1 },
    recent: { lastActivityAt: -1 },
  }[sort];
  const [total, tickets, ...perPriority] = await Promise.all([
    Ticket.countDocuments(filter),
    Ticket.find(filter).sort(sortBy).skip((page - 1) * limit).limit(limit)
      .populate('assignedTo', PERSON).populate('createdBy', PERSON),
    // How many of each priority (for the "Urgent (3) / High (5)…" headings). First page only.
    ...(page === 1 ? PRIORITIES.map((p) => Ticket.countDocuments({ $and: [...and, { priority: p }] })) : []),
  ]);
  const byPriority = page === 1 ? Object.fromEntries(PRIORITIES.map((p, i) => [p, perPriority[i]])) : undefined;
  res.json({ success: true, total, page, limit, byPriority, tickets: tickets.map((t) => t.toPublic()) });
}

// GET /api/tickets/summary?assignedTo=   (numbers for Home / profile screens)
async function summary(req, res) {
  const filter = { ...scopeFilter(req.user) };
  if (req.valid.assignedTo) filter.assignedTo = req.valid.assignedTo;
  const forUser = isAdmin(req.user) ? req.valid.assignedTo || null : req.user._id;
  res.json({ success: true, summary: await ticketSummary(filter, forUser) });
}

async function ticketSummary(filter, forUser = null) {
  const tickets = await Ticket.find({ deletedAt: null, ...filter });
  const now = new Date();
  const end = await endOfToday();
  const weekAgo = new Date(now - 7 * 86400000);
  const s = { pending_approval: 0, open: 0, in_progress: 0, waiting: 0, done: 0, verified: 0, cancelled: 0, rejected: 0,
    active: 0, overdue: 0, dueToday: 0, followUpsDue: 0, doneLast7Days: 0, toAccept: 0 };
  for (const t of tickets) {
    s[t.status] += 1;
    // Admin / overview: tickets someone still has to accept. Employee: ones *they* have to accept.
    if (forUser ? t.awaitingAcceptBy(forUser) : t.awaitingAccept) s.toAccept += 1;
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

// GET /api/tickets/widget   (small data for the phone's home-screen widget)
// Employee: "My tickets" = open tickets assigned to them.
// Admin: "All tickets" = every open ticket in the company.
async function widget(req, res) {
  const user = req.user;
  const admin = isAdmin(user);
  const filter = admin ? { status: { $in: ACTIVE } } : { assignedTo: user._id, status: { $in: ACTIVE } };
  const forUser = admin ? null : user._id;
  const summary = await ticketSummary(filter, forUser);
  const top = await Ticket.find({ deletedAt: null, ...filter }).sort({ priorityRank: -1, dueAt: 1, lastActivityAt: -1 }).limit(40); // widget filters these by tab
  const now = new Date();
  res.json({
    success: true,
    title: admin ? 'All tickets' : 'My tickets',
    counts: { active: summary.active, overdue: summary.overdue, dueToday: summary.dueToday, toAccept: summary.toAccept },
    tickets: top.map((t) => ({
      id: String(t._id),
      code: `T-${t.number}`,
      title: t.title,
      priority: t.priority,
      dueAt: t.dueAt || null,
      overdue: Boolean(t.dueAt && t.dueAt < now),
      toAccept: forUser ? t.awaitingAcceptBy(forUser) : Boolean(t.awaitingAccept), // admin: anyone still has to accept
    })),
  });
}

// GET /api/tickets/follow-ups   (active tickets whose follow-up is due today or earlier)
async function followUpsDue(req, res) {
  const filter = { $and: [scopeFilter(req.user), { status: { $in: ACTIVE }, followUpAt: { $lte: await endOfToday() } }] };
  const tickets = await Ticket.find(filter).sort({ followUpAt: 1 }).populate('assignedTo', PERSON);
  res.json({ success: true, count: tickets.length, tickets: tickets.map((t) => t.toPublic()) });
}

// GET /api/tickets/:id   (ticket + full timeline)
async function getOne(req, res) {
  const ticket = await ticketFor(req.user, req.params.id);
  await ticket.populate([{ path: 'assignedTo', select: PERSON }, { path: 'createdBy', select: PERSON }, { path: 'watchers', select: PERSON }]);
  const activity = await TicketActivity.find({ ticket: ticket._id }).sort({ createdAt: 1 }).populate('by', PERSON);
  res.json({ success: true, ticket: ticket.toPublic(), timeline: activity.map((a) => a.toPublic()) });
}

// PATCH /api/tickets/:id   (admin: edit details, reassign, priority, due date)
async function update(req, res) {
  const ticket = await ticketFor(req.user, req.params.id);
  const data = req.valid;
  const me = req.user;
  await checkType(data.type);

  const wanted = wantedAssignees(data);
  if (wanted) await reassign(ticket, wanted, me, short(data.title || ticket.title));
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
  const autoAccepted = ticket.markAccepted(me._id);

  ticket.status = status;
  if (status === 'done') { ticket.doneAt = new Date(); if (outcome) ticket.outcome = outcome; }
  if (status === 'verified') ticket.verifiedAt = new Date();
  if (ACTIVE.includes(status)) { ticket.doneAt = undefined; ticket.verifiedAt = undefined; } // reopened
  ticket.attachments.push(...attachments.filter((a) => !isVoice(a))); // voice notes stay in the timeline
  ticket.lastActivityAt = new Date();
  await ticket.save();

  if (autoAccepted) await log(ticket, me, 'accepted');
  await log(ticket, me, 'status', { from, to: status, text: note, attachments, hasVoice: hasLiveVoice(attachments) });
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
  const { note } = req.valid;

  const wanted = wantedAssignees(req.valid);
  if (wanted) {
    const before = ticket.assigneeIds();
    const people = await activeAssignees(wanted);
    ticket.assignedTo = people.map((u) => u._id);
    if (before.join() !== ticket.assigneeIds().join()) {
      const old = await User.find({ _id: { $in: before } });
      await log(ticket, me, 'assigned', { from: names(old), to: names(people) });
    }
  }
  ticket.status = 'open';
  ticket.approvedBy = me._id;
  ticket.approvedAt = new Date();
  ticket.lastActivityAt = new Date();
  ticket.requestAccept(me);
  await ticket.save();
  await log(ticket, me, 'approved', { text: note });

  const assignees = await User.find({ _id: { $in: ticket.assigneeIds() } });
  if (!ticket.isAssignee(ticket.createdBy) || ticket.assigneeIds().length > 1) {
    await notifyUsers([ticket.createdBy], {
      type: 'ticket_status',
      title: `T-${ticket.number} approved`,
      body: `Assigned to ${names(assignees) || 'someone'}${note ? `: ${short(note)}` : ''}`,
      data: { screen: 'ticket', ticketId: ticket._id },
    });
  }
  const pending = ticket.pendingIds();
  await notifyAssigned(ticket, pending, short(ticket.title));
  // People who don't need to accept (e.g. the creator) just hear it can start.
  const startNow = ticket.assigneeIds().filter((id) => !pending.includes(id) && id !== String(me._id));
  await notifyUsers(startNow, {
    type: 'ticket_assigned',
    title: `T-${ticket.number} approved, you can start`,
    body: short(ticket.title),
    data: { screen: 'ticket', ticketId: ticket._id },
  });
  res.json({ success: true, message: 'Ticket approved', ticket: ticket.toPublic() });
}

// Changes who a ticket is for (admin edit). New people must accept; people who
// stay keep their accepted state; removed people are told.
async function reassign(ticket, wantedIds, me, titleShort) {
  const before = ticket.assigneeIds();
  const people = await activeAssignees(wantedIds);
  const after = people.map((u) => String(u._id));
  if (before.length === after.length && before.every((id) => after.includes(id))) return;
  const added = after.filter((id) => !before.includes(id));
  const removed = before.filter((id) => !after.includes(id));
  const old = await User.find({ _id: { $in: before } });
  ticket.assignedTo = after;
  await log(ticket, me, 'assigned', { from: names(old), to: names(people) });
  if (ACTIVE.includes(ticket.status)) {
    const mustAccept = ticket.requestAccept(me, added);
    await notifyAssigned(ticket, mustAccept, `${me.name}: ${titleShort}`);
    await notifyUsers(added.filter((id) => !mustAccept.includes(id) && id !== String(me._id)), {
      type: 'ticket_assigned',
      title: `Ticket T-${ticket.number} assigned to you`,
      body: `${me.name}: ${titleShort}`,
      data: { screen: 'ticket', ticketId: ticket._id },
    });
  }
  await notifyUsers(removed.filter((id) => id !== String(me._id)), {
    type: 'ticket_status',
    title: `T-${ticket.number} is no longer assigned to you`,
    body: titleShort,
    data: { screen: 'tickets' },
  });
}

// First "please accept" push: rings with the alarm sound. The scheduler repeats it.
function notifyAssigned(ticket, userIds, body) {
  if (!userIds.length) return null;
  return notifyUsers(userIds, {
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
  if (!ticket.isAssignee(me._id)) throw new ApiError(403, 'Only the people this task is assigned to can accept it');
  if (!ticket.markAccepted(me._id)) {
    return res.json({ success: true, message: 'Already accepted', ticket: ticket.toPublic() });
  }
  const acceptedAt = new Date();
  ticket.lastActivityAt = acceptedAt;
  await ticket.save();
  await log(ticket, me, 'accepted');

  // Tell whoever assigned it (and the creator, if different).
  const tell = [...new Set([ticket.accept.requestedBy, ticket.createdBy].filter(Boolean).map(String))].filter((id) => id !== String(me._id));
  const mins = Math.round((acceptedAt - (ticket.accept.requestedAt || acceptedAt)) / 60000);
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

// POST /api/tickets/:id/comments   { text, attachments?, mentions? }
// mentions = ids of people tagged with @Name: they get their own notification,
// and people not on the ticket can then open it.
async function addComment(req, res) {
  const ticket = await ticketFor(req.user, req.params.id);
  const attachments = checkAttachments(req.valid.attachments);
  const mentionIds = [...new Set((req.valid.mentions || []).map(String))].filter((id) => id !== String(req.user._id));
  const mentioned = mentionIds.length ? await User.find({ _id: { $in: mentionIds }, status: 'active' }) : [];
  for (const u of mentioned) {
    const id = String(u._id);
    const onIt = ticket.isAssignee(id) || String(ticket.createdBy) === id || ticket.isWatcher(id);
    if (!onIt && u.role !== 'admin') ticket.watchers.push(u._id);
  }
  // Swipe-to-reply: keep a short copy of the comment being answered.
  let replyTo;
  if (req.valid.replyTo) {
    const orig = await TicketActivity.findOne({ _id: req.valid.replyTo, ticket: ticket._id, kind: 'comment' }).populate('by', 'name');
    if (!orig) throw new ApiError(400, 'The message you are replying to no longer exists');
    const files = orig.attachments || [];
    const text = orig.text && !['(attachment)', '(photo)'].includes(orig.text) ? orig.text : '';
    replyTo = {
      id: orig._id,
      byName: orig.by?.name || '',
      text: short(text, 120),
      kind: text ? 'text' : files[0]?.type || 'text',
    };
  }
  const activity = await log(ticket, req.user, 'comment', { text: req.valid.text, attachments, hasVoice: hasLiveVoice(attachments), replyTo });
  // Photos/PDFs also show at the top of the ticket; voice notes only in the timeline.
  ticket.attachments.push(...attachments.filter((a) => !isVoice(a)));
  ticket.lastActivityAt = new Date();
  await ticket.save();
  activity.by = req.user;
  const mentionedIds = mentioned.map((u) => String(u._id));
  if (mentionedIds.length) {
    await notifyUsers(mentionedIds, {
      type: 'ticket_mention',
      title: `${req.user.name} mentioned you on T-${ticket.number}`,
      body: short(req.valid.text, 120) || short(ticket.title, 80),
      data: { screen: 'ticket', ticketId: ticket._id },
    });
  }
  await notifyUsers(othersOn(ticket, req.user).filter((id) => !mentionedIds.includes(id)), {
    type: 'ticket_comment',
    title: hasLiveVoice(attachments)
      ? `🎤 ${req.user.name} sent a voice note on T-${ticket.number}`
      : `${req.user.name} commented on T-${ticket.number}`,
    body: short(req.valid.text, 120) || 'Voice note',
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

// POST /api/tickets/:id/voice-heard   { url }
// Someone other than the sender played a voice note: it will be deleted 7 days later.
async function voiceHeard(req, res) {
  const ticket = await ticketFor(req.user, req.params.id);
  const { url } = req.valid;
  const me = String(req.user._id);
  let found = null;
  let sender = null;
  let doc = null;
  const inTicket = (ticket.attachments || []).find((a) => isVoice(a) && a.url === url);
  if (inTicket) { found = inTicket; sender = String(ticket.createdBy); doc = ticket; } else {
    const activities = await TicketActivity.find({ ticket: ticket._id, hasVoice: true });
    for (const act of activities) {
      const a = (act.attachments || []).find((x) => isVoice(x) && x.url === url);
      if (a) { found = a; sender = String(act.by?._id || act.by); doc = act; break; }
    }
  }
  if (!found || found.deletedAt) throw new ApiError(404, 'Voice note not found (it may have expired)');
  if (sender !== me && !found.heardAt) {
    found.heardAt = new Date();
    if (doc.markModified) doc.markModified('attachments');
    await doc.save();
  }
  res.json({
    success: true,
    heardAt: found.heardAt || null,
    deletesOn: found.heardAt ? new Date(found.heardAt.getTime() + VOICE_KEEP_DAYS * 86400000) : null,
  });
}

const VOICE_KEEP_DAYS = 7;

// Daily: voice notes heard more than 7 days ago are deleted (file + link).
async function voiceCleanup(now = new Date()) {
  const cutoff = new Date(now.getTime() - VOICE_KEEP_DAYS * 86400000);
  const docs = [
    ...(await Ticket.find({ hasVoice: true })),
    ...(await TicketActivity.find({ hasVoice: true })),
  ];
  const expired = [];
  for (const d of docs) {
    for (const a of d.attachments || []) {
      if (isVoice(a) && a.url && !a.deletedAt && a.heardAt && a.heardAt <= cutoff) expired.push({ d, a });
    }
  }
  if (!expired.length) return 0;
  await deletePhotos(expired.map((x) => x.a.url)); // throws if Cloudinary fails: retried tomorrow
  for (const { a } of expired) { a.url = undefined; a.deletedAt = now; }
  for (const d of new Set(expired.map((x) => x.d))) {
    d.hasVoice = hasLiveVoice(d.attachments);
    if (d.markModified) d.markModified('attachments');
    await d.save();
  }
  return expired.length;
}

// ---- Trash (admin only) -----------------------------------------------------

// DELETE /api/tickets/:id   – moves it to the trash (can be restored)
async function trash(req, res) {
  const ticket = await ticketFor(req.user, req.params.id);
  ticket.deletedAt = new Date();
  ticket.deletedBy = req.user._id;
  await removeVoiceNotes(ticket); // a trashed ticket needs no voice notes: deleted for good now
  await ticket.save();
  await log(ticket, req.user, 'trashed');
  const settings = await Settings.get();
  res.json({ success: true, message: `T-${ticket.number} moved to trash (kept ${settings.trashRetentionDays} days)` });
}

// GET /api/tickets/trash
async function listTrash(req, res) {
  const settings = await Settings.get();
  const tickets = await Ticket.find({ deletedAt: { $ne: null } }).sort({ deletedAt: -1 }).limit(req.valid.limit)
    .populate('assignedTo', PERSON).populate('createdBy', PERSON).populate('deletedBy', 'name');
  res.json({
    success: true,
    retentionDays: settings.trashRetentionDays,
    tickets: tickets.map((t) => ({
      ...t.toPublic(),
      deletedBy: t.deletedBy?.name,
      deletesOn: new Date(t.deletedAt.getTime() + settings.trashRetentionDays * 86400000),
    })),
  });
}

// POST /api/tickets/:id/restore
async function restore(req, res) {
  const ticket = await ticketFor(req.user, req.params.id, { trashed: true });
  ticket.deletedAt = undefined;
  ticket.deletedBy = undefined;
  ticket.lastActivityAt = new Date();
  await ticket.save();
  await log(ticket, req.user, 'restored');
  res.json({ success: true, message: `T-${ticket.number} restored`, ticket: ticket.toPublic() });
}

// Deletes tickets for good: the ticket, its history and its photos/PDFs.
async function purgeTickets(tickets) {
  if (!tickets.length) return 0;
  const ids = tickets.map((t) => t._id);
  const activity = await TicketActivity.find({ ticket: { $in: ids } });
  const files = [
    ...tickets.flatMap((t) => t.attachments || []),
    ...activity.flatMap((a) => a.attachments || []),
  ].filter((a) => a.url && a.type !== 'link'); // links are not our files
  let urls = [...new Set(files.map((a) => a.url))];
  // Files picked from Quick links & files belong to the library: never delete those.
  if (urls.length) {
    const kept = new Set((await Resource.find({ url: { $in: urls } }).select('url')).map((r) => r.url));
    urls = urls.filter((u) => !kept.has(u));
  }
  if (urls.length) await deletePhotos(urls).catch(() => {}); // files: best effort
  await TicketActivity.deleteMany({ ticket: { $in: ids } });
  await Ticket.deleteMany({ _id: { $in: ids } });
  return ids.length;
}

// DELETE /api/tickets/:id/permanent
async function deleteForGood(req, res) {
  const ticket = await ticketFor(req.user, req.params.id, { trashed: true });
  await purgeTickets([ticket]);
  res.json({ success: true, message: `T-${ticket.number} deleted for good` });
}

// DELETE /api/tickets/trash   – empty the whole trash
async function emptyTrash(req, res) {
  const n = await purgeTickets(await Ticket.find({ deletedAt: { $ne: null } }));
  res.json({ success: true, message: `${n} ticket${n === 1 ? '' : 's'} deleted for good` });
}

module.exports = {
  widget,
  voiceHeard, voiceCleanup, trash, listTrash, restore, deleteForGood, emptyTrash, purgeTickets, accept, approve, reject, create, list, summary, ticketSummary, followUpsDue, getOne, update, changeStatus, addComment, setFollowUp, clearFollowUp };
