// redis.js
const redis = require('redis');

// Use environment variable or fallback to localhost (dev)
const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';

// Create Redis client
const client = redis.createClient({
  url: redisUrl,
  disableOfflineQueue: true,
});

// Log the first error in an outage. Redis reconnects in the background.
let reportedError = false;
client.on('error', (err) => {
  if (reportedError) return;
  reportedError = true;
  console.error('Redis unavailable:', err.message || err.code);
});
client.on('ready', () => {
  reportedError = false;
  console.log('Redis connected');
});

// Connect to Redis
(async () => {
  try {
    await client.connect();
  } catch (err) {
    console.error('❌ Redis connection failed:', err);
  }
})();

module.exports = client;
