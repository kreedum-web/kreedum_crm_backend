// Protects routes.
// requireAuth  -> the request must carry a valid login token.
// requireRole  -> the logged-in user must have one of the given roles.
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { env } = require('../config/env');
const { ApiError } = require('../utils/ApiError');
const Settings = require('../models/Settings');
const { lockState, allowedWhileLocked } = require('../services/nightLock');

async function requireAuth(req, _res, next) {
  // The app sends:  Authorization: Bearer <token>
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) throw new ApiError(401, 'Please log in');

  let payload;
  try {
    payload = jwt.verify(token, env.jwtSecret);
  } catch {
    throw new ApiError(401, 'Session expired, please log in again');
  }

  // We load the user from the database on every request (cheap for ~50 users).
  // This is what makes "Block" work instantly instead of waiting for the token to expire.
  const user = await User.findById(payload.sub);
  if (!user) throw new ApiError(401, 'Account not found');
  if (user.status === 'blocked') throw new ApiError(403, 'Your account has been blocked. Contact admin.');
  if (user.tokenVersion !== payload.tv) throw new ApiError(401, 'Session expired, please log in again');

  req.user = user;

  // Night lock (employees only).
  if (user.role !== 'admin') {
    const settings = await Settings.get();
    req.settings = settings;
    if (settings.nightLockEnabled) {
      const lock = lockState(settings, user);
      req.lock = lock;
      const path = (req.originalUrl || '').split('?')[0];
      if (lock.locked && !allowedWhileLocked(req.method, path)) {
        throw new ApiError(423, `The app is locked for the night. It opens at ${lock.unlockAt}.`, { code: 'NIGHT_LOCK', lock });
      }
    }
  }
  next();
}

function requireRole(...roles) {
  return (req, _res, next) => {
    if (!roles.includes(req.user.role)) throw new ApiError(403, 'You do not have permission to do this');
    next();
  };
}

module.exports = { requireAuth, requireRole };
