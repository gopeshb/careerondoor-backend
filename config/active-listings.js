function activeListings(now = new Date()) {
  return { verified: true, $and: [{ $or: [
    { sourceKey: { $exists: false }, last_date: { $gt: now } },
    { sourceKey: { $exists: true }, expiresAt: { $gt: now }, applicationDeadline: null },
    { sourceKey: { $exists: true }, applicationDeadline: { $gt: now } },
  ] }] };
}

module.exports = activeListings;
