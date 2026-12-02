# careerondoor-backend

The listing queries require MongoDB 5.0 or later. The backend reads MongoDB
and JWT configuration from `MONGO_URL` and
`JWT_SECRET`. OTP and password-reset email use `EMAIL_USER` and `EMAIL_PASS`.
The default transport is Gmail SMTP. To use another SMTP provider, set
`SMTP_HOST` and `SMTP_PORT` (defaults to 587 when a custom host is set).
Port 465 uses TLS from connection start.

If Express is behind a reverse proxy, set `TRUST_PROXY` to the trusted proxy
address or subnet so authentication rate limits use the correct client IP.
The last trusted proxy must replace incoming forwarding headers.

Run the MongoDB authentication and listings integration check with
`node tests/auth-store.integration.cjs` from this directory using a test
MongoDB deployment in `TEST_MONGO_URL`. The check creates and removes an
isolated database and intercepts outgoing mail.

## Automated imports

### Local preview

From the backend directory, run `node scripts/demo-listings.js` to preview a
sample job and internship. Set `LISTINGS_DEMO_PORT` if port 3037 is in use.
To preview real listings, configure `FIRECRAWL_API_KEY` and `GEMINI_API_KEY`
in `backend/.env`, then run
`node scripts/demo-listings.js --live`. Both modes use `MONGO_URL` with a new
temporary database, generate an import token for the loopback API, and remove
the temporary database on normal shutdown. Live mode consumes provider quota.

### Worker and bulk API

The backend import endpoint accepts a bearer-token-authenticated batch of 1 to
30 listings. Set `LISTINGS_IMPORT_TOKEN` only for clients that call this bulk
endpoint directly. The sync searches across employers and screens individual
postings for an active application and evidence naming the hiring company.
An employer can be added by the import if it is missing from the database.
New employer records do not receive the site's verified company status.

Set `FIRECRAWL_API_KEY` and `GEMINI_API_KEY` in the backend environment.
Use Free plans with paid overages disabled. Jobs and
internships have separate search queries and eligibility instructions in
`config/listing-discovery.js`. The current target is 25 jobs and 0 internships.
The worker uses its 30-credit Firecrawl allowance for jobs. Repeated
manual runs also consume quota. At one run per day that reserves up to 930
credits in a 31-day month, within the [Firecrawl Free plan's monthly credit
allowance](https://www.firecrawl.dev/pricing). Provider rate limits and the
number of eligible listings can still reduce the yield. The service never
uses MongoDB credentials from the worker.

To use the standalone CLI, also set `LISTINGS_BACKEND_URL` and
`LISTINGS_IMPORT_TOKEN`. Run `node scripts/sync-listings.js` for a dry run or
add `--publish` to write. The request is `POST /api/internal/listings/import`
with `Authorization: Bearer ...` and JSON `{ listings, dryRun }`.
Each listing includes `type`, `title`, `company`, `sourceUrl`, `applyUrl`,
`description` and optional `deadline` (YYYY-MM-DD), `requiredSkills`,
`preferredSkills`, `cities`, `remote`, `minExperience` and `duration`.
Records with an employer deadline use that deadline. Otherwise, public
visibility ends five days after first import without restarting on retries.

The scheduler sends `POST /api/internal/listings/sync` over HTTPS with
`Authorization: Bearer ...`. Set `SYNC_TRIGGER_TOKEN` to the same random
value of at least 32 characters in the backend and the scheduler. The API
returns `202` when it starts the run and suppresses repeat triggers for the
same UTC day. Check backend logs for the import result. A backend restart can
interrupt an accepted run.

For GitHub Actions, configure `LISTINGS_SYNC_URL` as a repository secret with
the full HTTPS endpoint, and `SYNC_TRIGGER_TOKEN` as the bearer token. Set
`LISTINGS_SYNC_ENABLED=true` to enable the daily trigger at 06:17 IST and
manual triggers on the default branch. Both triggers can publish listings.

### Secret setup and Gemini smoke test

Create a key in [Google AI Studio](https://aistudio.google.com/api-keys) and
put it in the ignored backend `.env` as `GEMINI_API_KEY`. Use a Free Tier
project for this pipeline. Create the Firecrawl key in its
[API key dashboard](https://www.firecrawl.dev/app/api-keys) and put it in the
same `.env` as `FIRECRAWL_API_KEY`. The app's
workspace is under OneDrive, so check your local sync policy before keeping a
long-lived key in this copy. In production, store the provider keys as
backend service secrets in Koyeb. Keep the provider keys out of the frontend
and its build environment.

From the backend directory, run `node scripts/check-gemini.js` to test a
synthetic posting with the real Gemini API. This check does not call
Firecrawl or the CareerOnDoor write endpoint and only prints a pass/fail
summary. The full worker without `--publish` validates an import without
writing listings.
