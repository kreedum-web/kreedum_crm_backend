# Kreedum CRM – Backend API

The server for Kreedum's in-house app: employee accounts, attendance, tickets, leave.
**Part 1 (this version):** login, admin/employee roles, managing employees, blocking, weekly off, settings.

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
  models/Settings.js   shift times, late/half-day rules, office location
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

---

## 4. Security built in
- Passwords stored only as **bcrypt hashes**.
- **Device binding**: an employee's first login locks the account to that phone. A new phone needs admin "reset device".
- **Instant block**: the user is re-checked on every request, so a blocked person is out right away.
- `tokenVersion`: password reset, block and device reset log the person out everywhere.
- Login is **rate-limited** (10 tries / 15 min) to stop password guessing.
- The last active admin can't be blocked or demoted, so you can't lock yourself out.

## 5. Coming next
Face registration + check-in/check-out → attendance calendar → leave requests → tickets → push notifications.
