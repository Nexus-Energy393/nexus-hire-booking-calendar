/*
 * api/jobsheet.js  (Vercel serverless)
 * Per-booking resourcing bundle + engine-hours + service-records.
 *
 *   GET  /api/jobsheet?dealId=458[&fleet=351,602]
 *     -> { allocations, engineHours, serviceByFleet } for the deal so the
 *        jobsheet can render allocated fleet #, status, hours and runtime.
 *        serviceByFleet holds the service state of each fleet number asked
 *        for (units Nexy names that have no board row yet).
 *
 *   POST /api/jobsheet?action=engine-hours   (admin)
 *     body { asset_id, pipedrive_deal_id, hours_out, hours_in, recorded_by, notes }
 *     -> records hours, computes runtime, updates asset current hours + service.
 *
 *   POST /api/jobsheet?action=service-record (admin)
 *     body { asset_id, service_type, service_completed_hours, service_completed_date,
 *            completed_by, service_form_url, notes }
 *     -> adds a service record, updates last_service_hours, clears service alerts.
 *
 *   POST /api/jobsheet?action=brain          (admin)
 *     body { dealId, ask? }
 *     -> Job Control: Claude's brief on the job and its proposed allocations,
 *        each one a unit that is really free. Changes nothing (see
 *        lib/job-brain-ai.js); the screen applies a proposal only on Approve.
 */
const db = require("../lib/db");
const store = require("../lib/store-fleet");
const auth = require("../lib/auth");
const http = require("../lib/http");
const R = require("../lib/resourcing");
const feed = require("../lib/feed");
const staffStore = require("../lib/store-staff");
const brainAi = require("../lib/job-brain-ai");

/* Job Control: everything Claude is shown about one job, read fresh on the
   server so a stale screen cannot feed it. Returns null when the feed does
   not carry the job. Read-only. */
async function brainInput(dealId) {
  const bookings = await feed.getBookings();
  const booking = (bookings || []).find(function (b) {
    return b && (String(b.pipedriveDealId) === String(dealId) || String(b.crmDealId) === String(dealId));
  });
  if (!booking) return null;
  const allocations = (await store.listAllocations({ dealId: dealId, withCost: false }))
    .filter(function (a) { return String(a.allocation_status || "").toLowerCase() !== "released"; });
  for (const a of allocations) {
    if (a.asset_id) {
      const asset = await store.getAsset(a.asset_id);
      if (asset) { a.asset = asset; a.service = R.serviceStatus(asset); }
    }
  }
  const engineHours = await store.engineHoursForDeal(dealId, null);
  let availability = { available: [], conflicted: [] };
  if (booking.startDate) {
    let external = [];
    try { external = feed.crmAllocations(bookings); } catch (e) { /* board rows only */ }
    availability = await store.generatorAvailability(
      { hire_start: booking.startDate, hire_end: booking.endDate || booking.startDate, pipedrive_deal_id: dealId }, external);
  }
  /* null, not 0, when staff could not be read: "nobody allocated" is a claim. */
  let staffCount = null, inspectorCount = null;
  try {
    const staff = await staffStore.listAllocations({ dealId: dealId });
    inspectorCount = staff.filter(function (s) { return /inspector/i.test(s.staff_role || ""); }).length;
    staffCount = staff.length - inspectorCount;
  } catch (e) { console.warn("[api/jobsheet] staff not read for the brain:", e.message); }
  return { booking: booking, allocations: allocations, engineHours: engineHours, availability: availability,
           staffCount: staffCount, inspectorCount: inspectorCount };
}

/* Mirror an engine-hours/fuel reading to the Nexy CRM — the authoritative hire
   engine-hours store — on write, so the CRM records it and keeps the unit's
   current reading fresh for service scheduling. Best-effort; the board's own
   record already saved. */
const CRM_HOURS_URL = (
  process.env.CRM_HOURS_URL ||
  (process.env.HIRE_FEED_URL || "").replace(/\/calendar\/?$/, "/hours")
).replace(/\/+$/, "");
const CRM_TOKEN = process.env.HIRE_FEED_TOKEN || "";
async function crmHoursMirror(payload) {
  if (!CRM_HOURS_URL || !payload || !payload.fleetNumber) return;
  try {
    const url = CRM_HOURS_URL + (CRM_TOKEN ? "?token=" + encodeURIComponent(CRM_TOKEN) : "");
    await fetch(url, {
      method: "POST",
      headers: Object.assign({ "Content-Type": "application/json" }, CRM_TOKEN ? { Authorization: "Bearer " + CRM_TOKEN } : {}),
      body: JSON.stringify(payload),
    });
  } catch (e) {
    console.error("[api/jobsheet] CRM hours mirror failed:", e.message);
  }
}

module.exports = async function handler(req, res) {
  http.cors(res, "GET, POST, OPTIONS");
  if (req.method === "OPTIONS") { res.status(204).end(); return; }
  if (!db.isConfigured()) { http.dbNotConfigured(res, auth, { allocations: [], engineHours: [] }); return; }

  try {
    if (req.method === "GET") {
      const dealId = req.query && req.query.dealId;
      if (!dealId) { res.status(400).json({ ok: false, error: "?dealId= is required." }); return; }
      // A cross-hire's cost price only to a caller with the admin token.
      const allocations = await store.listAllocations({ dealId: dealId, withCost: auth.isAuthorised(req) });
      const engineHours = await store.engineHoursForDeal(dealId, null);
      // Attach live service status to any allocated generator.
      for (const a of allocations) {
        if (a.asset_id) {
          const asset = await store.getAsset(a.asset_id);
          if (asset) { a.asset = asset; a.service = R.serviceStatus(asset); }
        }
      }
      /* Units booked on the deal in Nexy have no row here until somebody
         allocates or picks them on the board, so nothing above reads their
         service. The sheet names them (?fleet=351,602) and gets each one's
         service state back, so "overdue for service" is on the screen before
         the pick, not only after it. Unknown fleet numbers are left out. */
      const serviceByFleet = {};
      const asked = String((req.query && req.query.fleet) || "").split(",")
        .map(function (f) { return f.replace(/^#+/, "").trim(); })
        .filter(function (f, i, all) { return f && all.indexOf(f) === i; })
        .slice(0, 24);
      for (const f of asked) {
        const asset = (await store.getAssetByFleet(f)) || (await store.getAssetByFleet("#" + f));
        if (asset) serviceByFleet[f] = R.serviceStatus(asset);
      }
      res.status(200).json({ ok: true, dbConfigured: true, writesEnabled: auth.configured(),
        dealId: dealId, allocations: allocations, engineHours: engineHours, serviceByFleet: serviceByFleet });
      return;
    }

    if (req.method === "POST") {
      if (!auth.requireAdmin(req, res)) return;
      const action = (req.query && req.query.action) || "";
      const body = await http.readBody(req);
      if (http.badBody(res, body)) return;

      if (action === "brain") {
        const dealId = body.dealId != null ? String(body.dealId).trim() : "";
        if (!dealId) { res.status(400).json({ ok: false, error: "dealId is required." }); return; }
        if (body.ask != null && typeof body.ask !== "string") { res.status(400).json({ ok: false, error: "ask must be text." }); return; }
        const input = await brainInput(dealId);
        if (!input) { res.status(404).json({ ok: false, error: "That job is not on the hire feed." }); return; }
        const result = await brainAi.think(Object.assign(input, { ask: body.ask || "", req: req }));
        res.status(200).json(Object.assign({ ok: true, dealId: dealId }, result));
        return;
      }

      if (action === "engine-hours") {
        if (!body.asset_id) { res.status(400).json({ ok: false, error: "asset_id is required." }); return; }
        const rec = await store.recordEngineHours(body);
        const asset = await store.getAsset(body.asset_id);
        // Mirror the reading to the CRM (authoritative hire hours) — best effort.
        try {
          if (asset && asset.fleet_number) {
            await crmHoursMirror({
              dealId: body.pipedrive_deal_id != null ? String(body.pipedrive_deal_id) : null,
              fleetNumber: asset.fleet_number,
              hoursOut: body.hours_out != null ? Number(body.hours_out) : null,
              hoursIn: body.hours_in != null ? Number(body.hours_in) : null,
              recordedBy: body.recorded_by || null,
              // Typed, so the CRM stops re-parsing the same note string that
              // the board just built out of these very numbers.
              fuelOutPct: rec.fuel_out_pct != null ? Number(rec.fuel_out_pct) : null,
              fuelReturnPct: rec.fuel_return_pct != null ? Number(rec.fuel_return_pct) : null,
              ongoingRefuel: rec.ongoing_refuel != null ? !!rec.ongoing_refuel : null,
              notes: body.notes || null,
            });
          }
        } catch (e) {
          console.error("[api/jobsheet] CRM hours mirror error:", e.message);
        }
        res.status(201).json({ ok: true, record: rec, asset: asset, service: asset ? R.serviceStatus(asset) : null });
        return;
      }

      if (action === "service-record") {
        if (!body.asset_id) { res.status(400).json({ ok: false, error: "asset_id is required." }); return; }
        const rec = await store.addServiceRecord(body);
        const asset = await store.getAsset(body.asset_id);
        res.status(201).json({ ok: true, record: rec, asset: asset, service: asset ? R.serviceStatus(asset) : null });
        return;
      }

      res.status(400).json({ ok: false, error: "Unknown action. Use ?action=engine-hours, ?action=service-record or ?action=brain." });
      return;
    }

    res.setHeader("Allow", "GET, POST, OPTIONS");
    res.status(405).json({ ok: false, error: "Method not allowed" });
  } catch (e) {
    const code = e.code === "VALIDATION" ? 400 : 500;
    console.error("[api/jobsheet]", e.message);
    res.status(code).json({ ok: false, error: e.message });
  }
};
