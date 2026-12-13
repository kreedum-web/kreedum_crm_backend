// Admin-only: manage employee accounts.
const mongoose = require('mongoose');
const User = require('../models/User');
const { ApiError } = require('../utils/ApiError');
const { notify } = require('../services/notify');
const { WEEK_DAYS } = require('../utils/time');
const govIdUtil = require('../utils/govId');
const { Department, ensureDefaults } = require('../models/Department');

// Department must be one from the admin's list (stored by its proper name).
async function checkDepartment(name) {
  if (name === undefined || name === '') return undefined;
  await ensureDefaults();
  const dep = await Department.findOne({ key: name.trim().toLowerCase() });
  if (!dep) throw new ApiError(400, `Unknown department "${name}". Add it in Settings → Departments first.`);
  return dep.name;
}

// Saves a government ID; turns "already used" into a clear message.
async function saveWithGovId(user) {
  try {
    await user.save();
  } catch (err) {
    if (err.code === 11000 && JSON.stringify(err.keyValue || err.keyPattern || {}).includes('govId')) {
      throw new ApiError(409, 'This government ID is already registered to another person');
    }
    throw err;
  }
}

async function findUserOr404(id) {
  if (!mongoose.isValidObjectId(id)) throw new ApiError(400, 'Invalid id');
  const user = await User.findById(id);
  if (!user) throw new ApiError(404, 'Employee not found');
  return user;
}

// Stops the admin from locking everyone out (e.g. blocking the only admin).
async function ensureAnotherActiveAdmin(user) {
  if (user.role !== 'admin') return;
  const others = await User.countDocuments({ role: 'admin', status: 'active', _id: { $ne: user._id } });
  if (others === 0) throw new ApiError(400, 'There must be at least one active admin');
}

// Escapes text so it can be safely used inside a search pattern.
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// GET /api/employees?search=&status=&role=
async function list(req, res) {
  const { search, status, role } = req.valid;
  const filter = {};
  if (status) filter.status = status;
  if (role) filter.role = role;
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ name: rx }, { phone: rx }, { designation: rx }, { department: rx }];
  }
  const users = await User.find(filter).sort({ status: 1, name: 1 });
  res.json({ success: true, count: users.length, employees: users.map((u) => u.toPublic()) });
}

// POST /api/employees
async function create(req, res) {
  const { password, weeklyOffDay, govIdType, govIdNumber, ...data } = req.valid;
  const role = data.role || 'employee';
  if (role === 'employee' && (!govIdType || !govIdNumber)) {
    throw new ApiError(400, "Enter the employee's government ID (Aadhaar, PAN, …)");
  }
  data.department = await checkDepartment(data.department);
  const user = new User(data);
  if (weeklyOffDay !== undefined) user.weeklyOff = { day: weeklyOffDay };
  if (govIdType && govIdNumber) user.govId = govIdUtil.prepare(govIdType, govIdNumber, req.user._id);
  await user.setPassword(password);
  await saveWithGovId(user); // a duplicate phone is caught by the error middleware (409)
  res.status(201).json({ success: true, employee: user.toPublic() });
}

// GET /api/employees/:id
// Later this will also include attendance summary, tickets and leaves.
async function getOne(req, res) {
  const user = await findUserOr404(req.params.id);
  res.json({ success: true, employee: user.toPublic() });
}

// PATCH /api/employees/:id
async function update(req, res) {
  const user = await findUserOr404(req.params.id);
  const { weeklyOffDay, ...data } = req.valid;

  if (data.role === 'employee' && user.role === 'admin') await ensureAnotherActiveAdmin(user);

  if (data.department !== undefined) data.department = await checkDepartment(data.department);
  Object.assign(user, data);
  if (weeklyOffDay !== undefined) {
    user.weeklyOff = { day: weeklyOffDay }; // admin sets it directly, clears any request
  }
  await user.save();
  res.json({ success: true, employee: user.toPublic() });
}

// POST /api/employees/:id/gov-id   { type, number }
// Only for people who don't have one yet (e.g. added before this feature). Once set, it can never change.
async function setGovId(req, res) {
  const user = await findUserOr404(req.params.id);
  if (user.govId?.type) throw new ApiError(409, 'Government ID is already set and cannot be changed');
  user.govId = govIdUtil.prepare(req.valid.type, req.valid.number, req.user._id);
  await saveWithGovId(user);
  res.json({ success: true, message: 'Government ID saved', employee: user.toPublic() });
}

// GET /api/employees/:id/gov-id   (admin: see the full number)
async function revealGovId(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new ApiError(400, 'Invalid id');
  const user = await User.findById(req.params.id).select('+govId.enc');
  if (!user) throw new ApiError(404, 'Employee not found');
  if (!user.govId?.type) throw new ApiError(404, 'No government ID saved');
  res.json({ success: true, govId: { ...govIdUtil.masked(user.govId), number: govIdUtil.reveal(user.govId) } });
}

// POST /api/employees/:id/block   { reason? }
async function block(req, res) {
  const user = await findUserOr404(req.params.id);
  if (String(user._id) === String(req.user._id)) throw new ApiError(400, 'You cannot block yourself');
  if (user.status === 'blocked') throw new ApiError(400, 'Already blocked');
  await ensureAnotherActiveAdmin(user);

  user.status = 'blocked';
  user.blockedReason = req.valid.reason;
  user.blockedAt = new Date();
  user.tokenVersion += 1; // kicks them out of the app immediately
  await user.save();
  res.json({ success: true, message: `${user.name} has been blocked`, employee: user.toPublic() });
}

// POST /api/employees/:id/unblock
async function unblock(req, res) {
  const user = await findUserOr404(req.params.id);
  if (user.status === 'active') throw new ApiError(400, 'Account is not blocked');
  user.status = 'active';
  user.blockedReason = undefined;
  user.blockedAt = undefined;
  await user.save();
  res.json({ success: true, message: `${user.name} has been unblocked`, employee: user.toPublic() });
}

// POST /api/employees/:id/reset-password   { newPassword }
async function resetPassword(req, res) {
  const user = await findUserOr404(req.params.id);
  await user.setPassword(req.valid.newPassword);
  user.tokenVersion += 1;
  await user.save();
  res.json({ success: true, message: 'Password reset. Share the new password with the employee.' });
}

// POST /api/employees/:id/reset-device   (employee got a new phone)
async function resetDevice(req, res) {
  const user = await findUserOr404(req.params.id);
  user.deviceId = undefined;
  user.fcmToken = undefined;
  user.tokenVersion += 1;
  await user.save();
  res.json({ success: true, message: 'Device reset. The next phone they log in from will be registered.' });
}

// POST /api/employees/:id/weekly-off/approve  |  /reject
async function decideWeeklyOff(req, res) {
  const approve = req.path.endsWith('/approve');
  const user = await findUserOr404(req.params.id);
  const requested = user.weeklyOff?.requestedDay;
  if (requested === undefined || requested === null) throw new ApiError(400, 'No pending weekly off request');

  user.weeklyOff = approve ? { day: requested } : { day: user.weeklyOff.day };
  await user.save();
  await notify(user._id, {
    type: 'weekly_off_decided',
    title: approve ? 'Weekly off changed' : 'Weekly off change rejected',
    body: approve ? `Your weekly off is now ${WEEK_DAYS[requested]}.` : `Your weekly off stays ${WEEK_DAYS[user.weeklyOff.day]}.`,
    data: { screen: 'profile' },
  });
  res.json({ success: true, message: approve ? 'Weekly off change approved' : 'Weekly off change rejected', employee: user.toPublic() });
}

// GET /api/employees/requests/weekly-off   (list of pending requests for admin home)
async function pendingWeeklyOff(_req, res) {
  const users = await User.find({ 'weeklyOff.requestedDay': { $ne: null } }).sort({ 'weeklyOff.requestedAt': 1 });
  res.json({ success: true, count: users.length, employees: users.map((u) => u.toPublic()) });
}

// GET /api/people   (everyone: colleagues to assign a ticket to)
// Only names, departments and photos: no phone numbers or other personal details.
async function directory(_req, res) {
  const users = await User.find({ status: 'active' }).sort({ name: 1 });
  res.json({
    success: true,
    people: users.map((u) => ({ id: u._id, name: u.name, department: u.department, role: u.role, photoUrl: u.photoUrl || u.face?.photoUrl })),
  });
}

module.exports = { directory, setGovId, revealGovId, list, create, getOne, update, block, unblock, resetPassword, resetDevice, decideWeeklyOff, pendingWeeklyOff };
