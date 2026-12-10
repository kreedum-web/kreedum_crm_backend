// Gives tickets short, readable numbers (T-1, T-2, ...) instead of long ids.
// $inc is atomic, so two tickets created at the same moment never get the same number.
const mongoose = require('mongoose');

const counterSchema = new mongoose.Schema({ _id: String, seq: { type: Number, default: 0 } });
const Counter = mongoose.model('Counter', counterSchema);

async function nextSeq(name) {
  const c = await Counter.findOneAndUpdate({ _id: name }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after' });
  return c.seq;
}

module.exports = { Counter, nextSeq };
