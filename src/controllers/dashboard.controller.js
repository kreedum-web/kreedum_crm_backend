// Screens that pull together data from several places.
const mongoose = require('mongoose');
const User = require('../models/User');
const Leave = require('../models/Leave');
const Settings = require('../models/Settings');
const { ApiError } = require('../utils/ApiError');
const { localParts } = require('../utils/time');
const { buildTodayBoard, monthFor } = require('./attendance.controller');
const { ticketSummary } = require('./ticket.controller');
const { lockState } = require('../services/nightLock');

// GET /api/dashboard   (admin Home tab)
async function adminDashboard(_req, res) {
  const [board, pendingLeaves, pendingFaces, pendingWeeklyOff, tickets] = await Promise.all([
    buildTodayBoard(),
    Leave.countDocuments({ status: 'pending' }),
    User.countDocuments({ 'face.status': 'pending' }),
    User.countDocuments({ 'weeklyOff.requestedDay': { $ne: null } }),
    ticketSummary({}),
  ]);
  res.json({
    success: true,
    today: { date: board.date, holidayName: board.holidayName, counts: board.counts, totalEmployees: board.employees.length },
    pending: {
      leaves: pendingLeaves,
      faces: pendingFaces,
      weeklyOff: pendingWeeklyOff,
      ticketApprovals: tickets.pending_approval,
      ticketReviews: tickets.done,
    },
    tickets,
  });
}

// GET /api/employees/:id/overview   (admin: top of the employee profile screen)
async function employeeOverview(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new ApiError(400, 'Invalid id');
  const user = await User.findById(req.params.id);
  if (!user) throw new ApiError(404, 'Employee not found');

  const settings = await Settings.get();
  const today = localParts(new Date(), settings.timezone).date;
  const [month, tickets, pendingLeaves, upcomingLeaves] = await Promise.all([
    monthFor(user, today.slice(0, 7), settings),
    ticketSummary({ assignedTo: user._id }, user._id),
    Leave.countDocuments({ user: user._id, status: 'pending' }),
    Leave.find({ user: user._id, status: 'approved', to: { $gte: today } }).sort({ from: 1 }),
  ]);

  res.json({
    success: true,
    employee: user.toPublic(),
    lock: lockState(settings, user), // night lock: admin can unlock the app for them
    today: month.days.find((d) => d.date === today) || null,
    attendanceThisMonth: month.summary,
    tickets,
    leaves: { pending: pendingLeaves, upcoming: upcomingLeaves.map((l) => l.toPublic(user)) },
  });
}

module.exports = { adminDashboard, employeeOverview };
