const assert = require("node:assert/strict");
const { test } = require("node:test");
const { canonicalUrl, approvedSource, postingUrl } = require("../config/listing-sources");
const { createFirecrawl } = require("../services/firecrawlListings");
const { extractListing } = require("../services/geminiListing");
const { collectListings: collect } = require("../services/listingSync");
const strategies = require("../config/listing-discovery");
const collectListings = options => collect({
  strategies: { ...strategies, internship: { ...strategies.internship, target: 5 } },
  ...options,
});

const sources = [{ hostname: "example.com", pathPrefix: "/jobs/", company: "Example" }];

test("posting URL validation rejects live search-page examples and keeps individual URLs", () => {
  for (const directory of [
    "https://jobs.apple.com/en-in/search?location=india-INDC",
    "https://www.remoterocketship.com/country/asia/jobs/junior-software-engineer/",
    "https://www.instahyre.com/entry-level-software-engineering-jobs-in-north-india/?page=2",
    "https://in.indeed.com/q-junior-software-engineer-l-hyderabad,-telangana-jobs.html",
    "https://himalayas.app/jobs/countries/india/entry-level-software-developer?page=2",
    "https://apna.co/jobs/junior-software-engineer-jobs",
    "https://wellfound.com/role/l/software-engineer/india",
  ]) assert.equal(postingUrl(directory), null);
  assert.ok(postingUrl("https://jobs.apple.com/en-in/details/200696475"));
  assert.equal(postingUrl("https://in.indeed.com/viewjob?jk=example"), null);
});

test("Gemini reports only a safe permission failure reason", async t => {
  const original = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "fixture";
  t.after(() => {
    if (original === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = original;
  });
  let requests = 0;
  await assert.rejects(extractListing("Example software job in India", {
    fetchImpl: async () => { requests++; return Response.json({ error: { message: "sensitive provider text",
      details: [{ reason: "API_KEY_SERVICE_BLOCKED", metadata: { project: "private-project" } }],
    } }, { status: 403 }); },
  }), error => error.status === 403 && error.providerReason === "API_KEY_SERVICE_BLOCKED" &&
    !String(error).includes("sensitive provider text") && !JSON.stringify(error).includes("private-project"));
  assert.equal(requests, 1);
});

test("Gemini retries a generic 403 and returns the third attempt when it succeeds", async t => {
  const original = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "fixture";
  t.after(() => {
    if (original === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = original;
  });
  let requests = 0;
  const delays = [];
  const result = await extractListing("Example software job in India", {
    sleep: async delay => delays.push(delay),
    fetchImpl: async () => {
      if (++requests < 3) return Response.json({ error: { message: "Permission denied" } }, { status: 403 });
      return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({
        status: "ineligible", type: null, title: null, cities: [], remote: false, requiredSkills: [], preferredSkills: [],
        description: null, deadline: null, deadlineEvidence: null, minExperience: null, duration: null,
      }) }] } }] });
    },
  });
  assert.equal(result.status, "ineligible");
  assert.equal(requests, 3);
  assert.deepEqual(delays, [500, 1000]);
});

test("canonical URLs deduplicate tracking links and reject unapproved paths", () => {
  assert.equal(canonicalUrl("https://example.com/jobs/1?utm_source=x#top").href, "https://example.com/jobs/1");
  assert.equal(approvedSource(new URL("https://example.com/jobs-other/1"), sources), undefined);
  assert.equal(canonicalUrl("http://example.com/jobs/1"), null);
});

test("Firecrawl reserves separate search and scrape credits", async () => {
  const calls = [];
  const client = createFirecrawl({ key: "fixture", dailyBudget: 3, fetchImpl: async url => {
    calls.push(url);
    return Response.json({ success: true, data: { web: [] } });
  } });
  await client.search("job query");
  await client.scrape("https://example.com/jobs/1");
  assert.equal(await client.scrape("https://example.com/jobs/2"), null);
  assert.equal(calls.length, 2);
  assert.equal(client.reservedCredits, 3);
});

test("job and internship strategies share extraction and deduplication", async () => {
  const queries = [];
  const pageReads = [];
  const result = await collectListings({
    sources,
    firecrawl: {
      async search(query) {
        queries.push(query);
        return (query.includes("internships") ? ["intern"] : ["junior", "intern"])
          .map(slug => ({ url: "https://example.com/jobs/" + slug }));
      },
      async scrape() { assert.fail("Direct structured job data should avoid scraping"); },
    },
    fetchImpl: async url => {
      pageReads.push(String(url));
      return new Response(
        '<script type="application/ld+json">' + JSON.stringify({
          "@type": "JobPosting", title: "Software Engineer", description: String(url),
        }) + "</script>", { headers: { "content-type": "text/html" } }
      );
    },
    extract: async (text, { instruction }) => {
      const type = text.includes("/intern") ? "internship" : "job";
      if (type === "internship" && instruction.includes("Reject internships")) return { status: "ineligible" };
      assert.match(instruction, type === "job" ? /Reject internships/ : /explicitly advertised software internships/);
      return { status: "eligible", type, description: "Fixture" };
    },
  });
  assert.equal(queries.length, 5);
  assert.equal(pageReads.length, 2);
  assert.deepEqual(result.listings.map(item => item.type), ["job", "internship"]);
});

test("Gemini gets structured schema and removes unsupported deadline evidence", async () => {
  const original = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "fixture";
  try {
    const result = await extractListing("Official software job text", { fetchImpl: async (url, request) => {
      assert.match(url, /^https:\/\/generativelanguage\.googleapis\.com\//);
      assert.equal(request.headers["x-goog-api-key"], "fixture");
      assert.equal(JSON.parse(request.body).generationConfig.responseMimeType, "application/json");
      return Response.json({ candidates: [{
        finishReason: "STOP", content: { parts: [{ text: JSON.stringify({
          status: "eligible", type: "job", title: "Engineer", cities: [], remote: false,
          company: "Invented Employer", companyEvidence: "Invented Employer is hiring", applicationEvidence: "Invented apply button",
          requiredSkills: [], preferredSkills: [], description: "Verified job", minExperience: null, duration: null, deadline: "2099-01-01", deadlineEvidence: "invented deadline",
        }) }] },
      }] });
    } });
    assert.equal(result.deadline, null);
    assert.equal(result.deadlineEvidence, null);
    assert.equal(result.company, null);
    assert.equal(result.applicationEvidence, null);
  } finally {
    if (original === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = original;
  }
});

test("Gemini retries short temporary failures and stops when quota requires a long wait", async () => {
  const original = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "fixture";
  try {
    const delays = [];
    let requests = 0;
    await assert.rejects(extractListing("Official posting", {
      sleep: async delay => delays.push(delay),
      fetchImpl: async (_url, request) => {
        assert.equal(request.redirect, "error");
        requests++;
        return requests === 1
          ? new Response(null, { status: 503, headers: { "retry-after": "1" } })
          : new Response(null, { status: 429, headers: { "retry-after": "90" } });
      },
    }), { status: 429 });
    assert.equal(requests, 2);
    assert.deepEqual(delays, [1000]);
  } finally {
    if (original === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = original;
  }
});

test("a failed discovery query preserves results from other queries", async () => {
  let requests = 0;
  const result = await collectListings({
    sources,
    firecrawl: {
      async search() {
        if (++requests === 1) throw new Error("discovery temporarily unavailable");
        return [];
      },
    },
  });
  assert.equal(requests, 7);
  assert.deepEqual(result.failures, [{ type: "job", reason: "Discovery request failed" }]);
});

test("bulk import retries the same payload and keeps the token in an HTTPS header", async () => {
  const { importListings } = require("../services/listingImportClient");
  const requests = [];
  const result = await importListings({
    backendUrl: "https://backend.example",
    token: "synthetic-test-token",
    listings: [{ type: "job" }],
    dryRun: true,
    sleep: async () => {},
    fetchImpl: async (url, request) => {
      assert.equal(String(url), "https://backend.example/api/internal/listings/import");
      assert.equal(request.headers.Authorization, "Bearer synthetic-test-token");
      assert.equal(request.redirect, "error");
      requests.push(request.body);
      return requests.length === 1
        ? new Response(null, { status: 503 })
        : Response.json({ inserted: 1, updated: 0, rejected: [] });
    },
  });
  assert.deepEqual(result, { inserted: 1, updated: 0, rejected: [], failedBatches: [] });
  assert.equal(requests.length, 2);
  assert.equal(requests[0], requests[1]);
});

test("bulk import does not retry invalid credentials or send them over remote HTTP", async () => {
  const { importListings } = require("../services/listingImportClient");
  let calls = 0;
  const fixture = {
    token: "synthetic-test-token", listings: [{}], dryRun: true,
    fetchImpl: async () => { calls++; return new Response(null, { status: 401 }); },
  };
  await assert.rejects(importListings({ ...fixture, backendUrl: "http://backend.example" }), /HTTPS/);
  assert.equal(calls, 0);
  await assert.rejects(importListings({ ...fixture, backendUrl: "https://backend.example" }), { status: 401 });
  assert.equal(calls, 1);
});

test("batch service resolves the employer once and keeps five-day expiry insert-only", async t => {
  const Company = require("../models/Company");
  const Job = require("../models/Job");
  const { saveListingBatch } = require("../services/saveListingBatch");
  const lookup = t.mock.method(Company, "findOne", () => ({
    select: () => ({ lean: async () => ({ _id: "company-fixture" }) }),
  }));
  const exists = t.mock.method(Job, "exists", async () => null);
  const update = t.mock.method(Job, "updateOne", async () => ({ upsertedCount: 1 }));
  const now = new Date("2026-12-02T00:00:00Z");
  const listings = [1, 2].map(id => ({
    type: "job", title: "Engineer", company: "Example", description: "Public posting",
    sourceUrl: "https://example.com/jobs/" + id,
    applyUrl: "https://example.com/jobs/" + id,
  }));
  const dryRun = await saveListingBatch({ listings, dryRun: true, sources, now });
  assert.equal(dryRun.inserted, 2);
  assert.equal(exists.mock.callCount(), 2);
  assert.equal(update.mock.callCount(), 0);

  const saved = await saveListingBatch({ listings, dryRun: false, sources, now });
  assert.equal(saved.inserted, 2);
  assert.equal(lookup.mock.callCount(), 2);
  for (const call of update.mock.calls) {
    const [, patch] = call.arguments;
    assert.equal(patch.$set.expiresAt, undefined);
    assert.equal(patch.$setOnInsert.expiresAt.toISOString(), "2026-12-07T00:00:00.000Z");
  }
});

test("a failed import batch does not prevent later batches from reaching the API", async () => {
  const { importListings } = require("../services/listingImportClient");
  const seen = [];
  const result = await importListings({
    backendUrl: "https://backend.example", token: "fixture", dryRun: false,
    listings: Array.from({ length: 6 }, (_, index) => ({ index })),
    sleep: async () => {},
    fetchImpl: async (_url, request) => {
      const { listings } = JSON.parse(request.body);
      seen.push(listings[0].index);
      return listings[0].index === 0
        ? new Response(null, { status: 503 })
        : Response.json({ inserted: 1, updated: 0, rejected: [] });
    },
  });
  assert.deepEqual(seen, [0, 0, 0, 5]);
  assert.equal(result.inserted, 1);
  assert.deepEqual(result.failedBatches, [{ offset: 0, count: 5, status: 503 }]);
});

test("expired structured postings and failed scrape pages never reach Gemini", async () => {
  const result = await collectListings({
    sources,
    firecrawl: {
      async search() {
        return ["expired", "closed", "redirected"].map(id => ({ url: "https://example.com/jobs/" + id }));
      },
      async scrape(url) {
        return {
          markdown: "This page is unavailable",
          metadata: {
            statusCode: url.endsWith("/closed") ? 404 : 200,
            sourceURL: url.endsWith("/closed") ? url : "https://other.example/jobs/redirected",
          },
        };
      },
    },
    fetchImpl: async url => String(url).endsWith("/expired")
      ? new Response('<script type="application/ld+json">' + JSON.stringify({
        "@type": "JobPosting", title: "Engineer", description: "Expired fixture", validThrough: "2000-01-01",
      }) + "</script>", { headers: { "content-type": "text/html" } })
      : new Response(null, { status: 503 }),
    async extract() { assert.fail("Unverified posting must not reach Gemini"); },
  });
  assert.deepEqual(result.listings, []);
  assert.deepEqual(result.failures, []);
});

test("the worker connects discovery, Gemini extraction, and a dry-run import", async () => {
  const { runListingsSync } = require("../scripts/sync-listings");
  const env = {
    FIRECRAWL_API_KEY: "synthetic-search-key", GEMINI_API_KEY: "synthetic-gemini-key",
    LISTINGS_IMPORT_TOKEN: "synthetic-import-token", LISTINGS_BACKEND_URL: "https://backend.example",
  };
  const previous = Object.fromEntries(Object.keys(env).map(name => [name, process.env[name]]));
  Object.assign(process.env, env);
  let imports = 0;
  try {
    const result = await runListingsSync({ sources, fetchImpl: async (input, request) => {
      const url = new URL(input);
      if (url.hostname === "api.firecrawl.dev") {
        const internship = JSON.parse(request.body).query.includes("internships");
        assert.equal(internship, false, "A disabled internship strategy must not search");
        return Response.json({ success: true, data: { web: [{ url: "https://example.com/jobs/" + (internship ? "intern" : "job") }] } });
      }
      if (url.hostname === "example.com") {
        const title = url.pathname.endsWith("/intern") ? "Software Intern" : "Junior Engineer";
        return new Response('<script type="application/ld+json">' + JSON.stringify({
          "@type": "JobPosting", title, description: "Work with JavaScript in India.",
        }) + "</script>", { headers: { "content-type": "text/html" } });
      }
      if (url.hostname === "generativelanguage.googleapis.com") {
        const internship = JSON.parse(request.body).contents[0].parts[0].text.includes("Intern");
        return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({
          status: "eligible", type: internship ? "internship" : "job", title: null, cities: [],
          remote: false, requiredSkills: ["JavaScript"], preferredSkills: [], description: "Work with JavaScript.",
          deadline: null, deadlineEvidence: null, minExperience: null, duration: null,
        }) }] } }] });
      }
      assert.equal(url.hostname, "backend.example");
      assert.equal(request.headers.Authorization, "Bearer synthetic-import-token");
      const body = JSON.parse(request.body);
      assert.equal(body.dryRun, true);
      assert.deepEqual(body.listings.map(row => row.type), ["job"]);
      assert.ok(body.listings.every(row => row.requiredSkills[0] === "JavaScript" && row.deadline === null));
      imports++;
      return Response.json({ inserted: 1, updated: 0, rejected: [] });
    } });
    assert.equal(imports, 1);
    assert.equal(result.inserted, 1);
    assert.equal(result.dryRun, true);
    assert.equal(result.jobsShortfall, 24);
    assert.equal(result.internshipsShortfall, 0);
    assert.equal(result.firecrawlCreditsReserved, 6);
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("discovery searches approved employer pages before spending credits on broad search", async () => {
  const queries = [];
  const result = await collectListings({
    sources,
    firecrawl: {
      async search(query) {
        queries.push(query);
        return [{ url: query.includes("site:example.com/jobs/")
          ? "https://example.com/jobs/official" : "https://aggregator.example/lead" }];
      },
      async scrape() { assert.fail("Official fixture contains structured markup"); },
    },
    fetchImpl: async () => new Response(
      '<script type="application/ld+json">{"@type":"JobPosting","title":"Junior engineer","description":"Entry-level software role"}</script>',
      { headers: { "content-type": "text/html" } },
    ),
    extract: async () => ({ status: "eligible", type: "job", description: "Entry-level software role" }),
  });
  assert.ok(queries.some(query => query.includes("site:example.com/jobs/") && query.includes("junior software")));
  assert.ok(queries.some(query => query.includes("site:example.com/jobs/") && query.includes("internships")));
  assert.ok(queries.every(query => query.includes("site:example.com/jobs/")));
  assert.equal(result.listings[0].sourceUrl, "https://example.com/jobs/official");
});

test("discovery tries the first result from each query before the second result", async () => {
  const scraped = [];
  let jobQuery = 0;
  await collectListings({
    sources,
    firecrawl: {
      async search(query) {
        if (query.includes("internships")) return [];
        const batch = ++jobQuery;
        return [1, 2].map(rank => ({ url: `https://example.com/jobs/${batch}-${rank}` }));
      },
      async scrape(url) {
        scraped.push(new URL(url).pathname.split("/").at(-1));
        return null;
      },
    },
    fetchImpl: async () => new Response("No structured data"),
  });
  assert.deepEqual(scraped, ["1-1", "2-1", "3-1", "1-2", "2-2", "3-2"]);
});

test("Firecrawl quota responses stop requests and preserve the actual reserved credits", async () => {
  let requests = 0;
  const client = createFirecrawl({ key: "fixture", fetchImpl: async () => {
    requests++;
    return new Response(null, { status: 429 });
  } });
  assert.deepEqual(await client.search("fixture"), []);
  assert.equal(await client.scrape("https://example.com/jobs/fixture"), null);
  assert.equal(requests, 1);
  assert.equal(client.reservedCredits, 2);
  assert.equal(client.quotaStatus, 429);
});

test("Firecrawl paces the eleventh request per endpoint without consuming extra credits", async () => {
  let clock = 0;
  const waits = [];
  const client = createFirecrawl({ key: "fixture", now: () => clock,
    sleep: async ms => { waits.push(ms); clock += ms; },
    fetchImpl: async () => Response.json({ success: true, data: {} }),
  });
  for (let i = 0; i < 10; i++) await client.scrape("https://example.com/jobs/fixture");
  await client.search("fixture");
  assert.deepEqual(waits, []);
  await client.scrape("https://example.com/jobs/fixture");
  assert.deepEqual(waits, [60_100]);
  assert.equal(client.reservedCredits, 13);
});

test("a Firecrawl scrape is reused when both searches find the same posting", async () => {
  const url = "https://example.com/jobs/intern";
  let scrapes = 0;
  const result = await collectListings({
    sources,
    firecrawl: {
      async search() { return [{ url }]; },
      async scrape() {
        scrapes++;
        return { metadata: { sourceURL: url, statusCode: 200 }, markdown: "India software internship" };
      },
    },
    fetchImpl: async () => new Response("No structured data"),
    extract: async (_text, { instruction }) => instruction.includes("Reject internships")
      ? { status: "ineligible" }
      : { status: "eligible", type: "internship", title: "Software intern", description: "Fixture" },
  });
  assert.equal(scrapes, 1);
  assert.deepEqual(result.listings.map(item => item.type), ["internship"]);
});

test("a rejected scrape URL does not abort discovery of later postings", async () => {
  const result = await collectListings({
    firecrawl: {
      async search(query) {
        if (query.includes("internships")) return [];
        return [100, 200, 300].map(id => ({ url: `https://jobs.apple.com/en-in/details/${id}` }));
      },
      async scrape(url) {
        if (url.endsWith("/100")) throw Object.assign(new Error("Rejected URL"), { status: 400 });
        if (url.endsWith("/200")) throw Object.assign(new Error("Forbidden URL"), { status: 403 });
        return { metadata: { sourceURL: url, statusCode: 200 }, markdown: "Example is hiring. [Apply here.](/jobs/valid/apply)" };
      },
    },
    extract: async () => ({ status: "eligible", type: "job", company: "Example", title: "Engineer",
      applicationEvidence: "Apply here.", description: "Example fixture" }),
  });
  assert.equal(result.listings.length, 1);
  assert.deepEqual(result.failures, [400, 403].map(status =>
    ({ type: "job", stage: "firecrawl-scrape", source: "jobs.apple.com", status })));
});

test("open discovery can extract directly from a structured posting after scrape credits run out", async () => {
  const url = "https://careers.example.com/jobs/engineer";
  const result = await collectListings({
    firecrawl: {
      remainingCredits: 0,
      async search(query) { return query.includes("internships") ? [] : [{ url }]; },
      async scrape() { assert.fail("No scrape credits should be consumed"); },
    },
    openPageFetch: async address => {
      assert.equal(String(address), url);
      return new Response('<a href="/apply">Apply now</a><script type="application/ld+json">' + JSON.stringify({
        "@type": "JobPosting", title: "Junior engineer", description: "Software development in India",
        hiringOrganization: { name: "Example", sameAs: "https://example.com" },
      }) + "</script>", { headers: { "content-type": "text/html" } });
    },
    extract: async text => {
      assert.match(text, /Apply now/);
      return { status: "eligible", type: "job", company: "Example", applicationEvidence: "Apply now",
        description: "Software development in India" };
    },
  });
  assert.equal(result.listings.length, 1);
  assert.equal(result.listings[0].title, "Junior engineer");
  assert.equal(result.listings[0].applyUrl, url);
});

test("an aggregator with a job schema and an Apply link cannot publish an employer's job", async () => {
  const result = await collectListings({
    firecrawl: {
      async search(query) {
        return query.includes("internships") ? [] : [{ url: "https://aggregator.example/jobs/engineer" }];
      },
      async scrape() { assert.fail("No credits should be spent on an unverified host"); },
    },
    openPageFetch: async () => new Response('<a href="/jobs/engineer/apply">Apply now</a>' +
      '<script type="application/ld+json">{"@type":"JobPosting","title":"Junior Engineer",' +
      '"description":"Entry-level software role","hiringOrganization":{"name":"Example",' +
      '"sameAs":"https://employer.example"}}</script>', { headers: { "content-type": "text/html" } }),
    extract: async () => assert.fail("Do not send aggregator pages to Gemini"),
  });
  assert.equal(result.listings.length, 0);
  assert.equal(result.skipped.unverified, 1);
});

test("open discovery can use an individual HTML job page without structured metadata", async () => {
  const url = "https://jobs.apple.com/en-in/details/300";
  const result = await collectListings({
    firecrawl: {
      remainingCredits: 0,
      async search(query) { return query.includes("internships") ? [] : [{ url }]; },
      async scrape() { assert.fail("No scrape credits should be consumed"); },
    },
    openPageFetch: async () => new Response(`<main><h1>Junior Engineer</h1><h2>Responsibilities</h2><p>${
      "Build software for the India team at Example. ".repeat(8)
    }</p><a href="/apply">Apply now</a><script>ignore this script</script></main>`, {
      headers: { "content-type": "text/html" },
    }),
    extract: async text => {
      assert.match(text, /Responsibilities/);
      assert.doesNotMatch(text, /ignore this script/);
      return { status: "eligible", type: "job", title: "Junior Engineer", company: "Example",
        applicationEvidence: "Apply now", description: "Build software in India" };
    },
  });
  assert.equal(result.listings.length, 1);
});

test("the sync route records failure, allows one retry, and exposes the final result", async t => {
  const express = require("express");
  const stateStore = require("../config/auth-store");
  const worker = require("../services/runListingsSync");
  const handlers = {};
  const env = { SYNC_TRIGGER_TOKEN: "fixture-token-".repeat(4), GEMINI_API_KEY: "fixture", FIRECRAWL_API_KEY: "fixture" };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const routePath = require.resolve("../routes/listingSyncRoutes");
  t.after(() => {
    delete require.cache[routePath];
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  t.mock.method(express, "Router", () => Object.fromEntries(["use", "get", "post"].map(method =>
    [method, (...args) => { handlers[method] = args.at(-1); }])));
  let state;
  let attempts = 0;
  t.mock.method(stateStore, "claim", async (_key, _expiry, value) => {
    if (state) return false;
    state = value;
    return true;
  });
  t.mock.method(stateStore, "get", async () => state);
  t.mock.method(stateStore, "replaceIfCurrent", async (_key, current, _duration, value) => {
    if (state !== current) return false;
    state = value;
    return true;
  });
  t.mock.method(worker, "runListingsSync", async () => {
    if (++attempts === 1) throw Object.assign(new Error("fixture"), { syncStage: "firecrawl-search", status: 401 });
    return { inserted: 1 };
  });
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "error", () => {});
  require(routePath);
  async function request(method, token = env.SYNC_TRIGGER_TOKEN) {
    const response = { code: 200 };
    const res = { set() {}, status(code) { response.code = code; return this; }, json(body) { response.body = body; } };
    const req = { query: {}, get: () => "Bearer " + token };
    let authorized = false;
    handlers.use(req, res, () => { authorized = true; });
    if (authorized) await handlers[method](req, res, error => { throw error; });
    return response;
  }
  assert.equal((await request("get", "invalid")).code, 401);
  assert.equal((await request("post")).code, 202);
  assert.equal((await request("get")).body.error.stage, "firecrawl-search");
  const retries = await Promise.all([request("post"), request("post")]);
  assert.deepEqual(retries.map(reply => reply.code).sort(), [200, 202]);
  assert.equal((await request("get")).body.result.inserted, 1);
  assert.equal((await request("post")).body.status, "already-triggered");
  assert.equal(attempts, 2);
});
