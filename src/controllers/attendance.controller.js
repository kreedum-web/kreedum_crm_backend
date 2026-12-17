// Check-in, check-out, calendars and the admin's "today" board.
const mongoose = require('mongoose');
const User = require('../models/User');
const Attendance = require('../models/Attendance');
const Holiday = require('../models/Holiday');
const Leave = require('../models/Leave');
const Settings = require('../models/Settings');
const { ApiError } = require('../utils/ApiError');
const { localParts, toMinutes, weekdayOf } = require('../utils/time');
const { distanceMeters } = require('../utils/geo');
const { cosineSimilarity } = require('../utils/face');
const { assertOurPhoto } = require('../utils/cloudinary');
const svc = require('../services/attendance.service');
const { notifyAdmins } = require('../services/notify');

// ---------------------------------------------------------------------------
// Shared checks for check-in AND check-out: real face, real location, near shop.
// Returns the details to save for this punch.
async function verifyPunch(userId, body, settings) {
  const { embedding, photoUrl, lat, lng, accuracy, isMocked } = body;

  // 1. Fake GPS apps are not allowed.
  if (isMocked) throw new ApiError(403, 'Fake location detected. Turn off any location-changing app and try again.');

  // 2. Must be near the shop (only enforced once the admin has saved the shop location).
  let distance;
  const { office } = settings;
  if (office?.lat != null && office?.lng != null) {
    distance = distanceMeters(lat, lng, office.lat, office.lng);
    if (distance > office.radiusMeters) {
      throw new ApiError(403, `You are ${distance} m away from ${office.name}. Check-in is allowed within ${office.radiusMeters} m.`);
    }
  }

  // 3. Face must match the approved registered face.
  // The comparison happens HERE on the server, so a modified app can't just claim "matched".
  const user = await User.findById(userId).select('+face.embedding');
  if (user.face?.status !== 'approved') {
    const msg = user.face?.status === 'pending'
      ? 'Your face registration is waiting for admin approval.'
      : 'Please register your face first.';
    throw new ApiError(403, msg);
  }
  const stored = user.face.embedding || [];
  if (stored.length !== embedding.length) {
    throw new ApiError(400, 'Face data format changed. Ask admin to reset your face and register again.');
  }
  const score = Number(cosineSimilarity(embedding, stored).toFixed(3));
  if (score < settings.faceMatchThreshold) {
    throw new ApiError(403, 'Face did not match. Make sure your face is clearly visible in good light and try again.', [{ field: 'faceScore', message: String(score) }]);
  }

  assertOurPhoto(photoUrl);

  return { user, punch: { lat, lng, accuracy, distanceMeters: distance, photoUrl, faceScore: score } };
}

// POST /api/attendance/check-in   { embedding, photoUrl, lat, lng, accuracy?, isMocked }
async function checkIn(req, res) {
  const settings = await Settings.get();
  const { user, punch } = await verifyPunch(req.user._id, req.valid, settings);

  const now = new Date(); // SERVER time. The phone's clock is never used.
  const { date, minutes } = localParts(now, settings.timezone);

  let record = await Attendance.findOne({ user: user._id, date });
  if (record?.checkIn) throw new ApiError(409, 'You have already checked in today');

  const holiday = await Holiday.findOne({ date });
  const onOffDay = Boolean(holiday) || user.weeklyOff?.day === weekdayOf(date);
  const status = svc.statusForCheckIn(minutes, svc.rulesFor(user, settings));

  // A record can already exist without a check-in if the admin marked the day
  // in advance (e.g. leave). Coming to work anyway replaces that.
  if (!record) record = new Attendance({ user: user._id, date });
  record.checkIn = { ...punch, time: now, minutes };
  record.status = status;
  record.onOffDay = onOffDay;

  try {
    await record.save();
  } catch (err) {
    // Two taps at the same moment: the unique index stops a double record.
    if (err.code === 11000) throw new ApiError(409, 'You have already checked in today');
    throw err;
  }

  const labels = { present: 'on time', late: 'late', half_day: 'half day' };
  // Tell admins, with the "employee checked in" sound. Push only (the Today board
  // already lists check-ins), so the notification list doesn't fill up every morning.
  notifyAdmins({
    type: 'check_in',
    title: `${user.name} checked in`,
    body: `${svc.punchView(record.checkIn).localTime} · ${labels[status]}`,
    data: { screen: 'employee', employeeId: user._id },
    channel: 'checkin_admin_v1',
    tag: `checkin-${user._id}`,
    inbox: false,
  }, { except: user._id });
  res.status(201).json({
    success: true,
    message: `Checked in at ${svc.punchView(record.checkIn).localTime} (${labels[status]})`,
    attendance: svc.dayView({ date, record, holiday, user, today: date, startDate: date }),
  });
}

// POST /api/attendance/check-out   (same body as check-in)
async function checkOut(req, res) {
  const settings = await Settings.get();
  const { user, punch } = await verifyPunch(req.user._id, req.valid, settings);

  const now = new Date();
  const { date, minutes } = localParts(now, settings.timezone);

  const record = await Attendance.findOne({ user: user._id, date });
  if (!record?.checkIn) throw new ApiError(400, 'You have not checked in today');
  if (record.checkOut) throw new ApiError(409, 'You have already checked out today');

  record.checkOut = { ...punch, time: now, minutes };
  record.workedMinutes = Math.max(0, Math.round((now - record.checkIn.time) / 60000));
  await record.save();

  const h = Math.floor(record.workedMinutes / 60);
  const m = record.workedMinutes % 60;
  res.json({
    success: true,
    message: `Checked out at ${svc.punchView(record.checkOut).localTime}. Worked ${h}h ${m}m today.`,
    attendance: svc.dayView({ date, record, user, today: date, startDate: date }),
  });
}

// ---------------------------------------------------------------------------
// Calendars

async function monthFor(user, month, settings) {
  const m = month || localParts(new Date(), settings.timezone).date.slice(0, 7);
  const [records, holidays, leaves] = await Promise.all([
    Attendance.find({ user: user._id, date: { $gte: `${m}-01`, $lte: `${m}-31` } }),
    Holiday.find({ date: { $gte: `${m}-01`, $lte: `${m}-31` } }),
    Leave.find({ user: user._id, status: 'approved', from: { $lte: `${m}-31` }, to: { $gte: `${m}-01` } }),
  ]);
  return svc.buildMonth({ month: m, user, records, holidays, leaves, settings });
}

async function dayFor(user, date, settings) {
  const [record, holiday, leave] = await Promise.all([
    Attendance.findOne({ user: user._id, date }),
    Holiday.findOne({ date }),
    Leave.findOne({ user: user._id, status: 'approved', from: { $lte: date }, to: { $gte: date } }),
  ]);
  const today = localParts(new Date(), settings.timezone).date;
  return svc.dayView({ date, record, holiday, leave, user, today, startDate: svc.startDateOf(user, settings.timezone) });
}

// GET /api/attendance/me/today  – what the Home screen needs
async function myToday(req, res) {
  const settings = await Settings.get();
  const { date, minutes } = localParts(new Date(), settings.timezone);
  const day = await dayFor(req.user, date, settings);
  res.json({
    success: true,
    serverTime: new Date(),
    localTime: `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`,
    // What will happen if they check in right now:
    statusIfCheckInNow: svc.statusForCheckIn(minutes, svc.rulesFor(req.user, settings)),
    canCheckIn: req.user.face?.status === 'approved' && !day.checkIn,
    canCheckOut: Boolean(day.checkIn && !day.checkOut),
    faceStatus: req.user.face?.status || 'none',
    rules: svc.rulesFor(req.user, settings), // their own timings, or the company's
    today: day,
  });
}

// GET /api/attendance/me?month=2026-12
async function myMonth(req, res) {
  const settings = await Settings.get();
  res.json({ success: true, ...(await monthFor(req.user, req.valid.month, settings)) });
}

// GET /api/attendance/me/:date
async function myDay(req, res) {
  const settings = await Settings.get();
  res.json({ success: true, day: await dayFor(req.user, req.valid.date, settings) });
}

// ---------------------------------------------------------------------------
// Admin

async function employeeOr404(id) {
  if (!mongoose.isValidObjectId(id)) throw new ApiError(400, 'Invalid id');
  const user = await User.findById(id);
  if (!user) throw new ApiError(404, 'Employee not found');
  return user;
}

// GET /api/employees/:id/attendance?month=2026-12
async function employeeMonth(req, res) {
  const settings = await Settings.get();
  const user = await employeeOr404(req.params.id);
  res.json({ success: true, employee: user.toPublic(), ...(await monthFor(user, req.valid.month, settings)) });
}

// GET /api/employees/:id/attendance/:date
async function employeeDay(req, res) {
  const settings = await Settings.get();
  const user = await employeeOr404(req.params.id);
  const { date } = req.params;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ApiError(400, 'Date must be YYYY-MM-DD');
  res.json({ success: true, employee: user.toPublic(), day: await dayFor(user, date, settings) });
}

// Builds the live board for one date (used by the board and the admin dashboard).
async function buildTodayBoard(dateParam) {
  const settings = await Settings.get();
  const today = localParts(new Date(), settings.timezone).date;
  const date = dateParam || today;

  const [users, records, holiday, leaves] = await Promise.all([
    User.find({ role: 'employee', status: 'active' }).sort({ name: 1 }),
    Attendance.find({ date }),
    Holiday.findOne({ date }),
    Leave.find({ status: 'approved', from: { $lte: date }, to: { $gte: date } }),
  ]);
  const byUser = new Map(records.map((r) => [String(r.user), r]));
  const leaveByUser = new Map(leaves.map((l) => [String(l.user), l]));

  const rows = users.map((u) => {
    const day = svc.dayView({ date, record: byUser.get(String(u._id)), holiday, leave: leaveByUser.get(String(u._id)), user: u, today,
      startDate: svc.startDateOf(u, settings.timezone) });
    return { employee: { id: u._id, name: u.name, department: u.department, photoUrl: u.photoUrl || u.face?.photoUrl },
      status: day.status, checkIn: day.checkIn?.localTime || null, checkOut: day.checkOut?.localTime || null,
      missingCheckOut: day.missingCheckOut };
  });

  const counts = {};
  for (const r of rows) counts[r.status || 'none'] = (counts[r.status || 'none'] || 0) + 1;
  return { date, holidayName: holiday?.name, counts, employees: rows };
}

// GET /api/attendance/today?date=2026-12-10   (admin's live board)
async function todayBoard(req, res) {
  res.json({ success: true, ...(await buildTodayBoard(req.valid.date)) });
}

// PUT /api/employees/:id/attendance/:date   { status?, checkIn?: "HH:mm", checkOut?: "HH:mm", note }
// For fixing mistakes: forgot to check out, mark leave/absent by hand, etc.
async function adminEditDay(req, res) {
  const settings = await Settings.get();
  const user = await employeeOr404(req.params.id);
  const { date } = req.params;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ApiError(400, 'Date must be YYYY-MM-DD');

  const { status, checkIn, checkOut, note } = req.valid;
  const today = localParts(new Date(), settings.timezone).date;
  if ((checkIn || checkOut) && date > today) throw new ApiError(400, 'Cannot set check-in/out times for a future date');

  let record = await Attendance.findOne({ user: user._id, date });
  const previousStatus = record?.status;
  if (!record) record = new Attendance({ user: user._id, date });

  if (checkIn) {
    const min = toMinutes(checkIn);
    record.checkIn = { ...(record.checkIn?.toObject?.() || {}), time: svc.zonedToDate(date, min, settings.timezone), minutes: min };
  }
  if (checkOut) {
    if (!record.checkIn) throw new ApiError(400, 'Set a check-in time first');
    const min = toMinutes(checkOut);
    record.checkOut = { ...(record.checkOut?.toObject?.() || {}), time: svc.zonedToDate(date, min, settings.timezone), minutes: min };
  }
  if (record.checkIn && record.checkOut) {
    if (record.checkOut.minutes <= record.checkIn.minutes) throw new ApiError(400, 'Check-out must be after check-in');
    record.workedMinutes = record.checkOut.minutes - record.checkIn.minutes;
  }

  // Explicit status wins; otherwise a new check-in time recalculates it.
  if (status) record.status = status;
  else if (checkIn) record.status = svc.statusForCheckIn(record.checkIn.minutes, svc.rulesFor(user, settings));
  else if (!record.status) throw new ApiError(400, 'Choose a status for this day');

  record.adminEdit = { by: req.user._id, at: new Date(), note, previousStatus };
  await record.save();

  const holiday = await Holiday.findOne({ date });
  res.json({ success: true, message: 'Attendance updated',
    day: svc.dayView({ date, record, holiday, user, today, startDate: svc.startDateOf(user, settings.timezone) }) });
}

module.exports = { buildTodayBoard, monthFor, checkIn, checkOut, myToday, myMonth, myDay, employeeMonth, employeeDay, todayBoard, adminEditDay };
