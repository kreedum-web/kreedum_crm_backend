# Kreedum CRM – Backend API

The server for Kreedum's in-house app: employee accounts, attendance, tickets, leave.
**Part 1:** login, admin/employee roles, managing employees, blocking, weekly off, settings.
**Part 2:** face registration + approval, check-in/check-out, attendance calendar, today board, holidays, admin fixes.
**Part 3:** leave requests + approval, tickets (status, comments, timeline, follow-ups, overdue), admin dashboard, employee overview.
**Part 4:** push notifications (Firebase) + in-app notification list + daily reminders.

Tech: Node.js + Express 5 + MongoDB (Mongoose) + JWT login.

---

## 1. Run it on your computer

```bash
npm install                 # downloads the libraries listed in package.json
cp .env.example .env        # on Windows PowerShell: copy .env.example .env
```

Open `.env` and fill in:
- `MONGO_URI`: your company Atlas connection string, with the database name **KreedumCRM**
- `JWT_SECRET`: generate one with
  `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`

Create the first admin (you), once:

```bash
npm run seed:admin -- --name "Your Name" --phone 9876543210 --password "YourStrongPass"
```

Start the server:

```bash
npm run dev      # restarts automatically when you edit code (nodemon)
```

Check it's alive: open http://localhost:5001/api/health

---

## 2. Folder structure

```
src/
  server.js            starts everything (connect DB, then listen)
  app.js               Express setup: security headers, JSON, routes, errors
  config/env.js        reads .env and stops if something important is missing
  config/db.js         MongoDB connection
  models/User.js       employee + admin accounts
  models/Settings.js   shift times, late/half-day rules, office location, face threshold
  models/Attendance.js one record per employee per day they checked in
  models/Holiday.js    company holidays
  models/Leave.js      leave requests
  models/Ticket.js     tickets (work items) + their statuses
  models/TicketActivity.js  the timeline of each ticket (comments + changes)
  models/Counter.js    gives tickets short numbers: T-1, T-2 …
  models/Notification.js  the in-app notification list (bell icon)
  models/JobRun.js     makes sure each scheduled reminder is sent only once
  services/push.js     sends phone pushes through Firebase Cloud Messaging
  services/notify.js   notify(user, …): saves to the bell list + pushes to the phone
  services/scheduler.js   runs every minute: check-in/out reminders, follow-ups, overdue
  services/attendance.service.js   the attendance RULES (status, calendar building)
  utils/face.js        compares face embeddings (cosine similarity)
  utils/geo.js         distance between two GPS points
  utils/cloudinary.js  signs photo uploads, checks photo links
  routes/index.js      every URL in one list, easiest place to see the whole API
  controllers/         the code that runs for each URL
  middleware/auth.js   checks the login token and the role (admin/employee)
  middleware/validate.js  checks incoming data before the controller runs
  middleware/error.js  turns every error into the same JSON shape
  validators/schemas.js   rules for each request body (phone format, password length…)
scripts/seedAdmin.js   creates the first admin
```

How a request flows:
`URL → requireAuth (logged in?) → requireRole (admin?) → validate (data OK?) → controller → JSON response`

---

## 3. API

Every response looks like `{ "success": true, ... }` or `{ "success": false, "message": "..." }`.
Protected routes need the header `Authorization: Bearer <token>` (the token comes from login).

### Auth
| Method | URL | Who | Body |
|---|---|---|---|
| POST | `/api/auth/login` | anyone | `{ phone, password, deviceId }` (deviceId required for employees) |
| POST | `/api/auth/change-password` | logged in | `{ currentPassword, newPassword }` |

### My account
| Method | URL | Body / notes |
|---|---|---|
| GET | `/api/me` | my profile |
| PUT | `/api/me/fcm-token` | `{ fcmToken }`, for push notifications |
| POST | `/api/me/weekly-off` | `{ day: 0-6 }` (0 = Sunday). The first time it's set directly; after that it becomes a request for admin |
| DELETE | `/api/me/weekly-off/request` | cancel my pending change |

### Settings
| Method | URL | Who | Body |
|---|---|---|---|
| GET | `/api/settings` | logged in | |
| PATCH | `/api/settings` | admin | `{ shiftStart, lateAfter, halfDayAfter, office: { name, lat, lng, radiusMeters } }` (any subset) |

Defaults: shift 11:00, late after 12:30, half day after 14:00, radius 150 m.

### Employees (admin only)
| Method | URL | Body / notes |
|---|---|---|
| GET | `/api/employees?search=&status=&role=` | list |
| POST | `/api/employees` | `{ name, phone, password, designation?, department?, email?, joinedOn?, weeklyOffDay?, role? }` |
| GET | `/api/employees/:id` | one employee |
| PATCH | `/api/employees/:id` | any field except password |
| POST | `/api/employees/:id/block` | `{ reason? }`, logs them out immediately |
| POST | `/api/employees/:id/unblock` | |
| POST | `/api/employees/:id/reset-password` | `{ newPassword }` |
| POST | `/api/employees/:id/reset-device` | when an employee changes phone |
| GET | `/api/employees/requests/weekly-off` | pending weekly-off changes |
| POST | `/api/employees/:id/weekly-off/approve` · `/reject` | |

### Face (Part 2)
| Method | URL | Who | Body / notes |
|---|---|---|---|
| GET | `/api/uploads/signature?purpose=face\|attendance\|ticket` | logged in | returns what the app needs to upload a selfie straight to Cloudinary |
| POST | `/api/me/face` | employee | `{ embeddings: [[...192 numbers], ...1–5], photoUrl }` → status `pending` |
| GET | `/api/employees/requests/faces` | admin | faces waiting for approval |
| POST | `/api/employees/:id/face/approve` · `/reject` `{reason?}` · `/reset` | admin | |

### Attendance (Part 2)
| Method | URL | Who | Body / notes |
|---|---|---|---|
| GET | `/api/attendance/me/today` | employee | Home screen: today's status, canCheckIn/canCheckOut, rules |
| POST | `/api/attendance/check-in` | employee | `{ embedding, photoUrl, lat, lng, accuracy?, isMocked }` |
| POST | `/api/attendance/check-out` | employee | same body |
| GET | `/api/attendance/me?month=2026-12` | employee | calendar: every day + summary |
| GET | `/api/attendance/me/2026-12-10` | employee | one day's detail |
| GET | `/api/attendance/today?date=` | admin | live board of all employees |
| GET | `/api/employees/:id/attendance?month=` | admin | one employee's calendar |
| GET | `/api/employees/:id/attendance/:date` | admin | one day, with selfies |
| PUT | `/api/employees/:id/attendance/:date` | admin | `{ status?, checkIn?: "HH:mm", checkOut?: "HH:mm", note }` fix a day |
| GET | `/api/holidays?year=2026` | logged in | |
| POST / DELETE | `/api/holidays` · `/api/holidays/:id` | admin | `{ date, name }` |

**Day statuses** for the calendar colours: `present` (green), `late` (orange), `half_day` (yellow), `absent` (red),
`leave` (blue), `weekly_off` / `holiday` (grey), `not_checked_in` (today, not yet in), `null` (future / before joining).

**Check-in rules** (all checked on the server):
1. Fake GPS (`isMocked`) → rejected.
2. Farther than the radius from the shop → rejected (only after admin saves the shop's lat/lng in Settings).
3. Face embedding compared with the approved one on the **server**. Below `faceMatchThreshold` (default 0.70) → rejected.
4. Time is the **server's** clock in Asia/Kolkata. ≤ 12:30 present · ≤ 14:00 late · after 14:00 half day.
5. Absent days are not stored. They're worked out when the calendar is opened (a past workday with no record and no holiday/weekly off = absent).

Known simplification: the calendar uses the employee's *current* weekly off for past weeks too.

### Leave (Part 3)
| Method | URL | Who | Body / notes |
|---|---|---|---|
| POST | `/api/leaves` | employee | `{ from, to?, type: "full"\|"half", reason }`; half day = one date only |
| GET | `/api/leaves/me?status=` | employee | my requests |
| DELETE | `/api/leaves/:id` | employee | cancel while still pending |
| GET | `/api/leaves?status=pending&user=` | admin | |
| POST | `/api/leaves/:id/approve` · `/reject` | admin | `{ note? }` |

Rules: every request needs approval (no limit) · up to 2 days back-dated · max 30 days · no overlapping pending/approved requests.
Approved leave shows as `leave` (blue) on the calendar and the today board, never as absent.

### Tickets (Part 3)
| Method | URL | Who | Body / notes |
|---|---|---|---|
| POST | `/api/tickets` | anyone | `{ title, description?, type, priority, assignedTo?, dueAt?, customer?: {name, phone}, attachments? }` |
| GET | `/api/tickets?status=active\|open,waiting&assignedTo=&type=&priority=&overdue=true&search=&sort=recent\|due&page=&limit=` | anyone | employees only see their own |
| GET | `/api/tickets/summary?assignedTo=` | anyone | counts: active, overdue, due today, follow-ups due, done last 7 days |
| GET | `/api/tickets/follow-ups` | anyone | follow-ups due today or earlier |
| GET | `/api/tickets/:id` | anyone (if theirs) | ticket + full timeline |
| PATCH | `/api/tickets/:id` | admin | edit, reassign, priority, due date |
| POST | `/api/tickets/:id/status` | anyone (if theirs) | `{ status, note?, attachments?, outcome? }` |
| POST | `/api/tickets/:id/comments` | anyone (if theirs) | `{ text, attachments? }` |
| PUT / DELETE | `/api/tickets/:id/follow-up` | anyone (if theirs) | `{ at, note? }` |

Types: `task`, `lead`, `complaint`, `order_followup`, `other` · Priorities: `low`, `medium`, `high`, `urgent`
Statuses: `open → in_progress → waiting → done → verified` (+ `cancelled`)

Permissions:
- Employees create tickets only for themselves, and see only tickets assigned to or created by them.
- Employees can move their own tickets between open / in progress / waiting / done.
- **Done** needs a note or photo as proof. A **lead** also needs an outcome: `won` or `lost`.
- Only admin can verify, cancel, reopen, reassign, or change priority and due date.
- Every change is written to the timeline with who and when.

### Dashboards (Part 3)
| Method | URL | Who | Notes |
|---|---|---|---|
| GET | `/api/dashboard` | admin | Home tab: today's counts, pending leaves/faces/weekly-off, ticket numbers |
| GET | `/api/employees/:id/overview` | admin | top of the employee profile: today, this month's attendance, tickets, leaves |

### Notifications (Part 4)
| Method | URL | Notes |
|---|---|---|
| PUT | `/api/me/fcm-token` | `{ fcmToken }`: the app sends this after login and whenever Firebase gives it a new one |
| DELETE | `/api/me/fcm-token` | call on logout |
| GET | `/api/notifications?unread=true&page=&limit=` | the bell list |
| GET | `/api/notifications/unread-count` | number for the red badge |
| POST | `/api/notifications/:id/read` · `/api/notifications/read-all` | |
| POST | `/api/notifications/test` | sends yourself a test push |

**Who gets notified, and when:**
| Event | Who |
|---|---|
| New ticket / ticket reassigned | the assignee (not if you created it for yourself) |
| Ticket status changed / new comment | the other people on the ticket (creator, assignee), not the person who did it |
| Leave requested · weekly-off change requested · face registered | all admins |
| Leave approved/rejected · weekly off decided · face approved/rejected | the employee |
| **12:00** (setting `checkInReminderAt`) | employees not checked in yet (skips leave, holidays, weekly off) |
| **20:30** (setting `checkOutReminderAt`) | employees who checked in but not out |
| Follow-up time reached | the assignee, once |
| Due date passed | the assignee + admins, once |

Every push also carries `data.type` and `data.screen` (+ `ticketId` / `leaveId` / `employeeId`), so the app knows which screen to open when tapped.
Reminders can be switched off with `remindersEnabled: false` in Settings.
Notifications older than 90 days are deleted automatically.

### Firebase setup (one time)
1. Go to https://console.firebase.google.com → **Add project** → name it `kreedum-crm`. You can turn Google Analytics off.
2. **Project settings (gear icon) → Service accounts → Generate new private key.** A JSON file downloads.
3. Rename it to `firebase-service-account.json` and put it in this project folder. It's already in `.gitignore`, so **it will never be pushed to GitHub. Never share this file.**
4. In `.env`: `FIREBASE_SERVICE_ACCOUNT_PATH=./firebase-service-account.json`
5. Restart. The log should say `Push notifications enabled (Firebase project: kreedum-crm)`.
6. On the server later, use base64 instead of a file. In PowerShell:
   `[Convert]::ToBase64String([IO.File]::ReadAllBytes("firebase-service-account.json"))`
   and paste the output as `FIREBASE_SERVICE_ACCOUNT_BASE64=` in the server's `.env`.

The Flutter app will be added to the same Firebase project (Android app → `google-services.json`).

---

## 4. Security built in
- Passwords stored only as **bcrypt hashes**.
- **Device binding**: an employee's first login locks the account to that phone. A new phone needs admin "reset device".
- **Instant block**: the user is re-checked on every request, so a blocked person is out right away.
- `tokenVersion`: password reset, block and device reset log the person out everywhere.
- Login is **rate-limited** (10 tries / 15 min) to stop password guessing.
- The last active admin can't be blocked or demoted, so you can't lock yourself out.

## 5. Coming next
Flutter app → deploy to the Oracle server at crm-api.kreedum.com.
