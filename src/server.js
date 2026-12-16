// Entry point: connect to the database, then start listening for requests.
const { env } = require('./config/env');
const { connectDB } = require('./config/db');
const app = require('./app');
const { startScheduler } = require('./services/scheduler');
const { backfillPriorityRank } = require('./models/Ticket');

async function start() {
  try {
    await connectDB();
    await backfillPriorityRank().catch((e) => console.error('priorityRank backfill:', e.message));
    app.listen(env.port, () => console.log(`Kreedum CRM API running on port ${env.port}`));
    startScheduler(); // daily reminders, follow-ups, overdue alerts
  require('./services/push').init();
  } catch (err) {
    console.error('Failed to start:', err.message);
    process.exit(1);
  }
}

start();
