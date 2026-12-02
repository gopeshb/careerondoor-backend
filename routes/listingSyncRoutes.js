const express = require("express");
const { createHash, timingSafeEqual } = require("node:crypto");
const { claim } = require("../config/auth-store");
const { runListingsSync } = require("../services/runListingsSync");
const { saveListingBatch } = require("../services/saveListingBatch");

const router = express.Router();
const digest = value => createHash("sha256").update(value).digest();

router.post("/", async (req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  const token = process.env.SYNC_TRIGGER_TOKEN;
  if (!token || token.length < 32) return res.status(503).json({ message: "Listing sync is disabled" });
  if (!timingSafeEqual(digest(req.get("Authorization") || ""), digest("Bearer " + token))) {
    return res.status(401).json({ message: "Invalid sync token" });
  }
  if (!process.env.GEMINI_API_KEY || !process.env.FIRECRAWL_API_KEY) {
    return res.status(503).json({ message: "Listing sync is not configured" });
  }

  try {
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    const expiresAt = new Date(now.getTime() + 48 * 60 * 60 * 1000);
    if (!await claim("listings-sync:" + day, expiresAt)) {
      return res.status(200).json({ status: "already-triggered" });
    }
    res.status(202).json({ status: "accepted" });
    void runListingsSync({ dryRun: false, save: saveListingBatch })
      .then(result => console.log("Listing sync finished", JSON.stringify(result)))
      .catch(error => console.error("Listing sync failed", JSON.stringify({
        stage: error.syncStage ?? "sync-setup",
        status: Number.isInteger(error.status) ? error.status : null,
        code: Number.isInteger(error.code) ? error.code : null,
      })));
  } catch (error) {
    next(error);
  }
});

module.exports = router;
