// Creates the FIRST admin account. Run once:
//   npm run seed:admin -- --name "Your Name" --phone 9876543210 --password "StrongPass123"
const mongoose = require('mongoose');
const { connectDB } = require('../src/config/db');
const User = require('../src/models/User');

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}

(async () => {
  const name = arg('name');
  const phone = (arg('phone') || '').replace(/\D/g, '').slice(-10);
  const password = arg('password');

  if (!name || phone.length !== 10 || !password || password.length < 8) {
    console.error('Usage: npm run seed:admin -- --name "Name" --phone 9876543210 --password "AtLeast8Chars"');
    process.exit(1);
  }

  await connectDB();
  if (await User.findOne({ phone })) {
    console.error(`A user with phone ${phone} already exists.`);
    process.exit(1);
  }

  const admin = new User({ name, phone, role: 'admin' });
  await admin.setPassword(password);
  await admin.save();
  console.log(`Admin created: ${admin.name} (${admin.phone})`);
  await mongoose.disconnect();
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
