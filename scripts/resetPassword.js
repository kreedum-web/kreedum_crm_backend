// Sets a new password for any user (use when someone, including admin, forgets it).
//   npm run reset:password -- --phone 9876543210 --password "NewStrongPass"
const mongoose = require('mongoose');
const { connectDB } = require('../src/config/db');
const User = require('../src/models/User');

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}

(async () => {
  const phone = (arg('phone') || '').replace(/\D/g, '').slice(-10);
  const password = arg('password');
  if (phone.length !== 10 || !password || password.length < 8) {
    console.error('Usage: npm run reset:password -- --phone 9876543210 --password "AtLeast8Chars"');
    process.exit(1);
  }

  await connectDB();
  const user = await User.findOne({ phone });
  if (!user) {
    console.error(`No user with phone ${phone}.`);
    process.exit(1);
  }
  await user.setPassword(password);
  user.tokenVersion += 1; // logs out any old sessions
  await user.save();
  console.log(`Password changed for ${user.name} (${user.phone}, ${user.role})`);
  await mongoose.disconnect();
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});