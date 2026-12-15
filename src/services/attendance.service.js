// The attendance rules live here, separate from the HTTP code, so they are
// easy to read and change.
const { toMinutes, localParts, weekdayOf, datesOfMonth, fromMinutes, datesBetween } = require('../utils/time');

// The timings that apply to one person: their own (set on their profile) or
// the company's (Attendance settings). Each of the three can be set separately.
function rulesFor(user, settings) {
  const t = user?.timings || {};
  return {
    shiftStart: t.shiftStart || settings.shiftStart,
    lateAfter: t.lateAfter || settings.lateAfter,
    halfDayAfter: t.halfDayAfter || settings.halfDayAfter,
    custom: Boolean(t.shiftStart || t.lateAfter || t.halfDayAfter),
  };
}

// Check-in time (minutes since midnight) -> status. `settings` is the company
// settings or rulesFor(user, settings).
//   up to 12:30 -> present,  12:31–14:00 -> late,  after 14:00 -> half_day
function statusForCheckIn(minutes, settings) {
  if (minutes <= toMinutes(settings.lateAfter)) return 'present';
  if (minutes <= toMinutes(settings.halfDayAfter)) return 'late';
  return 'half_day';
}

// The first date we expect this person at work (no "absent" before it).
function startDateOf(user, timeZone) {
  return localParts(user.joinedOn || user.createdAt, timeZone).date;
}

// Turns a local date + "minutes since midnight" in the office timezone into a real Date.
// Used when the admin types a time like "18:30" for a day.
function zonedToDate(dateStr, minutes, timeZone) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d, 0, minutes);
  const p = localParts(new Date(guess), timeZone);
  const [py, pm, pd] = p.date.split('-').map(Number);
  const offset = Date.UTC(py, pm - 1, pd, 0, p.minutes) - guess; // e.g. +5:30 for India
  return new Date(guess - offset);
}

function punchView(p) {
  if (!p) return null;
  return { time: p.time, localTime: p.minutes != null ? fromMinutes(p.minutes) : null, photoUrl: p.photoUrl,
    distanceMeters: p.distanceMeters, accuracy: p.accuracy, faceScore: p.faceScore, lat: p.lat, lng: p.lng };
}

// What one day looks like for one person, whether or not there is a record.
//   record:   the Attendance document for that date (or undefined)
//   holiday:  the Holiday document for that date (or undefined)
//   leave:    the approved Leave covering that date (or undefined)
function dayView({ date, record, holiday, leave, user, today, startDate }) {
  const base = { date, weekday: weekdayOf(date), holidayName: holiday?.name,
    leave: leave ? { id: leave._id, type: leave.type, reason: leave.reason } : null };

  if (record) {
    return {
      ...base,
      status: record.status,
      checkIn: punchView(record.checkIn),
      checkOut: punchView(record.checkOut),
      workedMinutes: record.workedMinutes ?? null,
      onOffDay: record.onOffDay || false,
      missingCheckOut: Boolean(record.checkIn && !record.checkOut && date < today),
      adminEdited: Boolean(record.adminEdit?.at),
      photosDeleted: Boolean(record.photosDeletedAt), // selfies removed after the retention period
      adminNote: record.adminEdit?.note,
      recordId: record._id,
    };
  }

  let status = null; // null = nothing to show (future, or before they joined)
  if (holiday) status = 'holiday';
  else if (user.weeklyOff?.day === weekdayOf(date)) status = 'weekly_off';
  else if (leave) status = 'leave';
  else if (date < startDate || date > today) status = null;
  else if (date === today) status = 'not_checked_in';
  else status = 'absent';

  return { ...base, status, checkIn: null, checkOut: null, workedMinutes: null, onOffDay: false, missingCheckOut: false };
}

// Builds the whole month for the calendar screen, plus the totals.
// Approved leaves -> Map of date -> leave, e.g. a 3-day leave fills 3 dates.
function leaveMap(leaves) {
  const map = new Map();
  for (const l of leaves) for (const d of datesBetween(l.from, l.to)) map.set(d, l);
  return map;
}

function buildMonth({ month, user, records, holidays, leaves = [], settings, now = new Date() }) {
  const today = localParts(now, settings.timezone).date;
  const startDate = startDateOf(user, settings.timezone);
  const byDate = new Map(records.map((r) => [r.date, r]));
  const holidayByDate = new Map(holidays.map((h) => [h.date, h]));
  const leaveByDate = leaveMap(leaves);

  const days = datesOfMonth(month).map((date) =>
    dayView({ date, record: byDate.get(date), holiday: holidayByDate.get(date), leave: leaveByDate.get(date), user, today, startDate })
  );

  const summary = { present: 0, late: 0, half_day: 0, absent: 0, leave: 0, weekly_off: 0, holiday: 0, workedMinutes: 0, missingCheckOut: 0 };
  for (const d of days) {
    if (d.status in summary) summary[d.status] += 1;
    summary.workedMinutes += d.workedMinutes || 0;
    if (d.missingCheckOut) summary.missingCheckOut += 1;
  }
  return { month, today, days, summary };
}

module.exports = { rulesFor, leaveMap, statusForCheckIn, startDateOf, zonedToDate, dayView, buildMonth, punchView };
