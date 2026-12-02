/*
 * api/availability.js  (Vercel serverless, read-only)
 *   GET /api/availability?start=YYYY-MM-DD&end=YYYY-MM-DD&sizeKva=200
 *     -> suggested available + conflicted generators for that window/size.
 *   GET /api/availability?stockItemId=UUID&start=&end=&qty=2
 *     -> quantity availability + shortage for a non-serialised stock item.
 *
 * Public read endpoint (no mutation). Powers the resourcing section's
 * "suggested assets" and shortage warnings.
 */
const db = require("../lib/db");
const store = require("../lib/store-fleet");
const auth = require("../lib/auth");
const http = require("../lib/http");
const fleetSync = require("../lib/fleet-sync");
const feed = require("../lib/feed");
const R = require("../lib/resourcing");

module.exports = async function handler(req, res) {
  http.cors(res, "GET, OPTIONS");
  if (req.method === "OPTIONS") { res.status(204).end(); return; }
  if (req.method !== "GET") { res.setHeader("Allow", "GET, OPTIONS"); res.status(405).json({ ok: false, error: "Method not allowed" }); return; }
  if (!db.isConfigured()) { http.dbNotConfigured(res, auth, { available: [], conflicted: [] }); return; }

  const q = req.query || {};
  /* Carry the deal and the row being replaced.
     Without these, suggestAssets could apply neither the same-deal skip nor
     ignoreAllocationId - so a deal asking what is available was told its OWN
     machine was unavailable, the modal's Unavailable row read "on hire to deal
     #<itself>", and the Release button offered to release the very allocation
     the user was trying to change. */
  const candidate = {
    hire_start: q.start,
    hire_end: q.end,
    sizeKva: q.sizeKva,
    pipedrive_deal_id: q.dealId != null ? q.dealId : undefined,
    allocation_id: q.ignore != null ? q.ignore : undefined
  };

  try {
    if (q.stockItemId) {
      const result = await store.stockItemAvailability(q.stockItemId, candidate, q.qty || 0, q.ignore);
      if (!result) { res.status(404).json({ ok: false, error: "Stock item not found" }); return; }
      res.status(200).json({ ok: true, dbConfigured: true, kind: "stock", availability: result });
      return;
    }
    try { await fleetSync.maybeReconcile(); } catch (e) { /* best-effort CRM fleet mirror */ }
    // What Nexy has booked (online bookings, deal-page allocations) counts here too.
    let external = [];
    try { external = feed.crmAllocations(await feed.getBookings()); } catch (e) { /* feed down: board rows only */ }
    const result = await store.generatorAvailability(candidate, external);
    /* Each unit says where its service stands, so the picker can show
       "Service overdue" beside a unit BEFORE it is chosen. It is a warning
       only (Justin, 3 Dec 2026): the unit stays in the available list. */
    const withService = function (a) { return a ? Object.assign({}, a, { service: R.serviceStatus(a) }) : a; };
    res.status(200).json({ ok: true, dbConfigured: true, kind: "generator",
      available: (result.available || []).map(withService),
      conflicted: (result.conflicted || []).map(function (c) { return Object.assign({}, c, { asset: withService(c.asset) }); }),
      crossHireRequired: result.crossHireRequired });
  } catch (e) {
    console.error("[api/availability]", e.message);
    res.status(500).json({ ok: false, error: e.message });
  }
};
