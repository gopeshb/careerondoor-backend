const { nonPostingUrl } = require("./listing-sources");

function activeListings(now = new Date()) {
  const usableLink = { sourceUrl: { $not: nonPostingUrl }, applylink: { $not: nonPostingUrl } };
  return { verified: true, $and: [{ $or: [
    { sourceKey: { $exists: false }, last_date: { $gt: now } },
    { sourceKey: { $exists: true }, expiresAt: { $gt: now }, applicationDeadline: null, ...usableLink },
    { sourceKey: { $exists: true }, applicationDeadline: { $gt: now }, ...usableLink },
  ] }] };
}

module.exports = activeListings;
