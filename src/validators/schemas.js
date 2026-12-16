// All request shapes in one place. zod checks types, lengths and formats.
const { z } = require('zod');
const { TIME_REGEX, DATE_REGEX, MONTH_REGEX, toMinutes } = require('../utils/time');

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

const govIdType = z.enum(['aadhaar', 'pan', 'voter_id', 'driving_licence', 'passport', 'other']);
// A photo of the person's government ID card (uploaded protected).
const govIdPhoto = z.object({ url: z.url(), idType: govIdType });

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
  // This person's own timings. null (or leaving one out) = use the company's.
  timings: z.object({
    shiftStart: time.nullable().optional(),
    lateAfter: time.nullable().optional(),
    halfDayAfter: time.nullable().optional(),
  }).optional(),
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
const profilePhoto = z.object({ photoUrl: z.url().startsWith('https://', 'Photo must be an https link') });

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
    faceMatchThreshold: z.number().min(0.3).max(0.99),
    remindersEnabled: z.boolean(),
    selfieRetentionDays: z.number().int().min(7).max(365),
    checkInReminderAt: time,
    checkOutReminderAt: time,
    acceptAlarmEnabled: z.boolean(),
    acceptAlarmEveryMinutes: z.number().int().min(1).max(60),
    acceptAlarmFrom: time,
    acceptAlarmUntil: time,
    acceptEscalateAfterMinutes: z.number().int().min(5).max(1440),
    nightLockEnabled: z.boolean(),
    nightLockAt: time,
    nightUnlockAt: time,
    trashRetentionDays: z.number().int().min(1).max(365),
  })
  .partial();

// ---- Face + attendance ----
const embedding = z.array(z.number().finite()).min(64, 'Face data is too short').max(1024);
const photoUrl = z.url().startsWith('https://', 'Photo must be an https link');
const date = z.string().regex(DATE_REGEX, 'Date must be YYYY-MM-DD');

const faceRegister = z.object({
  // 1 to 5 embeddings from different selfies; we average them.
  embeddings: z.array(embedding).min(1).max(5)
    .refine((list) => list.every((e) => e.length === list[0].length), 'All face samples must be the same size'),
  photoUrl,
  govIdPhoto: govIdPhoto.optional(), // sent with the selfies; admin decides if it's missing
});

const punch = z.object({
  embedding,
  photoUrl,
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracy: z.number().min(0).max(10000).optional(),
  isMocked: z.boolean().default(false), // Android tells the app if a fake-GPS app is active
});

const monthQuery = z.object({ month: z.string().regex(MONTH_REGEX, 'Month must be YYYY-MM').optional() });
const dateParam = z.object({ date });
const todayQuery = z.object({ date: date.optional() });
const reason = z.object({ reason: z.string().trim().max(200).optional() });

const holiday = z.object({ date, name: z.string().trim().min(2).max(80) });
const holidayList = z.object({ year: z.string().regex(/^\d{4}$/).optional() });

// Admin fixes a day: e.g. employee forgot to check out, or mark leave/absent by hand.
const adminAttendanceEdit = z.object({
  status: z.enum(['present', 'late', 'half_day', 'absent', 'leave', 'weekly_off', 'holiday']).optional(),
  checkIn: time.optional(),
  checkOut: time.optional(),
  note: z.string().trim().min(3, 'Add a short note explaining the change').max(200),
}).refine((o) => o.status || o.checkIn || o.checkOut, 'Nothing to change');

// Make sure times are in the right order: shift start <= late <= half day.
function checkTimeOrder(s) {
  const a = toMinutes(s.shiftStart);
  const b = toMinutes(s.lateAfter);
  const c = toMinutes(s.halfDayAfter);
  return a <= b && b < c;
}

// ---- Leave ----
const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const leaveApply = z.object({
  from: date,
  to: date.optional(),
  type: z.enum(['full', 'half']).default('full'),
  reason: z.string().trim().min(3, 'Please give a reason').max(300),
});
const leaveStatus = z.enum(['pending', 'approved', 'rejected', 'cancelled']);
const leaveMine = z.object({ status: leaveStatus.optional() });
const leaveList = z.object({ status: leaveStatus.optional(), user: objectId.optional() });
const leaveDecide = z.object({ note: z.string().trim().max(300).optional() });

// ---- Tickets ----
const attachments = z.array(z.object({
  url: photoUrl,
  name: z.string().trim().max(120).optional(),
  type: z.enum(['image', 'pdf', 'audio']).default('image'),
  duration: z.number().min(0).max(130).optional(), // voice notes: up to 2 minutes
})).max(10).default([]);
const voiceHeard = z.object({ url: photoUrl });
const employeePhoto = z.object({ photoUrl });
const customer = z.object({ name: z.string().trim().max(80).optional(), phone: z.string().trim().max(20).optional() });
// Ticket type key (admin-managed list, checked against the database in the controller).
const ticketType = z.string().trim().regex(/^[a-z0-9_]{1,40}$/, 'Unknown ticket type');
const priority = z.enum(['low', 'medium', 'high', 'urgent']);

const ticketCreate = z.object({
  title: z.string().trim().min(3, 'Title is too short').max(150),
  description: z.string().trim().max(3000).optional(),
  type: ticketType.default('task'),
  priority: priority.default('medium'),
  assignedTo: objectId.optional(), // older app: one person
  assignees: z.array(objectId).min(1).max(20).optional(), // one or more people (empty = yourself)
  dueAt: z.coerce.date().optional(),
  customer: customer.optional(),
  attachments,
  checklist: z.array(z.string().trim().min(1).max(200)).max(30).optional(), // to-do items
});

const ticketUpdate = z.object({
  title: z.string().trim().min(3).max(150),
  description: z.string().trim().max(3000),
  type: ticketType,
  priority,
  assignedTo: objectId,
  assignees: z.array(objectId).min(1, 'Choose at least one person').max(20),
  dueAt: z.coerce.date().nullable(),
  customer,
}).partial().refine((o) => Object.keys(o).length > 0, 'Nothing to update');

const ticketList = z.object({
  status: z.string().regex(/^(active|[a-z_]+(,[a-z_]+)*)$/, 'Invalid status filter').optional(),
  assignedTo: objectId.optional(),
  type: ticketType.optional(),
  priority: priority.optional(),
  overdue: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  dueToday: z.enum(['true', 'false']).transform((v) => v === 'true').optional(), // due later today
  search: z.string().trim().max(80).optional(),
  sort: z.enum(['priority', 'recent', 'due']).default('priority'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
const ticketSummaryQuery = z.object({ assignedTo: objectId.optional() });
const trashList = z.object({ limit: z.coerce.number().int().min(1).max(200).default(100) });

const ticketStatus = z.object({
  status: z.enum(['open', 'in_progress', 'waiting', 'done', 'verified', 'cancelled']),
  note: z.string().trim().max(1000).optional(),
  outcome: z.enum(['won', 'lost']).optional(),
  attachments,
});
// Text, or just a photo / PDF / voice note.
const ticketComment = z.object({ text: z.string().trim().max(2000).default(''), attachments, mentions: z.array(objectId).max(20).optional() })
  .refine((o) => o.text.length > 0 || o.attachments.length > 0, { message: 'Write something', path: ['text'] });
const checklistAdd = z.object({ text: z.string().trim().min(1, 'Write the item').max(200) });
const checklistUpdate = z.object({ done: z.boolean().optional(), text: z.string().trim().min(1).max(200).optional() })
  .refine((o) => o.done !== undefined || o.text !== undefined, 'Nothing to update');
const followUp = z.object({
  at: z.coerce.date().refine((d) => d > new Date(Date.now() - 60000), 'Follow-up time must be in the future'),
  note: z.string().trim().max(300).optional(),
});

// ---- Departments & library ----
const department = z.object({ name: z.string().trim().min(2, 'Name is too short').max(60) });
const resourceCreate = z.object({
  kind: z.enum(['link', 'image', 'pdf']),
  title: z.string().trim().min(2, 'Give it a title').max(100),
  url: z.url('Enter a full link starting with https://'),
  note: z.string().trim().max(300).optional(),
  // An existing category key, or a NEW category name (it gets created).
  category: z.string().trim().min(2, 'Category name is too short').max(40).optional(),
});
const resourceUpdate = z.object({
  title: z.string().trim().min(2).max(100),
  url: z.url(),
  note: z.string().trim().max(300),
  category: z.string().trim().min(2).max(40),
}).partial().refine((o) => Object.keys(o).length > 0, 'Nothing to update');
const resourceList = z.object({
  kind: z.enum(['link', 'image', 'pdf']).optional(),
  category: z.string().trim().max(40).optional(),
});

// ---- Ticket types / library categories ----
const categoryGroup = z.enum(['ticket_type', 'library']);
const categoryList = z.object({ group: categoryGroup });
const categoryCreate = z.object({ group: categoryGroup, name: z.string().trim().min(2, 'Name is too short').max(40) });
const categoryRename = z.object({ name: z.string().trim().min(2, 'Name is too short').max(40) });

// ---- Night lock / rings ----
const unlockRequest = z.object({ reason: z.string().trim().max(200).optional() });
const unlockApp = z.object({ minutes: z.number().int().min(5).max(720).optional() }); // none = until morning
const ringCreate = z.object({
  all: z.boolean().optional(), // ring every active employee
  userIds: z.array(objectId).max(200).optional(),
  ticketId: objectId.optional(), // reminder for a ticket: rings its assignee
  message: z.string().trim().max(200).optional(),
}).refine((o) => o.all || o.ticketId || (o.userIds && o.userIds.length), 'Choose who to ring');
const ringList = z.object({ limit: z.coerce.number().int().min(1).max(50).default(20) });

// ---- Ticket approval ----
const ticketApprove = z.object({
  assignedTo: objectId.optional(),
  assignees: z.array(objectId).min(1).max(20).optional(),
  note: z.string().trim().max(500).optional(),
});
const ticketReject = z.object({ note: z.string().trim().min(3, 'Tell them why').max(500) });

const notificationList = z.object({
  unread: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

module.exports = {
  voiceHeard,
  employeePhoto,
  trashList,
  categoryList,
  categoryCreate,
  categoryRename,
  unlockRequest,
  unlockApp,
  ringCreate,
  ringList,
  govIdPhoto,
  department,
  resourceCreate,
  resourceUpdate,
  resourceList,
  ticketApprove,
  ticketReject,
  notificationList,
  leaveApply,
  leaveMine,
  leaveList,
  leaveDecide,
  ticketCreate,
  ticketUpdate,
  ticketList,
  ticketSummaryQuery,
  ticketStatus,
  ticketComment,
  checklistAdd,
  checklistUpdate,
  followUp,
  login,
  changePassword,
  createEmployee,
  updateEmployee,
  listEmployees,
  block,
  resetPassword,
  weeklyOffRequest,
  fcmToken,
  profilePhoto,
  updateSettings,
  checkTimeOrder,
  faceRegister,
  punch,
  monthQuery,
  dateParam,
  todayQuery,
  reason,
  holiday,
  holidayList,
  adminAttendanceEdit,
};
