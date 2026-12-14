// Fresh start before giving the app to everyone: deletes all TEST data.
//
//   npm run reset:data                      -> only SHOWS what would be deleted (safe)
//   npm run reset:data -- --yes             -> really deletes
//   npm run reset:data -- --yes --photos    -> also deletes the test photos/PDFs in Cloudinary
//
// Extra options (keep things you set up for real):
//   --keep-holidays   keep the holiday list
//   --keep-library    keep quick links / images / PDFs in the library
//
// What is KEPT always: admin accounts (name, phone, password), attendance settings
// (shift times, office location, alarm settings) and the department list.
// Admins must register their face again after this (their test selfies are gone).
const mongoose = require('mongoose');
const cloudinary = require('cloudinary').v2;
const { connectDB } = require('../src/config/db');
const { env } = require('../src/config/env');
const User = require('../src/models/User');
const Attendance = require('../src/models/Attendance');
const Leave = require('../src/models/Leave');
const Holiday = require('../src/models/Holiday');
const Ticket = require('../src/models/Ticket');
const TicketActivity = require('../src/models/TicketActivity');
const Notification = require('../src/models/Notification');
const Counter = require('../src/models/Counter');
const JobRun = require('../src/models/JobRun');
const Resource = require('../src/models/Resource');

const has = (flag) => process.argv.includes(`--${flag}`);

(async () => {
  const really = has('yes');
  const photos = has('photos');
  const keepHolidays = has('keep-holidays');
  const keepLibrary = has('keep-library');

  await connectDB();

  const steps = [
    ['Employees (non-admin accounts)', User, { role: { $ne: 'admin' } }],
    ['Attendance records', Attendance, {}],
    ['Leave requests', Leave, {}],
    ['Tickets', Ticket, {}],
    ['Ticket comments / history', TicketActivity, {}],
    ['Notifications', Notification, {}],
    ['Ticket number counter (next ticket = T-1)', Counter, {}],
    ['Reminder job log', JobRun, {}],
  ];
  if (!keepHolidays) steps.push(['Holidays', Holiday, {}]);
  if (!keepLibrary) steps.push(['Library (links, images, PDFs)', Resource, {}]);

  const admins = await User.find({ role: 'admin' }).select('name phone');
  console.log(`\nDatabase: ${mongoose.connection.name}`);
  console.log(`Admins KEPT: ${admins.map((a) => `${a.name} (${a.phone})`).join(', ') || 'none!'}`);
  if (!admins.length) {
    console.error('No admin account found. Stopping (you would be locked out).');
    process.exit(1);
  }
  console.log(`\n${really ? 'DELETING' : 'Would delete'}:`);
  for (const [label, Model, filter] of steps) {
    const n = await Model.countDocuments(filter);
    console.log(`  ${String(n).padStart(5)}  ${label}`);
    if (really) await Model.deleteMany(filter);
  }
  console.log(`  ${'reset'.padStart(5)}  Admins' face, profile photo, ID photo, weekly off, phone link`);
  if (really) {
    await User.updateMany(
      { role: 'admin' },
      {
        $set: { 'face.status': 'none', weeklyOff: {} },
        $unset: {
          'face.embedding': 1, 'face.photoUrl': 1, 'face.registeredAt': 1, 'face.decidedAt': 1,
          'face.rejectedReason': 1, photoUrl: 1, govIdPhoto: 1, govId: 1, deviceId: 1,
        },
      }
    );
  }

  // ---- Cloudinary test files ----
  if (photos) {
    const c = env.cloudinary;
    cloudinary.config({ cloud_name: c.cloudName, api_key: c.apiKey, api_secret: c.apiSecret });
    const folders = ['faces', 'attendance', 'tickets', 'profiles', 'govid', ...(keepLibrary ? [] : ['library'])];
    console.log(`\nCloudinary (${c.cloudName}): ${really ? 'deleting' : 'would delete'} everything in ${folders.map((f) => `${c.folder}/${f}`).join(', ')}`);
    if (really) {
      for (const f of folders) {
        for (const type of ['upload', 'authenticated']) {
          // Deletes up to 1000 files per call; repeat until the folder is empty.
          for (let round = 0; round < 20; round += 1) {
            const res = await cloudinary.api.delete_resources_by_prefix(`${c.folder}/${f}/`, { type, resource_type: 'image' });
            const n = Object.keys(res.deleted || {}).length;
            if (n) console.log(`  deleted ${n} from ${c.folder}/${f} (${type})`);
            if (!res.partial) break;
          }
        }
      }
    }
  }

  if (really) {
    console.log('\nDone. Fresh start. Admins: log in, register your face again, then add employees.');
  } else {
    console.log('\nNothing was deleted. To really delete, run:  npm run reset:data -- --yes --photos');
  }
  await mongoose.disconnect();
})().catch(async (err) => {
  console.error('Reset failed:', err.message);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
