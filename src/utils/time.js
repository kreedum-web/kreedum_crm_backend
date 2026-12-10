// Small helpers for "HH:mm" time strings like "11:00" or "12:30".

const TIME_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

// "12:30" -> 750 (minutes since midnight). Makes times easy to compare.
function toMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

const WEEK_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

module.exports = { TIME_REGEX, toMinutes, WEEK_DAYS };
