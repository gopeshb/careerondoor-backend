const assert = require("node:assert/strict");
const { createHash, randomBytes } = require("node:crypto");
const mongoose = require("mongoose");
const nodemailer = require("nodemailer");

const messages = [];
nodemailer.createTransport = () => ({
  sendMail: async (message) => {
    messages.push(message);
    return { messageId: "integration-test" };
  },
});

const app = require("../index");
const store = require("../config/auth-store");
const User = require("../models/User");
const Company = require("../models/Company");
const Job = require("../models/Job");
const Internship = require("../models/Internship");

async function main() {
  assert.ok(process.env.TEST_MONGO_URL, "Set TEST_MONGO_URL to a MongoDB test server");
  const suffix = randomBytes(8).toString("hex");
  const dbName = "cod_it_" + suffix;
  const email = "probe+" + suffix + "@example.com";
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
      const expectedStatuses = Array.isArray(expectedStatus) ? expectedStatus : [expectedStatus];
      assert.ok(expectedStatuses.includes(response.status), route + ": " + response.status + " " + body.code + " " + body.message);
      return response;
    }

    await post("register", {
      firstName: "Test", lastName: "Probe", username: "probe" + suffix,
      email: email.toUpperCase(), password, avatar: "/avatars/avatar-1.webp",
    }, 200);
    assert.equal(messages.length, 1);
    const initialOtp = JSON.parse(await store.get("otp:" + email));
    assert.ok(initialOtp.passwordHash);
    const initialCode = messages[0].html.match(/class="otp-box">(\d{6})</)?.[1];
    assert.match(initialCode, /^\d{6}$/);
    assert.match(initialOtp.otpNonce, /^[a-f0-9]{48}$/);
    assert.equal(initialOtp.otp, undefined);
    assert.equal(initialOtp.password, undefined);

    await store.set("otp:" + email, 30 * 60, JSON.stringify({
      ...initialOtp,
      expiryTime: Date.now() - 1000,
    }));
    await post("verify-otp", { email, otp: initialCode }, 400);
    assert.ok(await store.get("otp:" + email));
    await post("resend-otp", { email }, 200);
    assert.equal(messages.length, 2);
    const refreshed = JSON.parse(await store.get("otp:" + email));
    assert.ok(refreshed.expiryTime >= initialOtp.expiryTime);
    assert.notEqual(refreshed.otpNonce, initialOtp.otpNonce);
    assert.equal(refreshed.otp, undefined);
    const refreshedCode = messages[1].html.match(/class="otp-box">(\d{6})</)?.[1];
    assert.match(refreshedCode, /^\d{6}$/);
    await post("verify-otp", { email, otp: refreshedCode }, 201);
    assert.equal(await store.get("otp:" + email), null);
    await post("verify-otp", { email, otp: refreshedCode }, 400);

    const login = await post("login", { email, password }, 200);
    assert.match(login.headers.get("set-cookie"), /auth_token=/);
    const cookie = login.headers.get("set-cookie").split(";")[0];
    assert.match(login.headers.get("server-timing"), /^app;dur=/);
    const moderationURL = baseUrl + "/api/jobs/verify";
    assert.equal((await fetch(moderationURL)).status, 401);
    const denied = await fetch(moderationURL, { headers: { Cookie: cookie } });
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get("cache-control"), "private, no-store");

    const user = await User.findOne({ email });
    const company = await Company.create({ name: "CareerOnDoor test company", verified: true });
    const job = await Job.create({
      role: "Test developer",
      country: "India",
      applylink: "https://example.com/apply",
      last_date: new Date(Date.now() + 60_000),
      description: "Integration fixture",
      companyId: company._id,
      userId: user._id,
      verified: true,
    });
    const editURL = baseUrl + "/api/jobs/" + job._id;
    const editJob = data => fetch(editURL, {
      method: "PUT",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    assert.equal((await editJob({ applylink: "ftp://example.com/apply" })).status, 400);
    assert.equal((await fetch(editURL)).status, 200);
    const editedJob = await editJob({ applylink: "https://example.com/new-link", verified: true });
    assert.equal(editedJob.status, 200);
    assert.equal((await editedJob.json()).job.verified, false);
    assert.equal((await fetch(editURL)).status, 404);

    await User.updateOne({ _id: user._id }, { admin: true });
    const allowed = await fetch(moderationURL, { headers: { Cookie: cookie } });
    assert.equal(allowed.status, 200);
    assert.match(allowed.headers.get("server-timing"), /^app;dur=/);
    await post("forgot-password", { email }, 200);
    assert.equal(messages.length, 3);
    const resetLink = messages[2].html.match(/href="([^"]+)" class="button-link"/)?.[1];
    assert.ok(resetLink);
    const resetURL = new URL(resetLink);
    assert.equal(resetURL.pathname, "/reset-password");
    assert.equal(resetURL.searchParams.get("email"), email);
    const token = resetURL.searchParams.get("token");
    assert.match(token, /^[a-f0-9]{64}$/);
    const resetState = JSON.parse(await store.get("reset:" + email));
    assert.equal(resetState.token, undefined);
    assert.equal(resetState.tokenHash, createHash("sha256").update(token).digest("hex"));
    await post("validate-reset-token", { email, token }, 200);
    await post("validate-reset-token", { email, token: "z".repeat(64) }, 400);
    const newPassword = "New-test-only!a2";
    const concurrentResets = await Promise.all([
      post("reset-password", { email, token, password: newPassword }, [200, 400]),
      post("reset-password", { email, token, password: newPassword }, [200, 400]),
    ]);
    assert.deepEqual(concurrentResets.map(response => response.status).sort(), [200, 400]);
    await post("reset-password", { email, token, password: newPassword }, 400);
    await post("login", { email, password: newPassword }, 200);

    for (const route of ["jobs", "internships"]) {
      const response = await fetch(baseUrl + "/api/" + route);
      assert.equal(response.status, 200);
      assert.deepEqual((await response.json())[route], []);
    }
    const internship = {
      role: "Database integration intern",
      country: "India",
      cities: ["Delhi"],
      duration: 3,
      applylink: "https://example.com/apply",
      last_date: new Date(Date.now() + 60_000),
      description: "Integration fixture",
      companyId: company._id,
      userId: user._id,
    };
    const published = await Internship.create({ ...internship, verified: true });
    const pending = await Internship.create({ ...internship, verified: false });
    const listingResponse = await fetch(baseUrl + "/api/internships?keyword=test+company");
    assert.equal(listingResponse.status, 200);
    const listing = await listingResponse.json();
    assert.equal(listing.totalInternships, 1);
    assert.deepEqual(listing.internships.map(item => item._id), [String(published._id)]);
    assert.equal(listing.internships[0].company.name, company.name);
    assert.equal((await fetch(baseUrl + "/api/internships/" + pending._id)).status, 404);

    for (let attempt = 0; attempt < 3; attempt++) {
      await post("login", { email, password: "incorrect" }, 400);
    }
    await post("login", { email, password: "incorrect" }, 429);
    for (let index = 0; index < 3; index++) {
      await post("register", {
        firstName: "Shared", lastName: "Network", username: "shared" + suffix + index,
        email: "shared-" + suffix + "-" + index + "@example.com",
        password, avatar: "/avatars/avatar-1.webp",
      }, 200);
    }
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
