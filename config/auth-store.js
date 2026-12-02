const mongoose = require("mongoose");

const schema = new mongoose.Schema({
  _id: String,
  value: String,
  points: Number,
  expiresAt: { type: Date, required: true },
}, { versionKey: false });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
const AuthState = mongoose.model("AuthState", schema);

async function set(key, duration, value) {
  await AuthState.updateOne({ _id: key }, {
    $set: { value, expiresAt: new Date(Date.now() + duration * 1000) },
  }, { upsert: true });
}

async function get(key) {
  const record = await AuthState.findOne({ _id: key, expiresAt: { $gt: new Date() } }).lean();
  return record?.value ?? null;
}

async function replaceIfCurrent(key, currentValue, duration, value) {
  const now = new Date();
  const result = await AuthState.updateOne(
    { _id: key, value: currentValue, expiresAt: { $gt: now } },
    { $set: { value, expiresAt: new Date(now.getTime() + duration * 1000) } }
  );
  return result.matchedCount === 1;
}

async function removeIfCurrent(key, currentValue) {
  const result = await AuthState.deleteOne({
    _id: key,
    value: currentValue,
    expiresAt: { $gt: new Date() },
  });
  return result.deletedCount === 1;
}

async function remove(key) {
  await AuthState.deleteOne({ _id: key });
}

function makeLimiter({ keyPrefix, points, duration }) {
  const keyFor = (key) => `${keyPrefix}:${key}`;
  return {
    async consume(key) {
      const now = new Date();
      const expiresAt = new Date(now.getTime() + duration * 1000);
      const expired = { $lte: [{ $ifNull: ["$expiresAt", now] }, now] };
      const filter = { _id: keyFor(key) };
      const update = [{ $set: {
        points: { $cond: [expired, 1, { $min: [points + 1, { $add: ["$points", 1] }] }] },
        expiresAt: { $cond: [expired, expiresAt, "$expiresAt"] },
      } }];
      const consume = () => AuthState.findOneAndUpdate(filter, update, { upsert: true, new: true }).lean();
      let entry;
      try {
        entry = await consume();
      } catch (error) {
        if (error.code !== 11000) throw error;
        entry = await consume();
      }
      if (entry.points > points) {
        throw { key: keyFor(key), msBeforeNext: Math.max(1, entry.expiresAt.getTime() - Date.now()) };
      }
    },
    delete: (key) => remove(keyFor(key)),
  };
}

async function claim(key, expiresAt, value) {
  try {
    await AuthState.create({ _id: key, expiresAt, value });
    return true;
  } catch (error) {
    if (error.code !== 11000) throw error;
    return false;
  }
}

module.exports = { set, get, replaceIfCurrent, removeIfCurrent, remove, makeLimiter, claim };
