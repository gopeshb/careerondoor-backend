const { requestWithRetry } = require("./requestWithRetry");

async function importListings({ backendUrl, token, listings, dryRun, fetchImpl, sleep }) {
  const endpoint = new URL("/api/internal/listings/import", backendUrl);
  if (endpoint.username || endpoint.password ||
      (endpoint.protocol !== "https:" &&
       !(endpoint.protocol === "http:" && ["localhost", "127.0.0.1"].includes(endpoint.hostname)))) {
    throw new Error("LISTINGS_BACKEND_URL must use HTTPS outside localhost and have no credentials");
  }

  const result = { inserted: 0, updated: 0, rejected: [] };
  const failedBatches = [];
  for (let offset = 0; offset < listings.length; offset += 5) {
    const items = listings.slice(offset, offset + 5);
    let response;
    try {
      response = await requestWithRetry(endpoint, {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ listings: items, dryRun }),
      }, { label: "Import API", fetchImpl, sleep, timeoutMs: 30000 });
    } catch (error) {
      if (error.status && error.status < 500 && ![408, 429].includes(error.status)) throw error;
      failedBatches.push({ offset, count: items.length, status: error.status ?? null });
      continue;
    }
    const batch = await response.json().catch(() => null);
    if (!batch || !Number.isSafeInteger(batch.inserted) || batch.inserted < 0 ||
        !Number.isSafeInteger(batch.updated) || batch.updated < 0 ||
        !Array.isArray(batch.rejected) ||
        batch.inserted + batch.updated + batch.rejected.length !== items.length ||
        batch.rejected.some(row => !Number.isSafeInteger(row?.index) || row.index < 0 || row.index >= items.length) ||
        new Set(batch.rejected.map(row => row.index)).size !== batch.rejected.length) {
      failedBatches.push({ offset, count: items.length, status: response.status });
      continue;
    }
    result.inserted += batch.inserted;
    result.updated += batch.updated;
    result.rejected.push(...batch.rejected.map(row => ({ index: row.index + offset })));
  }
  return { ...result, failedBatches };
}

module.exports = { importListings };
