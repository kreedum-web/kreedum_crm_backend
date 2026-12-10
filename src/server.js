// Entry point: connect to the database, then start listening for requests.
const { env } = require('./config/env');
const { connectDB } = require('./config/db');
const app = require('./app');

async function start() {
  try {
    await connectDB();
    app.listen(env.port, () => console.log(`Kreedum CRM API running on port ${env.port}`));
  } catch (err) {
    console.error('Failed to start:', err.message);
    process.exit(1);
  }
}

start();
