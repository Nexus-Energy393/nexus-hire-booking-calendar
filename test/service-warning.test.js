/*
 * Overdue for service is a warning, never a refusal.
 *
 * Justin, 3 Dec 2026: "if a generator is to be picked and it is overdue for a
 * service, create a warning only, no notes required."
 *
 * What prompted it: NEX-1707 had #351 on it, 235 h past its service. Ticking
 * Picked, pressing "Allocate on board" or approving Claude's proposal each
 * sent an allocation with no override note, and the API answered 409
 * "An override_note is required to allocate it". The handler below is the
 * real one; the database, auth and Nexy are stand-ins.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const R = require(path.join(ROOT, "lib", "resourcing.js"));

/* #351 as it stood on the board that morning. */
const OVERDUE_351 = { asset_id: "as351", fleet_number: "351", asset_name: "35kVA Diesel Generator - Trailer Mounted",
  generator_size_kva: 35, current_engine_hours: 1480, last_service_hours: 995.3, service_interval_hours: 250,
  service_due_warning_hours: 50, status: "service_due" };
const FRESH_602 = { asset_id: "as602", fleet_number: "602", asset_name: "60 kVA Diesel Generator",
  generator_size_kva: 60, current_engine_hours: 100, last_service_hours: 50, service_interval_hours: 250, status: "available" };

let rows = {}, seq = 0;
const assets = { as351: OVERDUE_351, as602: FRESH_602 };
const store = {
  listAllocations: async () => Object.values(rows),
  getAllocation: async (id) => (rows[id] ? Object.assign({}, rows[id]) : null),
  createAllocation: async (a) => { const id = "al" + (++seq); rows[id] = Object.assign({ allocation_id: id }, a); return Object.assign({}, rows[id]); },
  updateAllocation: async (id, p) => { const clean = {}; Object.keys(p).forEach((k) => { if (p[k] !== undefined && k !== "allocation_id") clean[k] = p[k]; }); rows[id] = Object.assign({}, rows[id], clean); return Object.assign({}, rows[id]); },
  getAsset: async (id) => assets[id] || null,
  liveAllocationsForAsset: async () => [],
  stockItemAvailability: async () => null,
};
const auth = { configured: () => true, requireAdmin: () => true, isAuthorised: () => true };
const db = { isConfigured: () => true };
function stub(rel, exp) { const p = require.resolve(path.join(ROOT, rel)); require.cache[p] = { id: p, filename: p, loaded: true, exports: exp }; }
stub("lib/store-fleet.js", store);
stub("lib/auth.js", auth);
stub("lib/db.js", db);
process.env.HIRE_FEED_URL = "https://crm.example.test/api/hire/calendar";
global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, units: [], window: {} }), text: async () => "" });
const handler = require(path.join(ROOT, "api", "allocations.js"));

function call(method, query, body) {
  return new Promise((resolve) => {
    const res = { statusCode: 0, setHeader() {}, status(c) { this.statusCode = c; return this; }, json(j) { resolve({ status: this.statusCode, body: j }); }, end() { resolve({ status: this.statusCode }); } };
    handler({ method, query: query || {}, body: body || {}, headers: {} }, res);
  });
}

const JOB = { pipedrive_deal_id: "cmx2jbj2w0005qdml43pm2z2o", booking_title: "K Property Group", hire_start: "2026-12-01", hire_end: "2026-12-07" };

test("the words: by how much, with the fleet number, and nothing when it is not overdue", () => {
  assert.equal(R.serviceStatus(OVERDUE_351).state, "overdue");
  assert.equal(R.serviceWarning(OVERDUE_351), "#351 is overdue for service by 235 h.");
  assert.equal(R.serviceWarning(Object.assign({}, OVERDUE_351, { fleet_number: "#351" })), "#351 is overdue for service by 235 h.");
  assert.equal(R.serviceWarning(FRESH_602), null);
  // due soon is not overdue
  assert.equal(R.serviceWarning({ fleet_number: "9", current_engine_hours: 280, last_service_hours: 0, service_interval_hours: 300 }), null);
  // exactly on the hour it is due: overdue, with no "by 0 h"
  assert.equal(R.serviceWarning({ fleet_number: "9", current_engine_hours: 300, last_service_hours: 0, service_interval_hours: 300 }), "#9 is overdue for service.");
});

test("an overdue unit is allocated with no note, and the answer carries the warning", async () => {
  rows = {};
  const r = await call("POST", {}, Object.assign({ asset_id: "as351" }, JOB));
  assert.equal(r.status, 201, "it was refused: " + JSON.stringify(r.body));
  assert.equal(r.body.ok, true);
  assert.equal(r.body.allocation.allocation_status, "allocated");
  assert.equal(r.body.allocation.override_note == null, true, "no note is invented for it");
  assert.equal(r.body.warning, "#351 is overdue for service by 235 h.");
  assert.equal(r.body.service.state, "overdue");
});

test("ticking Picked on a unit Nexy named: allocate it on the board, then pick it, both with nothing asked", async () => {
  // fleet.js pick-crm: POST the allocation, then PATCH dispatch_status.
  rows = {};
  const made = await call("POST", {}, Object.assign({ asset_id: "as351" }, JOB));
  assert.equal(made.body.ok, true);
  const picked = await call("PATCH", { id: made.body.allocation.allocation_id }, { dispatch_status: "picked" });
  assert.equal(picked.status, 200);
  assert.equal(picked.body.allocation.dispatch_status, "picked");
  assert.equal(picked.body.warning, undefined, "a pick does not choose a unit, so it does not repeat the warning");
  const ready = await call("PATCH", { id: made.body.allocation.allocation_id }, { dispatch_status: "ready" });
  assert.equal(ready.body.allocation.dispatch_status, "ready");
});

test("swapping a slot onto an overdue unit goes through the same way", async () => {
  rows = {};
  const made = await call("POST", {}, Object.assign({ asset_id: "as602" }, JOB));
  assert.equal(made.body.warning, undefined, "a unit inside its service says nothing");
  const swapped = await call("PATCH", { id: made.body.allocation.allocation_id }, Object.assign({ asset_id: "as351", override_note: null }, JOB));
  assert.equal(swapped.status, 200);
  assert.equal(swapped.body.allocation.asset_id, "as351");
  assert.equal(swapped.body.warning, "#351 is overdue for service by 235 h.");
});

test("a note sent by an older screen is still kept, never required", async () => {
  rows = {};
  const r = await call("POST", {}, Object.assign({ asset_id: "as351", override_note: "Size substitution: 35 kVA allocated (requested 20 kVA)" }, JOB));
  assert.equal(r.body.ok, true);
  assert.equal(r.body.allocation.override_note, "Size substitution: 35 kVA allocated (requested 20 kVA)");
});

test("nowhere on the board asks for an override note because a service is overdue", () => {
  const fleetJs = readFileSync(path.join(ROOT, "fleet.js"), "utf8");
  const api = readFileSync(path.join(ROOT, "api", "allocations.js"), "utf8");
  assert.ok(!/override note is required/i.test(fleetJs), "the sheet still demands a note");
  assert.ok(!/Enter an override note/i.test(fleetJs), "a prompt still asks for a note");
  assert.ok(!/override_note is required/i.test(api.replace(/\/\*[\s\S]*?\*\//g, "")), "the API still refuses without a note");
  // The sheet says it in amber, per unit, for units Nexy named as well.
  assert.match(fleetJs, /rs-alert warn js-svc-warn/);
  assert.match(fleetJs, /Warning only\. It can still be picked and sent\./);
  assert.match(fleetJs, /"&fleet=" \+ encodeURIComponent\(nexyFleets\.join\(","\)\)/);
});

test("the picker is told each unit's service state, so it is on screen before the choice", () => {
  const src = readFileSync(path.join(ROOT, "api", "availability.js"), "utf8");
  assert.match(src, /available: \(result\.available \|\| \[\]\)\.map\(withService\)/);
  const fleetJs = readFileSync(path.join(ROOT, "fleet.js"), "utf8");
  assert.match(fleetJs, /var svcTag = a\.service && a\.service\.state !== "ok" \? " " \+ svcPill\(a\.service\) : "";/);
});
