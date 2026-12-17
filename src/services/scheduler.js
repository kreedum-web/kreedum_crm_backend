// Timed reminders. A small loop runs every minute and checks:
//   1. Check-in reminder  – at 12:00 (setting), to everyone who should be at work but hasn't checked in.
//   2. Check-out reminder – at 20:30 (setting), to everyone who checked in but not out.
//   3. Follow-up due      – when a ticket's follow-up time arrives, remind the assignee (once).
//   4. Ticket overdue     – when a due date passes, tell the assignee and admins (once).
//   5. Accept alarm       – a task not yet accepted rings the assignee's phone every few
//                           minutes (only between acceptAlarmFrom and acceptAlarmUntil);
//                           after acceptEscalateAfterMinutes, admins are told once.
//
// Reminders 1 and 2 only fire within 60 minutes after their time. If the server was off
// at 12:00 and starts at 6 pm, it does NOT send a pointless "check in" reminder.
const Settings = require('../models/Settings');
const Attendance = require('../models/Attendance');
const User = require('../models/User');
const { Ticket, ACTIVE } = require('../models/Ticket');
const { claimOnce } = require('../models/JobRun');
const { localParts, toMinutes } = require('../utils/time');
const { rulesFor } = require('./attendance.service');
const { notifyUsers } = require('./notify');
const { deletePhotos, isConfigured: cloudinaryConfigured } = require('../utils/cloudinary');

const WINDOW_MINUTES = 60;
const inWindow = (nowMin, at) => nowMin >= toMinutes(at) && nowMin < toMinutes(at) + WINDOW_MINUTES;

async function checkInReminder(now, settings) {
  const { date, minutes } = localParts(now, settings.timezone);
  if (!inWindow(minutes, settings.checkInReminderAt)) return 0;
  if (!(await claimOnce(`checkin-reminder:${date}`))) return 0;

  // Reuse the Today board logic: it already knows about leave, holidays and weekly offs.
  const { buildTodayBoard } = require('../controllers/attendance.controller');
  const board = await buildTodayBoard(date);
  const ids = board.employees.filter((r) => r.status === 'not_checked_in').map((r) => r.employee.id);
  await notifyUsers(ids, {
    type: 'check_in_reminder',
    title: "You haven't checked in yet",
    body: `Check in before ${settings.lateAfter} to be marked on time.`,
    data: { screen: 'home' },
    channel: 'checkin_reminder_v1',
  });
  return ids.length;
}

// At each person's own shift start (their timings, or the company's): a reminder
// with the check-in sound to everyone who should be at work and hasn't checked in.
// Not sent to people on leave, weekly off or a holiday (the Today board knows).
async function shiftStartReminder(now, settings) {
  const { date, minutes } = localParts(now, settings.timezone);
  const employees = await User.find({ role: 'employee', status: 'active' }).select('timings');
  const startOf = new Map(employees.map((u) => [String(u._id), rulesFor(u, settings).shiftStart]));
  const due = [...new Set(startOf.values())].filter((at) => inWindow(minutes, at));
  if (!due.length) return 0;

  let sent = 0;
  let board = null;
  for (const at of due) {
    if (!(await claimOnce(`checkin-start:${date}:${at}`))) continue;
    if (!board) {
      const { buildTodayBoard } = require('../controllers/attendance.controller');
      board = await buildTodayBoard(date);
    }
    const ids = board.employees
      .filter((r) => r.status === 'not_checked_in' && startOf.get(String(r.employee.id)) === at)
      .map((r) => r.employee.id);
    if (!ids.length) continue;
    const t = rulesFor(employees.find((u) => String(u._id) === String(ids[0])), settings);
    await notifyUsers(ids, {
      type: 'check_in_reminder',
      title: 'Your shift has started: please check in',
      body: `Check in before ${t.lateAfter} to be marked on time.`,
      data: { screen: 'home' },
      channel: 'checkin_reminder_v1',
    });
    sent += ids.length;
  }
  return sent;
}

async function checkOutReminder(now, settings) {
  const { date, minutes } = localParts(now, settings.timezone);
  if (!inWindow(minutes, settings.checkOutReminderAt)) return 0;
  if (!(await claimOnce(`checkout-reminder:${date}`))) return 0;

  const records = await Attendance.find({ date, checkIn: { $ne: null }, checkOut: null });
  const ids = records.map((r) => r.user);
  await notifyUsers(ids, {
    type: 'check_out_reminder',
    title: "Don't forget to check out",
    body: 'Check out before leaving so your working hours are recorded.',
    data: { screen: 'home' },
  });
  return ids.length;
}

async function followUpReminders(now) {
  const due = await Ticket.find({ status: { $in: ACTIVE }, followUpAt: { $lte: now }, followUpNotifiedAt: null, deletedAt: null });
  for (const t of due) {
    t.followUpNotifiedAt = now;
    await t.save(); // mark first, so a slow push never causes a double reminder
    await notifyUsers(t.assigneeIds(), {
      type: 'follow_up_due',
      title: `Follow up: T-${t.number}`,
      body: t.followUpNote || t.title,
      data: { screen: 'ticket', ticketId: t._id },
    });
  }
  return due.length;
}

async function overdueAlerts(now) {
  const overdue = await Ticket.find({ status: { $in: ACTIVE }, dueAt: { $lte: now }, overdueNotifiedAt: null, deletedAt: null });
  if (!overdue.length) return 0;
  const admins = await User.find({ role: 'admin', status: 'active' });
  for (const t of overdue) {
    t.overdueNotifiedAt = now;
    await t.save();
    const assignees = await User.find({ _id: { $in: t.assigneeIds() } });
    await notifyUsers(t.assigneeIds(), {
      type: 'ticket_overdue',
      title: `T-${t.number} is overdue`,
      body: `"${t.title}" has passed its due date. Update the status or add a comment.`,
      data: { screen: 'ticket', ticketId: t._id },
    });
    await notifyUsers(admins.map((a) => String(a._id)).filter((id) => !t.isAssignee(id)), {
      type: 'ticket_overdue',
      title: `T-${t.number} is overdue`,
      body: `${assignees.map((u) => u.name).join(', ') || 'Employee'}: "${t.title}"`,
      data: { screen: 'ticket', ticketId: t._id },
    });
  }
  return overdue.length;
}

async function acceptAlarms(now, settings) {
  const waiting = (await Ticket.find({
    status: { $in: ACTIVE },
    deletedAt: null,
    $or: [{ 'accept.pending.0': { $exists: true } }, { 'accept.required': true, 'accept.acceptedAt': null }],
  })).filter((t) => t.awaitingAccept);
  if (!waiting.length) return { rang: 0, escalated: 0 };

  const { minutes } = localParts(now, settings.timezone);
  const ringHours = minutes >= toMinutes(settings.acceptAlarmFrom) && minutes < toMinutes(settings.acceptAlarmUntil);
  const every = (settings.acceptAlarmEveryMinutes || 2) * 60000 - 5000; // 5 s slack for the 1-minute loop
  let rang = 0;
  let escalated = 0;

  for (const t of waiting) {
    const pending = t.pendingIds(); // each person who still has to accept
    // Ring again.
    if (settings.acceptAlarmEnabled && ringHours && (!t.accept.lastAlarmAt || now - t.accept.lastAlarmAt >= every)) {
      t.accept.lastAlarmAt = now;
      t.accept.alarms = (t.accept.alarms || 0) + 1;
      await t.save(); // mark first, so a slow push never double-rings
      const waitedMin = Math.round((now - (t.accept.requestedAt || now)) / 60000);
      await notifyUsers(pending, {
        type: 'ticket_accept',
        title: `Accept task T-${t.number}`,
        body: `${t.title} · waiting ${waitedMin} min. Open and tap Accept to stop this alarm.`,
        data: { screen: 'ticket', ticketId: t._id },
        alarm: true,
        tag: `accept-${t._id}`,
        inbox: false, // the first notification is already in their list
      });
      rang += 1;
    }
    // Tell admins once if it's still not accepted (counted in working minutes is overkill: plain minutes).
    const limit = (settings.acceptEscalateAfterMinutes || 30) * 60000;
    if (!t.accept.escalatedAt && t.accept.requestedAt && now - t.accept.requestedAt >= limit && ringHours) {
      t.accept.escalatedAt = now;
      await t.save();
      const admins = await User.find({ role: 'admin', status: 'active' }).select('_id');
      const ids = [...new Set([...admins.map((a) => String(a._id)), String(t.accept.requestedBy || '')])]
        .filter((id) => id && !pending.includes(id));
      const who = (await User.find({ _id: { $in: pending } }).select('name')).map((u) => u.name).join(', ');
      await notifyUsers(ids, {
        type: 'ticket_not_accepted',
        title: `T-${t.number} not accepted yet`,
        body: `${who} hasn't accepted "${t.title}" for ${Math.round((now - t.accept.requestedAt) / 60000)} min.`,
        data: { screen: 'ticket', ticketId: t._id },
      });
      escalated += 1;
    }
  }
  return { rang, escalated };
}

// Once a day: delete check-in/out selfies older than the retention period from
// Cloudinary, and remove the links from the records. Times and status are kept.
async function selfieCleanup(now, settings) {
  if (!cloudinaryConfigured()) return 0;
  const { date } = localParts(now, settings.timezone);
  if (!(await claimOnce(`selfie-cleanup:${date}`))) return 0;

  const days = settings.selfieRetentionDays || 30;
  const [y, m, d] = date.split('-').map(Number);
  const cutoff = new Date(Date.UTC(y, m - 1, d - days)).toISOString().slice(0, 10); // keep dates >= cutoff

  const old = await Attendance.find({
    date: { $lt: cutoff },
    $or: [{ 'checkIn.photoUrl': { $ne: null } }, { 'checkOut.photoUrl': { $ne: null } }],
  }).limit(2000);
  if (!old.length) return 0;

  const urls = old.flatMap((r) => [r.checkIn?.photoUrl, r.checkOut?.photoUrl]).filter(Boolean);
  await deletePhotos(urls); // throws if Cloudinary fails: then links are kept and we retry tomorrow
  for (const r of old) {
    if (r.checkIn) r.checkIn.photoUrl = undefined;
    if (r.checkOut) r.checkOut.photoUrl = undefined;
    r.photosDeletedAt = now;
    await r.save();
  }
  console.log(`Selfie cleanup: removed ${urls.length} photos older than ${days} days`);
  return urls.length;
}

// Once a day: tickets in the trash longer than Settings.trashRetentionDays are deleted for good.
async function trashCleanup(now, settings) {
  const { date } = localParts(now, settings.timezone);
  if (!(await claimOnce(`trash-cleanup:${date}`))) return 0;
  const cutoff = new Date(now.getTime() - (settings.trashRetentionDays || 30) * 86400000);
  const old = await Ticket.find({ deletedAt: { $ne: null, $lte: cutoff } }).limit(500);
  const { purgeTickets } = require('../controllers/ticket.controller');
  const n = await purgeTickets(old);
  if (n) console.log(`Trash cleanup: deleted ${n} tickets older than ${settings.trashRetentionDays} days`);
  return n;
}

// Once a day: delete voice notes heard more than 7 days ago.
async function voiceDaily(now, settings) {
  const { date } = localParts(now, settings.timezone);
  if (!(await claimOnce(`voice-cleanup:${date}`))) return 0;
  const { voiceCleanup } = require('../controllers/ticket.controller');
  const n = await voiceCleanup(now);
  if (n) console.log(`Voice cleanup: deleted ${n} voice notes heard over 7 days ago`);
  return n;
}

// One pass of all checks. Exported so it can be tested with a fake "now".
async function runReminders(now = new Date()) {
  const settings = await Settings.get();
  const result = { checkIn: 0, checkOut: 0, followUps: 0, overdue: 0, selfiesDeleted: 0, acceptAlarms: 0, acceptEscalated: 0, trashDeleted: 0 };
  if (settings.remindersEnabled) {
    result.shiftStart = await shiftStartReminder(now, settings);
    result.checkIn = await checkInReminder(now, settings);
    result.checkOut = await checkOutReminder(now, settings);
  }
  result.followUps = await followUpReminders(now);
  result.overdue = await overdueAlerts(now);
  try {
    const a = await acceptAlarms(now, settings);
    result.acceptAlarms = a.rang;
    result.acceptEscalated = a.escalated;
  } catch (err) {
    console.error('Accept alarms failed:', err.message);
  }
  try {
    result.voiceDeleted = await voiceDaily(now, settings);
  } catch (err) {
    console.error('Voice note cleanup failed (will retry tomorrow):', err.message);
  }
  try {
    result.trashDeleted = await trashCleanup(now, settings);
  } catch (err) {
    console.error('Trash cleanup failed (will retry tomorrow):', err.message);
  }
  try {
    result.selfiesDeleted = await selfieCleanup(now, settings);
  } catch (err) {
    console.error('Selfie cleanup failed (will retry tomorrow):', err.message);
  }
  return result;
}

let timer = null;
let running = false;
function startScheduler() {
  if (timer) return;
  const tick = async () => {
    if (running) return; // previous run still going: skip this minute
    running = true;
    try {
      await runReminders();
    } catch (err) {
      console.error('Reminder run failed:', err.message);
    } finally {
      running = false;
    }
  };
  timer = setInterval(tick, 60 * 1000);
  setTimeout(tick, 5000); // also run shortly after start-up
  console.log('Reminder scheduler started (checks every minute)');
}

module.exports = { runReminders, startScheduler };
