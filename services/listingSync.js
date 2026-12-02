const { canonicalUrl, approvedSource } = require("../config/listing-sources");
const profiles = require("../config/listing-discovery");
const { extractListing } = require("./geminiListing");

async function readOfficialPage(url, fetchImpl) {
  try {
    const response = await fetchImpl(url, { redirect: "error", signal: AbortSignal.timeout(10000) });
    if (response.status === 404 || response.status === 410) return { closed: true };
    if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) return null;
    const stream = response.body?.getReader();
    if (!stream) return null;
    const chunks = [];
    let size = 0;
    try {
      while (true) {
        const { value, done } = await stream.read();
        if (done) break;
        size += value.byteLength;
        if (size > 1_000_000) return null;
        chunks.push(Buffer.from(value));
      }
    } finally {
      await stream.cancel().catch(() => {});
    }
    const html = Buffer.concat(chunks).toString("utf8");
    const postings = [...html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
    for (const [, raw] of postings) {
      let data;
      try { data = JSON.parse(raw); } catch { continue; }
      const entries = Array.isArray(data) ? data : data?.["@graph"] ?? [data];
      const posting = entries.find(item => item?.["@type"] === "JobPosting");
      if (typeof posting?.title === "string" && typeof posting.description === "string") {
        const validThrough = typeof posting.validThrough === "string" ? posting.validThrough : "";
        // A date-only value remains valid through the stated day in India.
        const expires = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(validThrough)
          ? validThrough + "T23:59:59.999+05:30" : validThrough);
        if (Number.isFinite(expires) && expires <= Date.now()) return { closed: true };
        return {
          title: posting.title,
          text: [posting.title, JSON.stringify(posting)].join("\n").slice(0, 24000),
        };
      }
    }
  } catch { /* Use the bounded Firecrawl fallback. */ }
  return null;
}

async function* readCandidates(candidates, sources, readPage) {
  const pageConcurrency = 4;
  for (let offset = 0; offset < candidates.length; offset += pageConcurrency) {
    const pages = await Promise.all(candidates.slice(offset, offset + pageConcurrency).map(async candidate => {
      const url = canonicalUrl(candidate?.url);
      const source = url && approvedSource(url, sources);
      return { url, source, direct: source ? await readPage(url) : null };
    }));
    yield* pages;
  }
}

function interleaveSearchResults(results) {
  const depth = Math.max(0, ...results.map(group => group.length));
  return Array.from({ length: depth }, (_, rank) =>
    results.flatMap(group => rank < group.length ? [group[rank]] : [])
  ).flat();
}

async function collectListings({ firecrawl, sources = [], fetchImpl = fetch, extract = extractListing }) {
  const listings = [];
  const publishedUrls = new Set();
  const failures = [];
  const skipped = { unapproved: 0, duplicates: 0, unreadable: 0, closed: 0, ineligible: 0, unverified: 0, wrongType: 0 };
  const batches = [];
  const officialPages = new Map();
  const scrapedPages = new Map();
  function readPage(url) {
    if (!officialPages.has(url.href)) officialPages.set(url.href, readOfficialPage(url, fetchImpl));
    return officialPages.get(url.href);
  }
  async function scrapePage(url, type) {
    if (scrapedPages.has(url)) return scrapedPages.get(url);
    // Preserve part of the shared scrape allowance for the internship run.
    if (type === "job" && firecrawl.reservedCredits >= 23) return null;
    const page = await firecrawl.scrape(url);
    const status = page?.metadata?.statusCode;
    if ((status >= 200 && status < 300) || status === 404 || status === 410) {
      scrapedPages.set(url, page);
    }
    return page;
  }
  const sites = [...new Set(sources.map(source => "site:" + source.hostname + source.pathPrefix))];
  for (const [type, profile] of Object.entries(profiles)) {
    const results = [];
    async function discover(query) {
      try {
        results.push(await firecrawl.search(query));
      } catch (error) {
        if ([401, 403].includes(error.status)) {
          error.syncStage = "firecrawl-search";
          throw error;
        }
        failures.push({ type, reason: "Discovery request failed" });
      }
    }
    for (const [index, focus] of profile.focuses.entries()) {
      const start = sites.length ? (index * 5) % sites.length : 0;
      const group = sites.concat(sites).slice(start, start + Math.min(5, sites.length));
      const scope = group.length > 1 ? "(" + group.join(" OR ") + ")" : group[0];
      await discover([scope, profile.query, focus, !scope && "official employer careers application"].filter(Boolean).join(" "));
    }
    const hasApprovedCandidate = results.flat().some(candidate => {
      const url = canonicalUrl(candidate?.url);
      return url && approvedSource(url, sources);
    });
    if (!hasApprovedCandidate && sites.length) {
      await discover(profile.query + " India");
    }
    batches.push({ type, profile, candidates: interleaveSearchResults(results) });
  }

  for (const { type, profile, candidates } of batches) {
    const seen = new Set();
    let accepted = 0;
    for await (const { url, source, direct } of readCandidates(candidates, sources, readPage)) {
      if (accepted >= profile.target) break;
      if (!url || (sources.length && !source)) { skipped.unapproved++; continue; }
      if (seen.has(url.href) || publishedUrls.has(url.href)) { skipped.duplicates++; continue; }
      seen.add(url.href);
      let stage = "firecrawl-scrape";
      try {
        if (direct?.closed) { skipped.closed++; continue; }
        const fallback = direct ? null : await scrapePage(url.href, type);
        if (!direct && (!fallback ||
            !Number.isInteger(fallback.metadata?.statusCode) ||
            fallback.metadata.statusCode < 200 || fallback.metadata.statusCode >= 300)) {
          if ([404, 410].includes(fallback?.metadata?.statusCode)) skipped.closed++;
          else skipped.unreadable++;
          continue;
        }
        const finalUrl = canonicalUrl(direct ? url.href : fallback.metadata.sourceURL);
        if (!finalUrl || (source ? approvedSource(finalUrl, sources) !== source : finalUrl.hostname !== url.hostname)) {
          skipped.unapproved++;
          continue;
        }
        if (publishedUrls.has(finalUrl.href) || (finalUrl.href !== url.href && seen.has(finalUrl.href))) {
          skipped.duplicates++;
          continue;
        }
        seen.add(finalUrl.href);
        const body = direct?.text ?? fallback?.markdown;
        const title = direct?.title;
        if (typeof body !== "string" || !body.trim()) continue;
        stage = "gemini-extraction";
        const data = await extract(body.slice(0, 24000), { fetchImpl, instruction: profile.instruction });
        if (data.status !== "eligible") {
          const reason = ["closed", "ineligible", "unverified"].includes(data.status) ? data.status : "unverified";
          skipped[reason]++;
          continue;
        }
        if (data.type !== type) { skipped.wrongType++; continue; }
        const company = source?.company ?? data.company;
        if (!company || (!source && !data.applicationEvidence) || !data.description || !(title || data.title)) {
          skipped.unverified++;
          continue;
        }
        listings.push({
          ...data, title: title || data.title, company,
          sourceUrl: finalUrl.href, applyUrl: finalUrl.href,
        });
        publishedUrls.add(finalUrl.href);
        accepted++;
      } catch (error) {
        if ([401, 403].includes(error.status) ||
            (stage === "gemini-extraction" && [400, 404].includes(error.status))) {
          error.syncStage = stage;
          throw error;
        }
        if (stage === "gemini-extraction" && error.status === 429) {
          failures.push({ type, reason: "Gemini quota reached" });
          return { listings, failures, skipped };
        }
        failures.push({ type, stage, source: url.hostname, status: error.status ?? null });
      }
    }
  }
  return { listings, failures, skipped };
}

module.exports = { collectListings };
