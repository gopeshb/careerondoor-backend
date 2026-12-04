const { canonicalUrl, postingUrl, approvedSource, recognizedJobDetail } = require("../config/listing-sources");
const profiles = require("../config/listing-discovery");
const { extractListing } = require("./geminiListing");

const applyLabel = /^(?:apply(?:\s+(?:now|here|for\s+this\s+(?:job|role|position)))?|submit\s+(?:your\s+)?(?:cv|resume)|i['’]m interested)[.!]?$/i;

function findApplyLink(text, page, pattern) {
  const links = new Set();
  for (const [, label, href] of text.matchAll(pattern)) {
    if (!applyLabel.test(label.trim()) || href.startsWith("#")) continue;
    try {
      const link = postingUrl(new URL(href.replace(/&amp;/gi, "&"), page).href);
      if (link && link.hostname === page.hostname) links.add(link.href);
    } catch { /* Ignore malformed application links. */ }
  }
  return links.size === 1 ? links.values().next().value : null;
}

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
    const applyUrl = findApplyLink(html, url, /(?=<a\b[^>]*>\s*([^<]+)\s*<\/a>)<a\b[^>]*\shref\s*=\s*["']([^"']+)["'][^>]*>/gi);
    const apply = /<(?:a|button)\b[^>]*>\s*(Apply(?: now| here| for this (?:job|role|position))?|Submit (?:your )?(?:CV|resume))\s*<\//i.exec(html)?.[1];
    const postings = [];
    for (const [, raw] of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
      let data;
      try { data = JSON.parse(raw); } catch { continue; }
      const entries = Array.isArray(data) ? data : Array.isArray(data?.["@graph"]) ? data["@graph"] : [data];
      postings.push(...entries.filter(item => item?.["@type"] === "JobPosting"));
    }
    if (postings.length > 1) return { directory: true };
    for (const posting of postings) {
      if (typeof posting?.title === "string" && typeof posting.description === "string") {
        const validThrough = typeof posting.validThrough === "string" ? posting.validThrough : "";
        // A date-only value remains valid through the stated day in India.
        const expires = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(validThrough)
          ? validThrough + "T23:59:59.999+05:30" : validThrough);
        if (Number.isFinite(expires) && expires <= Date.now()) return { closed: true };
        return {
          title: posting.title, applyUrl, employer: posting.hiringOrganization?.name,
          employerOwnsPage: [posting.hiringOrganization?.url, posting.hiringOrganization?.sameAs].some(value => {
            const company = canonicalUrl(value);
            if (!company) return false;
            const host = company.hostname.replace(/^www\./, "");
            return url.hostname === host || url.hostname.endsWith("." + host);
          }),
          text: [posting.title, apply, JSON.stringify(posting)].filter(Boolean).join("\n").slice(0, 24000),
        };
      }
    }
    const main = /<(main|article)\b[^>]*>([\s\S]*?)<\/\1>/i.exec(html)?.[2];
    if (apply && main && /<h1\b/i.test(main)) {
      const content = main.replace(/<(script|style|template|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
        .replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ").replace(/\s+/g, " ").trim();
      if (content.length >= 300 && /(?:responsibilities|qualifications|job description|what you.ll do)/i.test(content)) {
        return { applyUrl, text: (apply + "\n" + content).slice(0, 12000) };
      }
    }
  } catch { /* Use the bounded Firecrawl fallback. */ }
  return null;
}

async function* readCandidates(candidates, sources, readPage, openPageFetch) {
  const pageConcurrency = 4;
  for (let offset = 0; offset < candidates.length; offset += pageConcurrency) {
    const pages = await Promise.all(candidates.slice(offset, offset + pageConcurrency).map(async candidate => {
      const url = postingUrl(candidate?.url);
      const source = url && approvedSource(url, sources);
      const direct = source || (url && openPageFetch && !sources.length) ? await readPage(url) : null;
      return { url, source, direct: source || direct?.closed || direct?.directory ||
        (direct?.applyUrl && (direct.employerOwnsPage || recognizedJobDetail(url))) ? direct : null };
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

async function collectListings({ firecrawl, sources = [], fetchImpl = fetch, extract = extractListing, openPageFetch,
  strategies = profiles }) {
  const listings = [];
  const publishedUrls = new Set();
  const failures = [];
  const skipped = { unapproved: 0, duplicates: 0, unreadable: 0, scrapeBudget: 0, closed: 0, ineligible: 0, unverified: 0, wrongType: 0 };
  const batches = [];
  const officialPages = new Map();
  const scrapedPages = new Map();
  function readPage(url) {
    if (!officialPages.has(url.href)) officialPages.set(url.href, readOfficialPage(url, openPageFetch ?? fetchImpl));
    return officialPages.get(url.href);
  }
  async function scrapePage(url) {
    if (scrapedPages.has(url)) return scrapedPages.get(url);
    const page = await firecrawl.scrape(url);
    const status = page?.metadata?.statusCode;
    if ((status >= 200 && status < 300) || status === 404 || status === 410) {
      scrapedPages.set(url, page);
    }
    return page;
  }
  const sites = [...new Set(sources.map(source => "site:" + source.hostname + source.pathPrefix))];
  for (const [type, strategy] of Object.entries(strategies)) {
    if (strategy.target === 0) continue;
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
    for (const query of strategy.searchQueries(sites)) {
      await discover(query);
    }
    const hasApprovedCandidate = results.flat().some(candidate => {
      const url = postingUrl(candidate?.url);
      return url && approvedSource(url, sources);
    });
    if (!hasApprovedCandidate && sites.length) {
      await discover(strategy.fallbackQuery);
    }
    batches.push({ type, strategy, candidates: interleaveSearchResults(results) });
  }

  for (const { type, strategy, candidates } of batches) {
    const seen = new Set();
    let accepted = 0;
    for await (const { url, source, direct } of readCandidates(candidates, sources, readPage, openPageFetch)) {
      if (accepted >= strategy.target) break;
      if (!url || (sources.length && !source)) { skipped.unapproved++; continue; }
      if (seen.has(url.href) || publishedUrls.has(url.href)) { skipped.duplicates++; continue; }
      seen.add(url.href);
      let stage = "firecrawl-scrape";
      try {
        if (direct?.closed) { skipped.closed++; continue; }
        if (direct?.directory) { skipped.unapproved++; continue; }
        if (!source && !direct && !recognizedJobDetail(url)) { skipped.unverified++; continue; }
        if (!direct && !scrapedPages.has(url.href) && !firecrawl.quotaStatus &&
            !strategy.canScrape(firecrawl.remainingCredits)) {
          skipped.scrapeBudget++;
          continue;
        }
        const fallback = direct ? null : await scrapePage(url.href);
        if (!direct && (!fallback ||
            !Number.isInteger(fallback.metadata?.statusCode) ||
            fallback.metadata.statusCode < 200 || fallback.metadata.statusCode >= 300)) {
          if ([404, 410].includes(fallback?.metadata?.statusCode)) skipped.closed++;
          else skipped.unreadable++;
          continue;
        }
        const finalUrl = postingUrl(direct ? url.href : fallback.metadata.sourceURL);
        if (!finalUrl || (source ? approvedSource(finalUrl, sources) !== source :
          finalUrl.hostname !== url.hostname || (!direct?.employerOwnsPage && !recognizedJobDetail(finalUrl)))) {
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
        const applyUrl = direct?.applyUrl ?? (!direct && findApplyLink(body, finalUrl, /\[([^\]\n]{1,120})\]\(([^\s)]+)\)/g));
        if (!source && !applyUrl) { skipped.unverified++; continue; }
        stage = "gemini-extraction";
        const data = await extract(body.slice(0, 24000), { fetchImpl, instruction: strategy.instruction });
        if (data.status !== "eligible") {
          const reason = ["closed", "ineligible", "unverified"].includes(data.status) ? data.status : "unverified";
          skipped[reason]++;
          continue;
        }
        if (!strategy.accepts(data)) { skipped.wrongType++; continue; }
        const company = source?.company ?? direct?.employer ?? data.company;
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
        if (error.status === 401 ||
            (stage === "gemini-extraction" && [400, 403, 404].includes(error.status))) {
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
