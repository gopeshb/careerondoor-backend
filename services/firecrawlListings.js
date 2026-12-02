function createFirecrawl({ key, fetchImpl = fetch, dailyBudget = 30, now = Date.now,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  let reserved = 0;
  let quotaStatus = null;
  const requestTimes = new Map();
  const minute = 60_000;
  const requestsPerMinute = 10;
  async function request(endpoint, payload, credits) {
    if (quotaStatus || reserved + credits > dailyBudget) return null;
    reserved += credits;
    if (!requestTimes.has(endpoint)) requestTimes.set(endpoint, []);
    const recent = requestTimes.get(endpoint);
    if (recent.length === requestsPerMinute) {
      const delay = minute - (now() - recent.shift());
      if (delay >= 0) await sleep(delay + 100);
    }
    recent.push(now());
    const response = await fetchImpl("https://api.firecrawl.dev/v2/" + endpoint, {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(30000),
    });
    if (response.status === 402 || response.status === 429) {
      quotaStatus = response.status;
      return null;
    }
    if (!response.ok) {
      const error = new Error("Firecrawl " + endpoint + " failed: HTTP " + response.status);
      error.status = response.status;
      throw error;
    }
    const result = await response.json();
    if (!result.success) throw new Error("Firecrawl " + endpoint + " was unsuccessful");
    return result.data;
  }
  return {
    async search(query) {
      const data = await request("search", { query, limit: 10, sources: ["web"] }, 2);
      return Array.isArray(data?.web) ? data.web : [];
    },
    async scrape(url) {
      return request("scrape", { url, formats: ["markdown"], onlyMainContent: true }, 1);
    },
    get reservedCredits() { return reserved; },
    get remainingCredits() { return dailyBudget - reserved; },
    get quotaStatus() { return quotaStatus; },
  };
}

module.exports = { createFirecrawl };
