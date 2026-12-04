const { nonPostingUrl, thirdPartyUrl } = require("./listing-sources");

function activeListings(now = new Date()) {
  const blockedLinks = new RegExp(nonPostingUrl.source + "|" + thirdPartyUrl.source, "i");
  const usableLink = { sourceUrl: { $not: blockedLinks }, applylink: { $not: blockedLinks } };
  return { verified: true, $and: [{ $or: [
    { sourceKey: { $exists: false }, last_date: { $gt: now }, applylink: { $not: thirdPartyUrl } },
    { sourceKey: { $exists: true }, expiresAt: { $gt: now }, applicationDeadline: null, ...usableLink },
    { sourceKey: { $exists: true }, applicationDeadline: { $gt: now }, ...usableLink },
  ] }] };
}

module.exports = activeListings;
