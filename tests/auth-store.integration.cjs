const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const mongoose = require("mongoose");
const express = require("express");
const nodemailer = require("nodemailer");

const messages = [];
nodemailer.createTransport = () => ({
  sendMail: async (message) => {
    messages.push(message);
    return { messageId: "integration-test" };
  },
});

const auth = require("../routes/authRoutes");
const store = require("../config/auth-store");
const { getJobs } = require("../controllers/job-controller");
const { getInternships } = require("../controllers/internship-controller");

async function main() {
  assert.ok(process.env.TEST_MONGO_URL, "Set TEST_MONGO_URL to a MongoDB test server");
  const suffix = randomBytes(8).toString("hex");
  const dbName = "cod_it_" + suffix;
  const email = "probe-" + suffix + "@example.com";
  const password = "Test-only!a1";
  let server;

  try {
    await mongoose.connect(process.env.TEST_MONGO_URL, { dbName, serverSelectionTimeoutMS: 8000 });
    await mongoose.model("AuthState").init();
    await mongoose.model("User").init();
    const indexes = await mongoose.model("AuthState").collection.indexes();
    assert.ok(indexes.some((index) => index.key.expiresAt === 1 && index.expireAfterSeconds === 0));
    await store.set("expired", -1, "hidden");
    assert.equal(await store.get("expired"), null);

    const limiter = store.makeLimiter({ keyPrefix: "test", points: 3, duration: 5 });
    const concurrent = await Promise.allSettled(Array.from({ length: 8 }, () => limiter.consume("concurrent")));
    assert.equal(concurrent.filter((result) => result.status === "fulfilled").length, 3);
    assert.ok(concurrent.filter((result) => result.status === "rejected")
      .every((result) => result.reason.msBeforeNext > 0));

    const app = express();
    app.use(express.json());
    app.use("/auth", auth);
    app.get("/api/jobs", getJobs);
    app.get("/api/internships", getInternships);
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const baseUrl = "http://127.0.0.1:" + server.address().port;

    async function post(route, payload, expectedStatus) {
      const response = await fetch(baseUrl + "/auth/" + route, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await response.json();
      assert.equal(response.status, expectedStatus, route + ": " + body.code + " " + body.message);
      return response;
    }

    await post("register", {
      firstName: "Test", lastName: "Probe", username: "probe" + suffix,
      email, password, avatar: "/avatars/avatar-1.webp",
    }, 200);
    assert.equal(messages.length, 1);
    const initialOtp = JSON.parse(await store.get("otp:" + email));
    assert.ok(initialOtp.passwordHash);
    assert.equal(initialOtp.password, undefined);

    await post("resend-otp", { email }, 200);
    assert.equal(messages.length, 2);
    const refreshed = JSON.parse(await store.get("otp:" + email));
    assert.ok(refreshed.expiryTime >= initialOtp.expiryTime);
    await post("verify-otp", { email, otp: refreshed.otp }, 201);
    assert.equal(await store.get("otp:" + email), null);
    await post("verify-otp", { email, otp: refreshed.otp }, 400);

    const login = await post("login", { email, password }, 200);
    assert.match(login.headers.get("set-cookie"), /auth_token=/);
    await post("forgot-password", { email }, 200);
    assert.equal(messages.length, 3);
    const { token } = JSON.parse(await store.get("reset:" + email));
    const newPassword = "New-test-only!a2";
    await post("reset-password", { email, token, password: newPassword }, 200);
    await post("reset-password", { email, token, password: newPassword }, 400);
    await post("login", { email, password: newPassword }, 200);

    for (const route of ["jobs", "internships"]) {
      const response = await fetch(baseUrl + "/api/" + route);
      assert.equal(response.status, 200);
      assert.deepEqual((await response.json())[route], []);
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      await post("login", { email, password: "incorrect" }, 400);
    }
    await post("login", { email, password: "incorrect" }, 429);
    console.log("MongoDB authentication and listing integration checks passed");
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    try {
      if (mongoose.connection.readyState === 1 && mongoose.connection.name === dbName) {
        await mongoose.connection.dropDatabase();
      }
    } finally {
      await mongoose.disconnect();
    }
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
