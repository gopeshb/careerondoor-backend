const { createFirecrawl } = require("./firecrawlListings");
const { collectListings } = require("./listingSync");
const { importListings } = require("./listingImportClient");
const { fetchPublicListingPage } = require("./fetchPublicListingPage");
const profiles = require("../config/listing-discovery");
const nativeFetch = fetch;

async function runListingsSync({ dryRun = true, fetchImpl = fetch, save, sources = [] } = {}) {
  const { FIRECRAWL_API_KEY, GEMINI_API_KEY, LISTINGS_IMPORT_TOKEN, LISTINGS_BACKEND_URL } = process.env;
  if (!FIRECRAWL_API_KEY || !GEMINI_API_KEY || (!save && (!LISTINGS_IMPORT_TOKEN || !LISTINGS_BACKEND_URL))) {
    throw new Error("Listing sync configuration is incomplete");
  }
  const firecrawl = createFirecrawl({ key: FIRECRAWL_API_KEY, fetchImpl });
  const { listings, failures, skipped } = await collectListings({
    firecrawl, sources, fetchImpl, openPageFetch: fetchImpl === nativeFetch ? fetchPublicListingPage : undefined,
  });
  const jobs = listings.filter(listing => listing.type === "job").length;
  const internships = listings.length - jobs;
  let result;
  try {
    result = save
      ? { ...await save({ listings, dryRun, sources }), failedBatches: [] }
      : await importListings({
        backendUrl: LISTINGS_BACKEND_URL, token: LISTINGS_IMPORT_TOKEN, listings, dryRun, fetchImpl,
      });
  } catch (error) {
    error.syncStage = save ? "mongodb-save" : "bulk-import";
    throw error;
  }
  return {
    ...result, dryRun, jobs, internships,
    jobsShortfall: profiles.job.target - jobs, internshipsShortfall: profiles.internship.target - internships,
    failures, skipped,
    firecrawlCreditsReserved: firecrawl.reservedCredits,
    firecrawlQuotaStatus: firecrawl.quotaStatus,
  };
}

module.exports = { runListingsSync };
