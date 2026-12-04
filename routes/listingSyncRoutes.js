const express = require("express");
const { createHash, timingSafeEqual } = require("node:crypto");
const { claim, get, replaceIfCurrent } = require("../config/auth-store");
const { runListingsSync } = require("../services/runListingsSync");
const { saveListingBatch } = require("../services/saveListingBatch");

const router = express.Router();
const digest = value => createHash("sha256").update(value).digest();
const retentionSeconds = 48 * 60 * 60;
const runKey = day => "listings-sync:" + day;
const today = () => new Date().toISOString().slice(0, 10);

router.use((req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  const token = process.env.SYNC_TRIGGER_TOKEN;
  if (!token || token.length < 32) return res.status(503).json({ message: "Listing sync is disabled" });
  if (!timingSafeEqual(digest(req.get("Authorization") || ""), digest("Bearer " + token))) {
    return res.status(401).json({ message: "Invalid sync token" });
  }
  next();
});

router.get("/", async (req, res, next) => {
  const day = req.query.day ?? today();
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    return res.status(400).json({ message: "Invalid run day" });
  }
  try {
    const state = await get(runKey(day));
    if (!state) return res.status(404).json({ status: "unknown", day });
    res.json(JSON.parse(state));
  } catch (error) {
    next(error);
  }
});

router.post("/", async (req, res, next) => {
  if (!process.env.GEMINI_API_KEY || !process.env.FIRECRAWL_API_KEY) {
    return res.status(503).json({ message: "Listing sync is not configured" });
  }

  try {
    const now = new Date();
    const day = today();
    const key = runKey(day);
    const expiresAt = new Date(now.getTime() + retentionSeconds * 1000);
    const state = { status: "running", day, attempt: 1, startedAt: now.toISOString() };
    let running = JSON.stringify(state);
    if (!await claim(key, expiresAt, running)) {
      const previousValue = await get(key);
      const previous = previousValue && JSON.parse(previousValue);
      if (previous?.status !== "failed" || previous.attempt !== 1) {
        return res.status(200).json({ status: "already-triggered", day });
      }
      state.attempt = 2;
      running = JSON.stringify(state);
      if (!await replaceIfCurrent(key, previousValue, retentionSeconds, running)) {
        return res.status(200).json({ status: "already-triggered", day });
      }
    }
    res.status(202).json({ status: "accepted", day, attempt: state.attempt });
    const recordResult = (status, details) => replaceIfCurrent(key, running, retentionSeconds,
      JSON.stringify({ ...state, status, finishedAt: new Date().toISOString(), ...details }));
    void runListingsSync({ dryRun: false, save: saveListingBatch })
      .then(async result => {
        const noWrites = result.inserted === 0 && result.updated === 0;
        if (noWrites && (result.failures?.length || result.failedBatches?.length || result.firecrawlQuotaStatus)) {
          const firstFailure = result.failures?.[0];
          const failure = {
            stage: result.firecrawlQuotaStatus ? "firecrawl-quota" : firstFailure?.stage ?? "listing-discovery",
            status: result.firecrawlQuotaStatus ?? firstFailure?.status ?? null,
            code: null,
          };
          await recordResult("failed", { error: failure, result });
          console.error("Listing sync failed", JSON.stringify(failure));
          return;
        }
        await recordResult("completed", { result });
        console.log("Listing sync finished", JSON.stringify(result));
      }, async error => {
        const failure = {
          stage: error.syncStage ?? "sync-setup",
          status: Number.isInteger(error.status) ? error.status : null,
          code: Number.isInteger(error.code) ? error.code : null,
          ...(error.providerReason ? { providerReason: error.providerReason } : {}),
        };
        console.error("Listing sync failed", JSON.stringify(failure));
        await recordResult("failed", { error: failure });
      })
      .catch(() => console.error("Could not persist listing sync result"));
  } catch (error) {
    next(error);
  }
});

module.exports = router;
