// Helpers for dates and "HH:mm" times.
// IMPORTANT: attendance always uses the SERVER's clock converted to the office
// timezone (Asia/Kolkata). The phone's clock is never trusted.

const TIME_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;
const WEEK_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// "12:30" -> 750 (minutes since midnight). Makes times easy to compare.
function toMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

// 750 -> "12:30"
function fromMinutes(min) {
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}

// Takes a real moment in time and tells you what the date/time is in the office timezone.
// localParts(new Date(), 'Asia/Kolkata') -> { date: '2026-12-10', minutes: 1000, weekday: 4 }
function localParts(when, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(when).map((p) => [p.type, p.value])
  );
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  return { date, minutes: Number(parts.hour) * 60 + Number(parts.minute), weekday: weekdayOf(date) };
}

// '2026-12-10' -> 4 (Thursday). Pure calendar maths, no timezone involved.
function weekdayOf(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

// '2026-12' -> ['2026-12-01', ..., '2026-12-31']
function datesOfMonth(month) {
  const [y, m] = month.split('-').map(Number);
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
}

// '2026-12-30', '2027-01-02' -> ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']
function datesBetween(from, to) {
  const out = [];
  const [y, m, d] = from.split('-').map(Number);
  for (let i = 0; ; i += 1) {
    const ds = new Date(Date.UTC(y, m - 1, d + i)).toISOString().slice(0, 10);
    if (ds > to || i > 366) break;
    out.push(ds);
  }
  return out;
}

module.exports = { datesBetween, TIME_REGEX, DATE_REGEX, MONTH_REGEX, WEEK_DAYS, toMinutes, fromMinutes, localParts, weekdayOf, datesOfMonth };
