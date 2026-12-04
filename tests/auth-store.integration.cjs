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
const { importListings } = require("../services/listingImportClient");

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

    const importToken = randomBytes(32).toString("hex");
    process.env.LISTINGS_IMPORT_TOKEN = importToken;
    const deadline = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
    const imported = ["job", "internship"].flatMap(type => [null, deadline].map(value => {
      const url = `https://example.com/careers/${type}-${value ?? "fallback"}`;
      return { type, title: "Expiry integration fixture", company: company.name,
        sourceUrl: url, applyUrl: url, description: "Integration fixture", deadline: value,
        requiredSkills: ["JavaScript"], preferredSkills: ["TypeScript"] };
    }));
    const response = await fetch(baseUrl + "/api/internal/listings/import", {
      method: "POST",
      headers: { Authorization: "Bearer " + importToken, "Content-Type": "application/json" },
      body: JSON.stringify({ listings: imported }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).inserted, 4);

    for (const [route, Model] of [["jobs", Job], ["internships", Internship]]) {
      const filter = { sourceKey: { $exists: true } };
      const fallback = await Model.findOne({ ...filter, applicationDeadline: null }).lean();
      const explicit = await Model.findOne({ ...filter, applicationDeadline: { $ne: null } }).lean();
      assert.equal(fallback.expiresAt - fallback.firstSeenAt, 5 * 86400000);
      assert.ok(explicit.applicationDeadline > explicit.expiresAt);
      await Model.updateMany(filter, { $set: { expiresAt: new Date(0) } });
      const visible = await fetch(baseUrl + `/api/${route}?keyword=Expiry`);
      assert.equal(visible.status, 200);
      assert.deepEqual((await visible.json())[route].map(row => row._id), [String(explicit._id)]);
      assert.equal((await fetch(baseUrl + `/api/${route}/${fallback._id}`)).status, 404);
      const detail = await fetch(baseUrl + `/api/${route}/${explicit._id}`);
      assert.equal(detail.status, 200);
      const listing = await detail.json();
      assert.deepEqual(listing.skills_required, ["JavaScript"]);
      assert.deepEqual(listing.preferredSkills, ["TypeScript"]);
    }

    const dailyListings = [["job", 25], ["internship", 5]].flatMap(([type, count]) =>
      Array.from({ length: count }, (_, index) => {
        const url = `https://example.com/careers/daily-${type}-${index}`;
        return { type, title: `Daily import fixture ${index}`, company: company.name,
          sourceUrl: url, applyUrl: url, description: "Daily import integration fixture" };
      })
    );
    const syncDailyListings = () => importListings({
      backendUrl: baseUrl, token: importToken, listings: dailyListings, dryRun: false,
    });
    const dailyResult = await syncDailyListings();
    assert.deepEqual(dailyResult, { inserted: 30, updated: 0, rejected: [], failedBatches: [] });
    const replayResult = await syncDailyListings();
    assert.deepEqual(replayResult, { inserted: 0, updated: 30, rejected: [], failedBatches: [] });
    for (const [route, count] of [["jobs", 25], ["internships", 5]]) {
      const results = await fetch(baseUrl + `/api/${route}?keyword=Daily+import+fixture&limit=30`);
      assert.equal(results.status, 200);
      assert.equal((await results.json())[route].length, count);
    }

    const triggerToken = randomBytes(32).toString("hex");
    process.env.SYNC_TRIGGER_TOKEN = triggerToken;
    process.env.FIRECRAWL_API_KEY = "local-integration-fixture";
    process.env.GEMINI_API_KEY = "local-integration-fixture";
    const networkFetch = global.fetch;
    const triggeredListingUrl = "https://example.com/careers/triggered-job";
    let providerRequests = 0;
    global.fetch = async (input, options) => {
      const url = new URL(input);
      if (url.hostname === "api.firecrawl.dev") {
        providerRequests++;
        if (providerRequests === 1) return new Response(null, { status: 401 });
        if (url.pathname.endsWith("/scrape")) {
          return Response.json({ success: true, data: {
            markdown: "New Fixture Employer is hiring a junior JavaScript developer in India. [Apply now.](/careers/triggered-job/apply)",
            metadata: { statusCode: 200, sourceURL: triggeredListingUrl },
          } });
        }
        const internship = JSON.parse(options.body).query.includes("internships");
        return Response.json({ success: true, data: { web: internship ? [] : [{ url: triggeredListingUrl }] } });
      }
      if (url.hostname === "generativelanguage.googleapis.com") {
        return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({
          status: "eligible", type: "job", title: "Triggered job fixture", cities: ["Delhi"], remote: false,
          company: "New Fixture Employer", companyEvidence: "New Fixture Employer is hiring", applicationEvidence: "Apply now.",
          requiredSkills: ["JavaScript"], preferredSkills: [], description: "Work with JavaScript.",
          deadline: null, deadlineEvidence: null, minExperience: 0, duration: null,
        }) }] } }] });
      }
      return networkFetch(input, options);
    };
    try {
      const trigger = token => networkFetch(baseUrl + "/api/internal/listings/sync", {
        method: "POST", headers: { Authorization: "Bearer " + token },
      });
      const status = async () => (await networkFetch(baseUrl + "/api/internal/listings/sync", {
        headers: { Authorization: "Bearer " + triggerToken },
      })).json();
      const waitForStatus = async expected => {
        const timeout = Date.now() + 5000;
        let current;
        do {
          current = await status();
          if (current.status === expected) return current;
          await new Promise(resolve => setTimeout(resolve, 50));
        } while (Date.now() < timeout);
        assert.equal(current.status, expected);
      };
      assert.equal((await trigger("invalid")).status, 401);
      assert.equal((await trigger(triggerToken)).status, 202);
      assert.deepEqual((await waitForStatus("failed")).error, { stage: "firecrawl-search", status: 401, code: null });
      const triggers = await Promise.all([trigger(triggerToken), trigger(triggerToken)]);
      assert.deepEqual(triggers.map(result => result.status).sort(), [200, 202]);
      const completed = await waitForStatus("completed");
      assert.equal(completed.attempt, 2);
      assert.equal(completed.result.inserted, 1);
      const filter = { sourceUrl: triggeredListingUrl };
      let saved;
      const timeout = Date.now() + 5000;
      while (!saved && Date.now() < timeout) {
        saved = await Job.findOne(filter).lean();
        if (!saved) await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.ok(saved, "The accepted trigger must save the extracted listing");
      assert.deepEqual(saved.skills_required, ["JavaScript"]);
      assert.equal((await Company.findById(saved.companyId)).name, "New Fixture Employer");
      assert.equal((await Company.findById(saved.companyId)).verified, false);
      assert.equal(await Job.countDocuments(filter), 1);
      assert.equal(providerRequests, 5);
    } finally {
      global.fetch = networkFetch;
    }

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
