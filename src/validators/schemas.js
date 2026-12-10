// All request shapes in one place. zod checks types, lengths and formats.
const { z } = require('zod');
const { TIME_REGEX, toMinutes } = require('../utils/time');

// Accepts "9876543210", "+91 98765 43210", "098765-43210" and stores "9876543210".
const phone = z
  .string()
  .transform((v) => v.replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, ''))
  .refine((v) => /^[6-9]\d{9}$/.test(v), 'Enter a valid 10-digit mobile number');

const password = z.string().min(6, 'Password must be at least 6 characters').max(72);
const weekDay = z.number().int().min(0).max(6);
const time = z.string().regex(TIME_REGEX, 'Time must be HH:mm, e.g. 12:30');

const login = z.object({
  phone,
  password: z.string().min(1, 'Enter your password'),
  deviceId: z.string().min(3).max(200).optional(),
});

const changePassword = z.object({
  currentPassword: z.string().min(1),
  newPassword: password,
});

const createEmployee = z.object({
  name: z.string().trim().min(2, 'Name is too short').max(80),
  phone,
  password,
  email: z.email().optional(),
  role: z.enum(['admin', 'employee']).default('employee'),
  designation: z.string().trim().max(80).optional(),
  department: z.string().trim().max(80).optional(),
  joinedOn: z.coerce.date().optional(),
  weeklyOffDay: weekDay.optional(),
});

const updateEmployee = createEmployee
  .omit({ password: true })
  .partial()
  .refine((o) => Object.keys(o).length > 0, 'Nothing to update');

const listEmployees = z.object({
  search: z.string().trim().max(80).optional(),
  status: z.enum(['active', 'blocked']).optional(),
  role: z.enum(['admin', 'employee']).optional(),
});

const block = z.object({ reason: z.string().trim().max(200).optional() });
const resetPassword = z.object({ newPassword: password });
const weeklyOffRequest = z.object({ day: weekDay });
const fcmToken = z.object({ fcmToken: z.string().min(10).max(4096) });

const updateSettings = z
  .object({
    shiftStart: time,
    lateAfter: time,
    halfDayAfter: time,
    office: z
      .object({
        name: z.string().trim().max(120),
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
        radiusMeters: z.number().int().min(20).max(5000),
      })
      .partial(),
  })
  .partial();

// Make sure times are in the right order: shift start <= late <= half day.
function checkTimeOrder(s) {
  const a = toMinutes(s.shiftStart);
  const b = toMinutes(s.lateAfter);
  const c = toMinutes(s.halfDayAfter);
  return a <= b && b < c;
}

module.exports = {
  login,
  changePassword,
  createEmployee,
  updateEmployee,
  listEmployees,
  block,
  resetPassword,
  weeklyOffRequest,
  fcmToken,
  updateSettings,
  checkTimeOrder,
};
