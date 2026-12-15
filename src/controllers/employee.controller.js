// Admin-only: manage employee accounts.
const mongoose = require('mongoose');
const User = require('../models/User');
const { ApiError } = require('../utils/ApiError');
const { notify, notifyAdmins } = require('../services/notify');
const { WEEK_DAYS } = require('../utils/time');
const govIdUtil = require('../utils/govId');
const { checkGovIdPhoto, protectedViewUrl, assertOurPhoto } = require('../utils/cloudinary');
const { Department, ensureDefaults } = require('../models/Department');
const Settings = require('../models/Settings');
const { lockState, morningAfter } = require('../services/nightLock');
const { rulesFor } = require('../services/attendance.service');
const { toMinutes } = require('../utils/time');

// Department must be one from the admin's list (stored by its proper name).
async function checkDepartment(name) {
  if (name === undefined || name === '') return undefined;
  await ensureDefaults();
  const dep = await Department.findOne({ key: name.trim().toLowerCase() });
  if (!dep) throw new ApiError(400, `Unknown department "${name}". Add it in Settings → Departments first.`);
  return dep.name;
}

// Stores a government ID photo on a user, ONCE. Never replaced afterwards.
function attachGovIdPhoto(user, { url, idType }, uploadedBy) {
  if (user.govIdPhoto?.publicId) throw new ApiError(409, 'A government ID photo is already saved and cannot be changed');
  const { publicId, format } = checkGovIdPhoto(url, user._id);
  user.govIdPhoto = { idType, publicId, format, uploadedAt: new Date(), uploadedBy };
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
// Sets a person's own shift timings (null = use the company's) and checks
// that start <= late <= half day once combined with the company's times.
async function applyTimings(user, timings) {
  if (!timings) return;
  const next = { ...(user.timings?.toObject?.() || user.timings || {}) };
  for (const k of ['shiftStart', 'lateAfter', 'halfDayAfter']) {
    if (timings[k] !== undefined) next[k] = timings[k] || undefined;
  }
  const r = rulesFor({ timings: next }, await Settings.get());
  if (!(toMinutes(r.shiftStart) <= toMinutes(r.lateAfter) && toMinutes(r.lateAfter) < toMinutes(r.halfDayAfter))) {
    throw new ApiError(400, `Times must be in order: shift start (${r.shiftStart}) ≤ late after (${r.lateAfter}) < half day after (${r.halfDayAfter})`);
  }
  user.timings = next;
}

async function create(req, res) {
  const { password, weeklyOffDay, timings, ...data } = req.valid;
  data.department = await checkDepartment(data.department);
  const user = new User(data);
  if (weeklyOffDay !== undefined) user.weeklyOff = { day: weeklyOffDay };
  await applyTimings(user, timings);
  await user.setPassword(password);
  await user.save(); // a duplicate phone is caught by the error middleware (409)
  res.status(201).json({ success: true, employee: user.toPublic() });
}

// GET /api/employees/:id
// Later this will also include attendance summary, tickets and leaves.
async function getOne(req, res) {
  const user = await findUserOr404(req.params.id);
  // lock: is the app night-locked for them right now (admin can unlock it).
  res.json({ success: true, employee: user.toPublic(), lock: lockState(await Settings.get(), user) });
}

// PATCH /api/employees/:id
async function update(req, res) {
  const user = await findUserOr404(req.params.id);
  const { weeklyOffDay, timings, ...data } = req.valid;

  if (data.role === 'employee' && user.role === 'admin') await ensureAnotherActiveAdmin(user);
  await applyTimings(user, timings);

  if (data.department !== undefined) data.department = await checkDepartment(data.department);
  Object.assign(user, data);
  if (weeklyOffDay !== undefined) {
    user.weeklyOff = { day: weeklyOffDay }; // admin sets it directly, clears any request
  }
  await user.save();
  res.json({ success: true, employee: user.toPublic() });
}

// POST /api/employees/:id/gov-id-photo   { url, idType }   (admin)
// For when the employee didn't add it during face registration. Once saved, it can never change.
async function setGovIdPhoto(req, res) {
  const user = await findUserOr404(req.params.id);
  attachGovIdPhoto(user, req.valid, req.user._id);
  await user.save();
  res.json({ success: true, message: 'Government ID photo saved', employee: user.toPublic() });
}

// POST /api/me/gov-id-photo   { url, idType }
// For someone who skipped it at face registration. Once saved, it can never change.
async function setMyGovIdPhoto(req, res) {
  const user = await User.findById(req.user._id);
  attachGovIdPhoto(user, req.valid, req.user._id);
  await user.save();
  await notifyAdmins({
    type: 'gov_id_added',
    title: 'Government ID photo added',
    body: `${user.name} added their ${govIdUtil.label(user.govIdPhoto.idType)} photo.`,
    data: { employeeId: String(user._id) },
  });
  res.json({ success: true, message: 'ID photo saved', user: user.toPublic() });
}

// POST /api/employees/:id/unlock   { minutes? }   (admin)
// Opens the app for this employee during night lock. No minutes = until morning.
async function unlockApp(req, res) {
  const user = await findUserOr404(req.params.id);
  const settings = await Settings.get();
  const morning = morningAfter(settings);
  const until = req.valid.minutes ? new Date(Date.now() + req.valid.minutes * 60000) : morning;
  user.lockOverrideUntil = until < morning ? until : morning;
  await user.save();
  const hhmm = new Intl.DateTimeFormat('en-IN', { timeZone: settings.timezone, hour: '2-digit', minute: '2-digit', hour12: true }).format(user.lockOverrideUntil);
  await notify(user._id, {
    type: 'app_unlocked',
    title: 'App unlocked',
    body: `${req.user.name} opened the app for you until ${hhmm}.`,
  });
  res.json({ success: true, message: `Unlocked until ${hhmm}`, lock: lockState(settings, user) });
}

// DELETE /api/employees/:id/unlock   (admin) – lock again now (cancels the unlock)
async function relockApp(req, res) {
  const user = await findUserOr404(req.params.id);
  user.lockOverrideUntil = undefined;
  await user.save();
  const settings = await Settings.get();
  res.json({ success: true, message: 'Locked again', lock: lockState(settings, user) });
}

// PUT /api/employees/:id/photo   { photoUrl }   (admin: employees can't change their own photo)
async function setPhoto(req, res) {
  const user = await findUserOr404(req.params.id);
  assertOurPhoto(req.valid.photoUrl);
  user.photoUrl = req.valid.photoUrl;
  await user.save();
  res.json({ success: true, employee: user.toPublic() });
}

// DELETE /api/employees/:id/photo   (admin: back to their face-registration photo)
async function clearPhoto(req, res) {
  const user = await findUserOr404(req.params.id);
  user.photoUrl = undefined;
  await user.save();
  res.json({ success: true, employee: user.toPublic() });
}

// GET /api/employees/:id/gov-id   (admin)
// Returns a link to view the ID photo that stops working after 15 minutes,
// plus the older ID number if this person has one.
async function govIdInfo(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new ApiError(400, 'Invalid id');
  const user = await User.findById(req.params.id).select('+govId.enc');
  if (!user) throw new ApiError(404, 'Employee not found');
  const p = user.govIdPhoto;
  res.json({
    success: true,
    photo: p?.publicId
      ? { idType: p.idType, label: govIdUtil.label(p.idType), uploadedAt: p.uploadedAt, viewUrl: protectedViewUrl(p.publicId, p.format), expiresInMinutes: 15 }
      : null,
    number: user.govId?.type ? { ...govIdUtil.masked(user.govId), number: user.govId.enc ? govIdUtil.reveal(user.govId) : null } : null,
  });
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

module.exports = { setPhoto, clearPhoto, unlockApp, relockApp, attachGovIdPhoto, directory, setGovIdPhoto, setMyGovIdPhoto, govIdInfo, list, create, getOne, update, block, unblock, resetPassword, resetDevice, decideWeeklyOff, pendingWeeklyOff };
