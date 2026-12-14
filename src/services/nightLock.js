// Night lock: between `nightLockAt` and `nightUnlockAt` (office time) employees
// can't use the app. An admin can open it for one person for a while
// (`user.lockOverrideUntil`). Admins are never locked.
const { localParts, toMinutes } = require('../utils/time');

// Is `minutes` (since midnight) inside the lock window? The window usually
// crosses midnight, e.g. 21:00 -> 08:00.
function inWindow(minutes, from, until) {
  return from <= until ? minutes >= from && minutes < until : minutes >= from || minutes < until;
}

// The real moment, after `now`, when the office clock next shows `targetMin`.
function nextAt(now, settings, targetMin) {
  const { minutes } = localParts(now, settings.timezone);
  let diff = (targetMin - minutes + 1440) % 1440;
  if (diff === 0) diff = 1440;
  const startOfMinute = new Date(Math.floor(now.getTime() / 60000) * 60000);
  return new Date(startOfMinute.getTime() + diff * 60000);
}

/**
 * The lock state for one user right now.
 * { enabled, lockAt, unlockAt, locked, nightNow, unlockedUntil, nextChangeAt }
 *  - nightNow: inside the lock hours (for everyone)
 *  - locked:   this user is locked out right now
 *  - nextChangeAt: when `locked` will change next (the app re-checks then)
 */
function lockState(settings, user, now = new Date()) {
  const enabled = Boolean(settings.nightLockEnabled);
  const lockAt = settings.nightLockAt || '21:00';
  const unlockAt = settings.nightUnlockAt || '08:00';
  const base = { enabled, lockAt, unlockAt };
  if (!enabled || user.role === 'admin') return { ...base, locked: false, nightNow: false, nextChangeAt: null };

  const from = toMinutes(lockAt);
  const until = toMinutes(unlockAt);
  const { minutes } = localParts(now, settings.timezone);
  const nightNow = inWindow(minutes, from, until);
  const override = user.lockOverrideUntil && user.lockOverrideUntil > now ? user.lockOverrideUntil : null;

  if (!nightNow) return { ...base, locked: false, nightNow, nextChangeAt: nextAt(now, settings, from) };
  const morning = nextAt(now, settings, until);
  if (override) {
    return { ...base, locked: false, nightNow, unlockedUntil: override, nextChangeAt: override < morning ? override : morning };
  }
  return { ...base, locked: true, nightNow, nextChangeAt: morning };
}

// When "unlock until morning" ends.
function morningAfter(settings, now = new Date()) {
  return nextAt(now, settings, toMinutes(settings.nightUnlockAt || '08:00'));
}

// Requests a locked employee may still make (to see the lock screen, ask admin,
// stop an alarm, log out).
const ALLOWED = [
  ['GET', /^\/api\/me$/],
  ['PUT', /^\/api\/me\/fcm-token$/],
  ['DELETE', /^\/api\/me\/fcm-token$/],
  ['POST', /^\/api\/me\/unlock-request$/],
  ['POST', /^\/api\/rings\/[0-9a-f]{24}\/seen$/],
  ['POST', /^\/api\/tickets\/[0-9a-f]{24}\/accept$/],
  ['GET', /^\/api\/notifications/],
];
const allowedWhileLocked = (method, path) => ALLOWED.some(([m, re]) => m === method && re.test(path));

module.exports = { lockState, morningAfter, allowedWhileLocked, inWindow };
