const express = require("express");
const { createHash, timingSafeEqual } = require("node:crypto");
const { saveListingBatch } = require("../services/saveListingBatch");

const router = express.Router();
const digest = value => createHash("sha256").update(value).digest();

function authorize(req, res, next) {
  res.set("Cache-Control", "private, no-store");
  const secret = process.env.LISTINGS_IMPORT_TOKEN;
  if (!secret || secret.length < 32) return res.status(503).json({ message: "Listing imports are disabled" });
  const supplied = req.get("Authorization") || "";
  if (!timingSafeEqual(digest(supplied), digest("Bearer " + secret))) {
    return res.status(401).json({ message: "Invalid import token" });
  }
  next();
}

router.post("/", authorize, async (req, res, next) => {
  const { listings, dryRun = false } = req.body || {};
  if (!Array.isArray(listings) || listings.length < 1 || listings.length > 30 || typeof dryRun !== "boolean") {
    return res.status(400).json({ message: "Send 1 to 30 listings and an optional boolean dryRun" });
  }

  try {
    res.json(await saveListingBatch({ listings, dryRun }));
  } catch (error) {
    next(error);
  }
});

module.exports = router;
