// Login and password changes.
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { env } = require('../config/env');
const { ApiError } = require('../utils/ApiError');

function signToken(user) {
  // sub = who, role = what they can do, tv = token version (for forced logout)
  return jwt.sign({ sub: String(user._id), role: user.role, tv: user.tokenVersion }, env.jwtSecret, {
    expiresIn: env.jwtExpiresIn,
  });
}

// POST /api/auth/login   { phone, password, deviceId }
async function login(req, res) {
  const { phone, password, deviceId } = req.valid;

  const user = await User.findOne({ phone }).select('+passwordHash');
  // Same message for "no such user" and "wrong password", so nobody can
  // find out which phone numbers are registered.
  if (!user || !(await user.checkPassword(password))) {
    throw new ApiError(401, 'Wrong phone number or password');
  }
  if (user.status === 'blocked') throw new ApiError(403, 'Your account has been blocked. Contact admin.');

  // Device binding for employees: first login locks the account to that phone.
  if (user.role === 'employee') {
    if (!deviceId) throw new ApiError(400, 'Device id is required');
    if (!user.deviceId) {
      user.deviceId = deviceId;
    } else if (user.deviceId !== deviceId) {
      throw new ApiError(403, 'This account is registered on another phone. Ask admin to reset your device.');
    }
  }

  user.lastLoginAt = new Date();
  await user.save();

  res.json({ success: true, token: signToken(user), user: user.toPublic() });
}

// POST /api/auth/change-password   { currentPassword, newPassword }
async function changePassword(req, res) {
  const { currentPassword, newPassword } = req.valid;
  const user = await User.findById(req.user._id).select('+passwordHash');
  if (!(await user.checkPassword(currentPassword))) throw new ApiError(400, 'Current password is wrong');

  await user.setPassword(newPassword);
  user.tokenVersion += 1; // log out other sessions
  await user.save();

  res.json({ success: true, message: 'Password changed', token: signToken(user) });
}

module.exports = { login, changePassword, signToken };
