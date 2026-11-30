# Handover - Nexus Generator Hire Booking Calendar

> **Status: LIVE.** The board reads real won hire/outage deals from the Nexy CRM "Hire Operations" feed and renders them across all views. Pipedrive has been retired as the data source. See README.md for full architecture and field-mapping detail. This file is the short orientation for the next person.

## Links

- Live app: https://nexus-hire-booking-calendar.vercel.app/
- Repo: https://github.com/Nexus-Energy393/nexus-hire-booking-calendar
- Hosting: Vercel (project "nexus-hire-booking-calendar"). Auto-deploys on every push to `main`.
- Source of truth: Nexy CRM (https://nexus-crm-gilt.vercel.app), feed at `/api/hire/calendar`.

## What it is

A read-only operational booking board. **The Nexy CRM is the single source of truth**: won deals in the HIRE pipeline become bookings on the calendar. The app never creates or edits CRM deals. Pipedrive, Booqable and the Google "Rental Calendar" are **not** used as data sources.

## How it is built (no Next.js, no database for bookings)

- Static front-end: `index.html`, `app.js`, `styles.css`, `config.js` (sets `window.NEXUS_CONFIG.apiBase = '/api'` and `crmBase`).
- Vercel zero-config serverless function `api/bookings.js` = **GET /api/bookings**: fetches the CRM Hire Operations feed (`HIRE_FEED_URL`), passes the bookings through with a short in-memory cache (`?refresh=1` to bypass), and reconciles fleet allocation dates. The deal->booking shaping happens on the CRM side (`src/lib/hire-calendar.ts` in the nexus-crm repo).
- If `/api/bookings` is empty/unreachable the UI falls back to `sample-data.js` so the screen is never blank.

## Deal identity (important)

Each booking keeps a numeric `pipedriveDealId` = the deal's **preserved Pipedrive id** (deals were imported into the CRM with their original id), so existing fleet allocations, notes and job sheets keyed on that numeric id keep matching. The feed also sends `crmDealId` + `crmUrl` for the deep link into Nexy. Deals created natively in Nexy (no Pipedrive id) carry their CRM cuid instead; they render and deep-link fine, and full fleet-DB allocation for them is a follow-up (the fleet tables still key on a numeric id).

## Views

Calendar (month / office screen), List (current + upcoming only), 2 Week (this + next week, fixed even rows), Week, Day, Missing Info (deals lacking dates/equipment), Sync Status (mode + source + counts).

## Environment variables (Vercel)

- `HIRE_FEED_URL` - the CRM Hire Operations feed. Default `https://nexus-crm-gilt.vercel.app/api/hire/calendar`.
- `HIRE_FEED_TOKEN` - optional. Only if the CRM has `HIRE_FEED_TOKEN` set; use the SAME value here.
- `BOOKINGS_CACHE_SECONDS` - feed cache window (default 60).
- `DATABASE_URL` + `FLEET_ADMIN_TOKEN` - the fleet-resourcing layer (unchanged; see README section 11).

## Security notes

- No secrets are committed to this public repo. Tokens live only in Vercel env vars.
- The CRM feed is read-only and can be locked down with `HIRE_FEED_TOKEN` on both sides.

## Auto On-Hire (driven by Nexy)

- Every 15 minutes Nexy's `/api/cron/auto-onhire` puts each generator booked to a won hire job on hire on its start day (Melbourne). It writes the departure here through `POST /api/jobsheet?action=engine-hours` with `recorded_by = "Auto On-Hire"`: hours out = the unit's last return reading (this board's Off Hire hours in, or Nexy's, whichever is later), fuel out = 100%.
- The jobsheet shows those rows with an **Auto** badge and a note. Typing over the figures and saving replaces them (here and, through the usual mirror, in Nexy). "Save all" deliberately skips an Auto row nobody changed, so the badge stays honest. The constant `AUTO_ONHIRE_BY` in `fleet.js` must match Nexy's `src/lib/hire/auto-onhire-rules.ts`.
- The Off Hire page tells Nexy as soon as a unit is returned (`lib/nexy-returns.js` -> Nexy `POST /api/hire/returns`, which runs the same return sweep as the cron), so Nexy shows the return straight away. If Nexy does not answer, the 15-minute sweep still picks it up and the form says so.
- A job flagged `conflict` because of a hire only Nexy could see is re-checked after every off-hire and on every bookings sync, and goes back to `allocated` once Nexy says the unit is free. It is only cleared on a clear answer from Nexy, never on silence.
- Browser test: `node test/e2e/auto-onhire.e2e.js` (needs Playwright).

## Job Control (27 Nov 2026)

The jobsheet's header is now Job Control. It reads the job and says what to do next; Claude proposes allocations and a person approves each one.

- `job-brain.js` (browser and Node, pure): the headline ("8 x 60 kVA, 2 own, 6 cross-hired"), one list of checks with the action that clears each, the next step, and the calendar row count. It reads `computeJobStatus`, so it cannot disagree with the rest of the board. A size substitution is stated on its own line and is never a check, as before.
- `job-control.js` (browser): the checks' buttons, the section links, and Claude's panel (Review this job, Approve, Dismiss, a question box).
- `lib/job-brain-ai.js` + `POST /api/jobsheet?action=brain` (admin token): builds the real options for each slot from live availability, asks Claude to choose among them and explain, drops anything not on the list, and falls back to the rules' own choice if Claude cannot be reached. It never writes. Approve on the screen calls the ordinary `/api/allocations` route (`fleet.js applyProposal`).
- Claude is reached through the Vercel AI Gateway with the function's own OIDC token (`x-vercel-oidc-token`), so there is no key to store. Set `AI_GATEWAY_API_KEY` to use a key instead, and `JOB_BRAIN_MODEL` to change the model (default `anthropic/claude-sonnet-5`). Usage is billed to the team's AI Gateway credit. The job number, customer name, suburb, dates, units and checks are sent; phone numbers, emails and cost prices are not.
- The sign-off block is hidden on screen and still prints and exports to PDF.
- Tests: `npm test -- job-brain`, and in a browser `node test/e2e/job-control.e2e.js` (needs Playwright).

## A unit allocated in Nexy, on the jobsheet (30 Nov 2026)

NEX-1707 sold one 20 kVA and the sheet listed three. The cause was in Nexy: its feed counted two delivery fees as generators (fixed in nexus-crm `src/lib/hire-calendar.ts`, which also now counts an online order's machines, not its days). The board draws what the feed says, so nothing here made the extra slots. What changed on the board, for a job whose unit was allocated on the deal in Nexy and has no board row yet:

- "Generator size allocated" is the Nexy unit's size (`generatorSizeLabel` in `resourcing-status.js`), not the size sold.
- **Allocate on board** on that row allocates the unit Nexy named, in one tap, for the unit's own dates (`alloc-crm` in `fleet.js`). It used to open the whole fleet picker. Ticking Picked still allocates and picks in one go. Both find the board's asset through `nexyUnitAsset`.
- The hours line says the unit is on the job from Nexy and how to record on it, instead of "Allocate a generator".
- Tests: `npm test -- nexy-unit`, and in a browser `node test/e2e/nexy-unit.e2e.js` (needs Playwright).

## Outstanding / roadmap

- Many won deals lack a hire **start date**, so they land in Missing Info / needs-review. That is a data-entry task for the team in Nexy, not an app bug.
- Fleet-DB allocation for Nexy-native (non-imported) deals needs the fleet tables migrated from a numeric `pipedrive_deal_id` key to a text deal key. Imported deals are unaffected.
- Optional one-way Google Calendar visibility mirror (the CRM stays source of truth).
- Per-generator fleet timeline view; alerts for deals missing end date/equipment.
