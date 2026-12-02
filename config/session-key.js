const { createSecretKey } = require("node:crypto");

let cachedSecret;
let cachedKey;

function getSessionKey() {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error("JWT_SECRET is required");

  if (secret !== cachedSecret) {
    cachedKey = createSecretKey(Buffer.from(secret, "utf8"));
    cachedSecret = secret;
  }

  return cachedKey;
}

module.exports = getSessionKey;
