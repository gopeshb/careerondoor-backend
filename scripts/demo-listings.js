const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const { spawn } = require("node:child_process");
const path = require("node:path");
const mongoose = require("mongoose");
const { importListings } = require("../services/listingImportClient");
const { runListingsSync } = require("../services/runListingsSync");
const frontendEnv = { ...process.env, NODE_ENV: "development" };
for (const name of ["GEMINI_API_KEY", "FIRECRAWL_API_KEY", "LISTINGS_IMPORT_TOKEN", "MONGO_URL", "JWT_SECRET", "EMAIL_USER", "EMAIL_PASS"]) {
  delete frontendEnv[name];
}
require("dotenv").config({ path: path.join(__dirname, "../.env") });

const previewPort = process.env.LISTINGS_DEMO_PORT || "3037";
const frontend = "http://127.0.0.1:" + previewPort;
const database = "cod_demo_" + randomBytes(8).toString("hex");
const company = "CareerOnDoor Demo";
const token = randomBytes(32).toString("hex");
const live = process.argv.includes("--live");
process.env.FRONTEND_URL = frontend;
process.env.LISTINGS_IMPORT_TOKEN = token;
const app = require("../index");

let server;
let preview;
let cleaning;
function cleanup() {
  cleaning ??= (async () => {
    if (preview) preview.kill();
    if (server) server.close();
    try {
      if (mongoose.connection.readyState === 1 && mongoose.connection.name === database) {
        await mongoose.connection.dropDatabase();
      }
    } finally {
      await mongoose.disconnect();
    }
  })();
  return cleaning;
}

async function importSamples(backendUrl) {
  const listings = [
    { type: "job", title: "Demo Backend Developer", minExperience: 0 },
    { type: "internship", title: "Demo Software Engineering Intern", duration: 3,
      deadline: new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10) },
  ].map(item => ({
    ...item, company, description: "Synthetic local demo listing. No applications accepted.",
    sourceUrl: "https://example.com/jobs/" + item.type, applyUrl: "https://example.com/jobs/" + item.type,
    cities: ["Noida"], requiredSkills: ["JavaScript", "Node.js"],
  }));
  return importListings({ backendUrl, token, listings, dryRun: false });
}

async function main() {
  await mongoose.connect(process.env.MONGO_URL, { dbName: database, serverSelectionTimeoutMS: 8000 });
  await Promise.all(["Job", "Internship", "Company"].map(name => mongoose.model(name).init()));
  if (!live) await mongoose.model("Company").create({ name: company, verified: true });
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const backend = "http://127.0.0.1:" + server.address().port;
  process.env.LISTINGS_BACKEND_URL = backend;
  const result = live ? await runListingsSync({ dryRun: false }) : await importSamples(backend);
  const { inserted, rejected, failedBatches } = result;
  const summary = { live, inserted, rejected: rejected.length, failedBatches: failedBatches.length };
  if (live) {
    const { jobs, internships, jobsShortfall, internshipsShortfall, skipped, failures,
      firecrawlCreditsReserved, firecrawlQuotaStatus } = result;
    Object.assign(summary, { jobs, internships, jobsShortfall, internshipsShortfall, skipped,
      discoveryFailures: failures.length, firecrawlCreditsReserved, firecrawlQuotaStatus });
  }
  console.log(JSON.stringify(summary));
  if (live ? inserted === 0 : inserted !== 2) throw new Error("Demo import produced no usable preview");
  console.log("Starting local preview on " + frontend);
  preview = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", previewPort], {
    cwd: path.join(__dirname, "../../frontend"),
    env: { ...frontendEnv, BACKEND_URL: backend, LISTINGS_DEMO_PORT: previewPort },
    stdio: "inherit",
  });
  await once(preview, "exit");
  if (!cleaning) throw new Error("Preview stopped unexpectedly");
}
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => void cleanup());
main().catch(error => {
  console.error("Local demo failed:", error.name);
  process.exitCode = 1;
}).finally(cleanup);
