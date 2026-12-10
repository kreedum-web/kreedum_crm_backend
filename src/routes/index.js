// Every URL the API answers, in one place.
const { Router } = require('express');
const { rateLimit } = require('express-rate-limit');

const { requireAuth, requireRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const s = require('../validators/schemas');
const auth = require('../controllers/auth.controller');
const me = require('../controllers/me.controller');
const employees = require('../controllers/employee.controller');
const settings = require('../controllers/settings.controller');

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
router.post('/me/weekly-off', requireAuth, validate(s.weeklyOffRequest), me.requestWeeklyOff);
router.delete('/me/weekly-off/request', requireAuth, me.cancelWeeklyOffRequest);

// ---- Settings ----
router.get('/settings', requireAuth, settings.get);
router.patch('/settings', requireAuth, requireRole('admin'), validate(s.updateSettings), settings.update);

// ---- Employees (admin only) ----
const admin = [requireAuth, requireRole('admin')];
router.get('/employees', admin, validate(s.listEmployees, 'query'), employees.list);
router.post('/employees', admin, validate(s.createEmployee), employees.create);
router.get('/employees/requests/weekly-off', admin, employees.pendingWeeklyOff);
router.get('/employees/:id', admin, employees.getOne);
router.patch('/employees/:id', admin, validate(s.updateEmployee), employees.update);
router.post('/employees/:id/block', admin, validate(s.block), employees.block);
router.post('/employees/:id/unblock', admin, employees.unblock);
router.post('/employees/:id/reset-password', admin, validate(s.resetPassword), employees.resetPassword);
router.post('/employees/:id/reset-device', admin, employees.resetDevice);
router.post('/employees/:id/weekly-off/approve', admin, employees.decideWeeklyOff);
router.post('/employees/:id/weekly-off/reject', admin, employees.decideWeeklyOff);

module.exports = router;
