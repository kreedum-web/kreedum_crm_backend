// Connects to MongoDB using Mongoose.
const dns = require('dns');
const mongoose = require('mongoose');
const { env } = require('./env');

dns.setServers(['8.8.8.8', '1.1.1.1']);
async function connectDB() {
  mongoose.set('strictQuery', true);
  await mongoose.connect(env.mongoUri);
  console.log(`MongoDB connected: ${mongoose.connection.name}`);
}

module.exports = { connectDB };
