// Every URL the API answers, in one place.
const { Router } = require('express');
const { rateLimit } = require('express-rate-limit');

const { requireAuth, requireRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const s = require('../validators/schemas');
const auth = require('../controllers/auth.controller');
const cats = require('../controllers/category.controller');
const rings = require('../controllers/ring.controller');
const me = require('../controllers/me.controller');
const employees = require('../controllers/employee.controller');
const settings = require('../controllers/settings.controller');
const face = require('../controllers/face.controller');
const attendance = require('../controllers/attendance.controller');
const holidays = require('../controllers/holiday.controller');
const leaves = require('../controllers/leave.controller');
const tickets = require('../controllers/ticket.controller');
const dashboard = require('../controllers/dashboard.controller');
const notifications = require('../controllers/notification.controller');
const library = require('../controllers/library.controller');

const router = Router();

// Max 10 login attempts per 15 minutes per IP, to slow down password guessing.
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false,
  message: { success: false, message: 'Too many login attempts. Try again in 15 minutes.' } });

router.get('/health', (_req, res) => res.json({ success: true, status: 'ok', time: new Date().toISOString() }));

// ---- Auth ----
router.post('/auth/login', loginLimiter, validate(s.login), auth.login);
router.post('/auth/change-password', requireAuth, validate(s.changePassword), auth.changePassword);

// ---- My account (any logged-in user) ----
router.get('/me', requireAuth, me.getMe);
router.put('/me/fcm-token', requireAuth, validate(s.fcmToken), me.saveFcmToken);
router.delete('/me/fcm-token', requireAuth, me.clearFcmToken);
// Profile photos: only admins can change them (their own, or an employee's).
router.put('/me/photo', [requireAuth, requireRole('admin')], validate(s.profilePhoto), me.setPhoto);
router.delete('/me/photo', [requireAuth, requireRole('admin')], me.clearPhoto);
router.put('/employees/:id/photo', [requireAuth, requireRole('admin')], validate(s.employeePhoto), employees.setPhoto);
router.delete('/employees/:id/photo', [requireAuth, requireRole('admin')], employees.clearPhoto);
router.post('/me/weekly-off', requireAuth, validate(s.weeklyOffRequest), me.requestWeeklyOff);
router.delete('/me/weekly-off/request', requireAuth, me.cancelWeeklyOffRequest);
router.post('/me/face', requireAuth, validate(s.faceRegister), face.registerMyFace);
router.post('/me/gov-id-photo', requireAuth, validate(s.govIdPhoto), employees.setMyGovIdPhoto);
router.post('/me/unlock-request', requireAuth, validate(s.unlockRequest), me.requestUnlock);

// ---- Photo upload (signature for direct upload to Cloudinary) ----
router.get('/uploads/signature', requireAuth, face.uploadSignature);

// ---- Attendance (employee) ----
router.get('/attendance/me/today', requireAuth, attendance.myToday);
router.get('/attendance/me', requireAuth, validate(s.monthQuery, 'query'), attendance.myMonth);
router.get('/attendance/me/:date', requireAuth, validate(s.dateParam, 'params'), attendance.myDay);
router.post('/attendance/check-in', requireAuth, validate(s.punch), attendance.checkIn);
router.post('/attendance/check-out', requireAuth, validate(s.punch), attendance.checkOut);

// ---- Holidays ----
router.get('/holidays', requireAuth, validate(s.holidayList, 'query'), holidays.list);
router.post('/holidays', requireAuth, requireRole('admin'), validate(s.holiday), holidays.create);
router.delete('/holidays/:id', requireAuth, requireRole('admin'), holidays.remove);

// ---- Settings ----
router.get('/settings', requireAuth, settings.get);
router.patch('/settings', requireAuth, requireRole('admin'), validate(s.updateSettings), settings.update);

// ---- Leave ----
const admin = [requireAuth, requireRole('admin')];
router.post('/leaves', requireAuth, validate(s.leaveApply), leaves.apply);
router.get('/leaves/me', requireAuth, validate(s.leaveMine, 'query'), leaves.mine);
router.delete('/leaves/:id', requireAuth, leaves.cancel);
router.get('/leaves', admin, validate(s.leaveList, 'query'), leaves.list);
router.post('/leaves/:id/approve', admin, validate(s.leaveDecide), leaves.decide);
router.post('/leaves/:id/reject', admin, validate(s.leaveDecide), leaves.decide);

// ---- Tickets ----
router.get('/tickets', requireAuth, validate(s.ticketList, 'query'), tickets.list);
router.post('/tickets', requireAuth, validate(s.ticketCreate), tickets.create);
router.get('/tickets/summary', requireAuth, validate(s.ticketSummaryQuery, 'query'), tickets.summary);
router.get('/tickets/follow-ups', requireAuth, tickets.followUpsDue);
// Trash (admin): delete = move to trash; restore; delete for good; empty
router.get('/tickets/trash', admin, validate(s.trashList, 'query'), tickets.listTrash);
router.delete('/tickets/trash', admin, tickets.emptyTrash);
router.delete('/tickets/:id', admin, tickets.trash);
router.post('/tickets/:id/restore', admin, tickets.restore);
router.delete('/tickets/:id/permanent', admin, tickets.deleteForGood);
router.get('/tickets/:id', requireAuth, tickets.getOne);
router.patch('/tickets/:id', admin, validate(s.ticketUpdate), tickets.update);
router.post('/tickets/:id/status', requireAuth, validate(s.ticketStatus), tickets.changeStatus);
router.post('/tickets/:id/approve', admin, validate(s.ticketApprove), tickets.approve);
router.post('/tickets/:id/accept', requireAuth, tickets.accept);
router.post('/tickets/:id/reject', admin, validate(s.ticketReject), tickets.reject);
router.post('/tickets/:id/comments', requireAuth, validate(s.ticketComment), tickets.addComment);
router.post('/tickets/:id/checklist', requireAuth, validate(s.checklistAdd), tickets.addChecklistItem);
router.patch('/tickets/:id/checklist/:itemId', requireAuth, validate(s.checklistUpdate), tickets.updateChecklistItem);
router.delete('/tickets/:id/checklist/:itemId', requireAuth, tickets.removeChecklistItem);
router.post('/tickets/:id/voice-heard', requireAuth, validate(s.voiceHeard), tickets.voiceHeard);
router.put('/tickets/:id/follow-up', requireAuth, validate(s.followUp), tickets.setFollowUp);
router.delete('/tickets/:id/follow-up', requireAuth, tickets.clearFollowUp);

// ---- Notifications (bell icon) ----
router.get('/notifications', requireAuth, validate(s.notificationList, 'query'), notifications.list);
router.get('/notifications/unread-count', requireAuth, notifications.unreadCount);
router.post('/notifications/read-all', requireAuth, notifications.markAllRead);
router.post('/notifications/test', requireAuth, notifications.sendTest);
router.post('/notifications/:id/read', requireAuth, notifications.markRead);

router.get('/people', requireAuth, employees.directory);

// ---- Departments ----
// Ticket types & library categories
router.get('/categories', requireAuth, validate(s.categoryList, 'query'), cats.listCategories);
router.post('/categories', admin, validate(s.categoryCreate), cats.createCategory);
router.patch('/categories/:id', admin, validate(s.categoryRename), cats.renameCategory);
router.delete('/categories/:id', admin, cats.deleteCategory);

// Ring (alarm on phones)
router.post('/rings', admin, validate(s.ringCreate), rings.createRing);
router.get('/rings', admin, validate(s.ringList, 'query'), rings.listRings);
router.get('/rings/:id', admin, rings.getRing);
router.post('/rings/:id/seen', requireAuth, rings.markSeen);

// Night lock: admin opens the app for one employee (no minutes = until morning)
router.post('/employees/:id/unlock', admin, validate(s.unlockApp), employees.unlockApp);
router.delete('/employees/:id/unlock', admin, employees.relockApp);

router.get('/departments', requireAuth, library.listDepartments);
router.post('/departments', admin, validate(s.department), library.createDepartment);
router.patch('/departments/:id', admin, validate(s.department), library.renameDepartment);
router.delete('/departments/:id', admin, library.deleteDepartment);

// ---- Library: quick links, images, PDFs ----
router.get('/resources', requireAuth, validate(s.resourceList, 'query'), library.listResources);
router.post('/resources', admin, validate(s.resourceCreate), library.createResource);
router.patch('/resources/:id', admin, validate(s.resourceUpdate), library.updateResource);
router.delete('/resources/:id', admin, library.deleteResource);

// ---- Admin dashboard ----
router.get('/dashboard', admin, dashboard.adminDashboard);

// ---- Employees (admin only) ----
router.get('/employees', admin, validate(s.listEmployees, 'query'), employees.list);
router.post('/employees', admin, validate(s.createEmployee), employees.create);
router.get('/employees/requests/weekly-off', admin, employees.pendingWeeklyOff);
router.get('/employees/requests/faces', admin, face.pendingFaces);
router.get('/attendance/today', admin, validate(s.todayQuery, 'query'), attendance.todayBoard);
router.get('/employees/:id', admin, employees.getOne);
router.get('/employees/:id/overview', admin, dashboard.employeeOverview);
router.post('/employees/:id/gov-id-photo', admin, validate(s.govIdPhoto), employees.setGovIdPhoto);
router.get('/employees/:id/gov-id', admin, employees.govIdInfo);
router.patch('/employees/:id', admin, validate(s.updateEmployee), employees.update);
router.post('/employees/:id/block', admin, validate(s.block), employees.block);
router.post('/employees/:id/unblock', admin, employees.unblock);
router.post('/employees/:id/reset-password', admin, validate(s.resetPassword), employees.resetPassword);
router.post('/employees/:id/reset-device', admin, employees.resetDevice);
router.post('/employees/:id/weekly-off/approve', admin, employees.decideWeeklyOff);
router.post('/employees/:id/weekly-off/reject', admin, employees.decideWeeklyOff);
router.post('/employees/:id/face/approve', admin, face.approveFace);
router.post('/employees/:id/face/reject', admin, validate(s.reason), face.rejectFace);
router.post('/employees/:id/face/reset', admin, face.resetFace);
router.get('/employees/:id/attendance', admin, validate(s.monthQuery, 'query'), attendance.employeeMonth);
router.get('/employees/:id/attendance/:date', admin, attendance.employeeDay);
router.put('/employees/:id/attendance/:date', admin, validate(s.adminAttendanceEdit), attendance.adminEditDay);

module.exports = router;
