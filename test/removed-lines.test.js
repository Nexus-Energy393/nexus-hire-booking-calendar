/*
 * A line deleted from a job.
 *
 * Justin, 3 Dec 2026: "Enable a line item to be deleted, ie: Generator
 * 20 kVA #2, Tue 1 Dec to Mon 7 Dec, 7 days".
 *
 * NEX-1707 that morning: one 20 kVA trailer set sold, drawn as three 20 kVA
 * lines (the feed read two delivery fee lines as generators; fixed in Nexy the
 * same day). #351 was on line 1 from Nexy; lines 2 and 3 read "Needed now" and
 * nothing on the sheet could take them off.
 *
 * The rules are pure (resourcing-status.js) and proved here. The server half
 * (lib/removed-lines.js) runs against a stand-in database. The screen is
 * proved in a real browser: test/e2e/delete-line.e2e.js.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const R = require(path.join(ROOT, "resourcing-status.js"));
const B = require(path.join(ROOT, "job-brain.js"));

const DEAL = "cmx2jbj2w0005qdml43pm2z2o";
const NEX_1707 = (over = {}) => Object.assign({
  pipedriveDealId: DEAL, crmDealId: DEAL, jobNumber: "NEX-1707", customer: "K Property Group",
  generatorSize: "20kVA", generatorQty: 3,
  generatorLines: ["20kVA Generator Hire - 60hr - Weekly Rate", "Delivery or collection of a trailer generator (per trip)", "Delivery or collection of a trailer generator (per trip)"],
  generatorUnits: [
    { kva: 20, line: "20kVA Generator Hire - 60hr - Weekly Rate", start: null, end: null },
    { kva: null, line: "Delivery or collection of a trailer generator (per trip)", start: null, end: null },
    { kva: null, line: "Delivery or collection of a trailer generator (per trip)", start: null, end: null },
  ],
  allocatedUnits: [{ fleetNumber: "351", label: "#351 · HIMOINSA HRYW-35 T5 · 35 kVA", kva: 35, status: "OUT", start: "2026-11-30", end: "2026-12-07" }],
  startDate: "2026-12-01", endDate: "2026-12-07", cableSet: "", contactPhone: "0400 000 000",
}, over);

/* A deletion as the API stores it. */
const row = (key, over = {}) => Object.assign({ deal_id: DEAL, warning_key: key, warning_text: "Generator 20 kVA #3, Tue 1 Dec → Mon 7 Dec · 7 days",
  note: "Line deleted on the jobsheet", acknowledged_by: "Justin", acknowledged_at: "2026-12-02T22:41:00.000Z" }, over);

const lines = (b, allocs) => R.computeJobStatus(b, allocs || [], []).requirements.filter((r) => r.kind === "generator").map((r) => r.label);

test("NEX-1707 as it stood: three 20 kVA lines, one filled from Nexy", () => {
  const b = NEX_1707();
  assert.deepEqual(lines(b), ["Generator 20 kVA #1", "Generator 20 kVA #2", "Generator 20 kVA #3"]);
  assert.equal(R.computeJobStatus(b, [], []).key, "part-allocated");
});

test("deleting a line takes it off the job, and the job stops waiting for it", () => {
  const b = NEX_1707();
  const rec = R.removalForSlot(b, 2, []);
  assert.equal(rec.key, "line-removed:gen:20:-:-:of3:1", "the record names the size, the dates and how many were sold");
  assert.equal(rec.label, "Generator 20 kVA");
  R.applyRemovedLines(b, [row(rec.key)]);
  assert.equal(b.generatorQty, 2);
  assert.deepEqual(lines(b), ["Generator 20 kVA #1", "Generator 20 kVA #2"]);
  assert.deepEqual(b.removedLines.map((l) => [l.kind, l.label, l.by, l.at]), [["generator", "Generator 20 kVA", "Justin", "2026-12-02T22:41:00.000Z"]]);
  assert.equal(b.removedLines[0].text, "Generator 20 kVA #3, Tue 1 Dec → Mon 7 Dec · 7 days", "what was on the screen is what the record says");

  // The second one: the same group, the next number.
  const rec2 = R.removalForSlot(b, 1, [row(rec.key)]);
  assert.equal(rec2.key, "line-removed:gen:20:-:-:of3:2");
  R.applyRemovedLines(b, [row(rec.key), row(rec2.key)]);
  assert.equal(b.generatorQty, 1);
  assert.deepEqual(lines(b), ["Generator 20 kVA"]);
  // Every line is covered now: the calendar stops saying Part allocated.
  // (Allocated, or On Hire while today falls inside the hire.)
  const st = R.computeJobStatus(b, [], []);
  assert.ok(st.requirements.every(R.reqSatisfied), "a line is still open");
  assert.ok(["allocated", "on-hire", "completed"].includes(st.key), "the job reads " + st.key);
  assert.ok(!st.missing.some((m) => /fleet number not allocated/.test(m)));
  assert.equal(B.analyse(b, [], [], { today: "2026-12-03" }).counts.slots, 1, "Job Control counts one generator");
  assert.equal(B.rowSummary(b, null), null, "and the calendar row reads as a one-unit job");
});

test("a job always keeps one generator line", () => {
  const b = NEX_1707();
  const keys = ["line-removed:gen:20:-:-:of3:1", "line-removed:gen:20:-:-:of3:2"];
  R.applyRemovedLines(b, keys.map((k) => row(k)));
  assert.equal(R.removalForSlot(b, 0, keys.map((k) => row(k))), null, "the last line has no deletion to make");
  // Even if a third record turned up some other way, one line stays.
  R.applyRemovedLines(b, keys.concat("line-removed:gen:20:-:-:of3:3").map((k) => row(k)));
  assert.equal(b.generatorQty, 1);
  assert.equal(b.removedLines.length, 2);
  // A one-line job offers nothing to delete.
  assert.equal(R.removalForSlot(NEX_1707({ generatorQty: 1, generatorUnits: [{ kva: 20, line: "x", start: null, end: null }] }), 0, []), null);
});

test("putting a line back restores the job exactly as the deal sold it", () => {
  const sold = NEX_1707({ cableSet: "25mm x 25Mt Cu Cable Set" });
  const b = NEX_1707({ cableSet: "25mm x 25Mt Cu Cable Set" });
  R.applyRemovedLines(b, [row("line-removed:gen:20:-:-:of3:1"), row(R.removalForCable(b).key)]);
  assert.equal(b.generatorQty, 2);
  assert.equal(b.cableSet, "");
  R.applyRemovedLines(b, []);
  assert.equal(b.generatorQty, sold.generatorQty);
  assert.deepEqual(b.generatorUnits, sold.generatorUnits);
  assert.equal(b.cableSet, sold.cableSet);
  assert.equal(b.generatorSize, sold.generatorSize);
  assert.deepEqual(b.removedLines, []);
});

test("applying twice, or to a booking the server already applied, changes nothing more", () => {
  const acks = [row("line-removed:gen:20:-:-:of3:1")];
  const once = R.applyRemovedLines(NEX_1707(), acks);
  const twice = R.applyRemovedLines(R.applyRemovedLines(NEX_1707(), acks), acks);
  assert.deepEqual(JSON.parse(JSON.stringify(twice)), JSON.parse(JSON.stringify(once)));
  // Over the wire and back (the feed arrives with the server's work done).
  const arrived = JSON.parse(JSON.stringify(once));
  R.applyRemovedLines(arrived, acks);
  assert.equal(arrived.generatorQty, 2);
  assert.equal(arrived.soldGeneratorQty, 3);
  R.applyRemovedLines(arrived, []);
  assert.equal(arrived.generatorQty, 3, "and putting it back still finds what was sold");
});

test("if the quote changes, the deletion lapses and every line sold comes back", () => {
  // Deleted two of three. Then Nexy stops counting the delivery lines (the fix
  // of the same day): one line sold. The two records must not delete IT.
  const acks = [row("line-removed:gen:20:-:-:of3:1"), row("line-removed:gen:20:-:-:of3:2")];
  const fixed = NEX_1707({ generatorQty: 1, generatorUnits: [{ kva: 20, line: "20kVA Generator Hire - 60hr - Weekly Rate", start: null, end: null }] });
  R.applyRemovedLines(fixed, acks);
  assert.equal(fixed.generatorQty, 1);
  assert.deepEqual(fixed.removedLines, [], "a record that no longer matches is not shown as a deletion either");
  // A fourth unit sold after one of three was deleted: all four show.
  const more = NEX_1707({ generatorQty: 4, generatorUnits: NEX_1707().generatorUnits.concat([{ kva: 20, line: "x", start: null, end: null }]) });
  R.applyRemovedLines(more, acks);
  assert.equal(more.generatorQty, 4);
  // A different size sold: the 20 kVA record does not touch a 60.
  const resold = NEX_1707({ generatorSize: "60kVA", generatorQty: 3, generatorUnits: [60, 60, 60].map((k) => ({ kva: k, line: "x", start: null, end: null })) });
  R.applyRemovedLines(resold, acks);
  assert.equal(resold.generatorQty, 3);
});

test("a unit on the job is never hidden by a deletion", () => {
  const b = NEX_1707({ allocatedUnits: [] });
  const acks = [row("line-removed:gen:20:-:-:of3:1"), row("line-removed:gen:20:-:-:of3:2")];
  R.applyRemovedLines(b, acks);
  const alloc = (id, fleet) => ({ allocation_id: id, asset_id: "as" + fleet, allocation_status: "allocated", dispatch_status: "", fleet_number: fleet,
    generator_size_kva: 20, asset: { fleet_number: fleet, asset_name: "20 kVA Diesel Generator", generator_size_kva: 20 } });
  const st = R.computeJobStatus(b, [alloc("a1", "201"), alloc("a2", "202")], []);
  assert.deepEqual(st.requirements.filter((r) => r.kind === "generator").map((r) => r.alloc && r.alloc.fleet_number), ["201", "202"]);
});

test("a 60 and a 35: each line is its own, and the job leads with what is left", () => {
  const mixed = () => NEX_1707({ generatorSize: "60kVA", generatorQty: 2, allocatedUnits: [], generatorLines: ["60kVA", "35kVA"],
    generatorUnits: [{ kva: 60, line: "60kVA", start: "2026-11-10", end: "2026-11-16" }, { kva: 35, line: "35kVA", start: "2026-11-13", end: "2026-11-16" }] });
  // Delete the 35.
  let b = mixed();
  let rec = R.removalForSlot(b, 1, []);
  assert.equal(rec.key, "line-removed:gen:35:2026-11-13:2026-11-16:of1:1");
  R.applyRemovedLines(b, [row(rec.key)]);
  assert.deepEqual(lines(b), ["Generator 60 kVA"]);
  assert.equal(b.generatorSize, "60kVA");
  // Delete the 60 instead: the job is a 35 now, not "60 kVA" with a 35 under it.
  b = mixed();
  rec = R.removalForSlot(b, 0, []);
  assert.equal(rec.key, "line-removed:gen:60:2026-11-10:2026-11-16:of1:1");
  R.applyRemovedLines(b, [row(rec.key)]);
  assert.deepEqual(lines(b), ["Generator 35 kVA"]);
  assert.equal(b.generatorSize, "35kVA");
  assert.equal(R.computeJobStatus(b, [], []).generatorSize, "35 kVA");
  assert.equal(b.generatorUnits[0].start, "2026-11-13", "the 35 keeps the dates it was sold for");
  assert.equal(b.soldGeneratorSize, "60kVA");
});

test("two of the same size on different dates: the one deleted is the one tapped", () => {
  const b = NEX_1707({ generatorSize: "60kVA", generatorQty: 2, allocatedUnits: [],
    generatorUnits: [{ kva: 60, line: "a", start: "2026-12-01", end: "2026-12-07" }, { kva: 60, line: "b", start: "2026-12-04", end: "2026-12-07" }] });
  const rec = R.removalForSlot(b, 0, []);
  assert.equal(rec.key, "line-removed:gen:60:2026-12-01:2026-12-07:of1:1");
  R.applyRemovedLines(b, [row(rec.key)]);
  assert.equal(b.generatorUnits.length, 1);
  assert.equal(b.generatorUnits[0].start, "2026-12-04");
});

test("the deal's cable line can be deleted and put back", () => {
  const b = NEX_1707({ cableSet: "25mm x 25Mt Cu Cable Set", generatorQty: 1, generatorUnits: [NEX_1707().generatorUnits[0]] });
  assert.equal(R.computeJobStatus(b, [], []).requirements.filter((r) => r.kind === "stock").length, 1);
  const rec = R.removalForCable(b);
  assert.equal(rec.key, "line-removed:cable:25mm x 25mt cu cable set");
  R.applyRemovedLines(b, [row(rec.key, { warning_text: "25 mm x 25 m Cu Cable Set" })]);
  assert.equal(R.computeJobStatus(b, [], []).requirements.filter((r) => r.kind === "stock").length, 0);
  assert.deepEqual(b.removedLines.map((l) => [l.kind, l.label]), [["stock", "25mm x 25Mt Cu Cable Set"]]);
  // A different cable set on the deal later: the record is for the old one.
  const other = NEX_1707({ cableSet: "95mm x 50Mt Cu Cable Set" });
  R.applyRemovedLines(other, [row(rec.key)]);
  assert.equal(other.cableSet, "95mm x 50Mt Cu Cable Set");
  assert.equal(R.removalForCable(NEX_1707()), null, "no cable line, nothing to delete");
});

test("an accepted warning or an electrical confirmation is not a deletion", () => {
  const b = NEX_1707();
  R.applyRemovedLines(b, [row("elec:1:0"), row("undersize:a1:35v60"), "something-else"]);
  assert.equal(b.generatorQty, 3);
  assert.deepEqual(b.removedLines, []);
});

test("a merged row and a typed event are left alone", () => {
  const group = { isGroup: true, generatorQty: 3 };
  const event = { kind: "event", title: "Yard clean-up" };
  assert.equal(R.applyRemovedLines(group, [row("line-removed:gen:20:-:-:of3:1")]), group);
  assert.equal("soldGeneratorQty" in group, false);
  assert.equal(R.applyRemovedLines(event, []), event);
  assert.equal("removedLines" in event, false);
});

/* ---------------- the server half ---------------- */
function withDb(db, fn) {
  const p = require.resolve(path.join(ROOT, "lib", "db.js"));
  const me = require.resolve(path.join(ROOT, "lib", "removed-lines.js"));
  const before = require.cache[p];
  delete require.cache[me];
  require.cache[p] = { id: p, filename: p, loaded: true, exports: db };
  return Promise.resolve(fn(require(me))).finally(() => {
    delete require.cache[me];
    if (before) require.cache[p] = before; else delete require.cache[p];
  });
}

test("server: the feed's bookings lose their deleted lines, by either deal id", () => withDb({
  isConfigured: () => true,
  query: async (sql, params) => {
    assert.match(sql, /FROM acknowledged_warnings WHERE warning_key LIKE \$1/);
    assert.deepEqual(params, ["line-removed:%"]);
    return [row("line-removed:gen:20:-:-:of3:1"), row("line-removed:gen:60:-:-:of2:1", { deal_id: "crm-two" })];
  },
}, async (RL) => {
  const one = NEX_1707();
  const two = { pipedriveDealId: 458, crmDealId: "crm-two", generatorSize: "60kVA", generatorQty: 2, generatorUnits: [], startDate: "2026-12-01" };
  const untouched = { pipedriveDealId: "other", generatorSize: "100kVA", generatorQty: 2, generatorUnits: [] };
  await RL.applyTo([one, two, untouched]);
  assert.equal(one.generatorQty, 2);
  assert.equal(two.generatorQty, 1, "a record written against the Nexy id finds its job");
  assert.equal(untouched.generatorQty, 2);
}));

test("server: if the deletions cannot be read, the feed is left exactly as it arrived", () => withDb({
  isConfigured: () => true,
  query: async () => { throw new Error("connection terminated"); },
}, async (RL) => {
  const b = NEX_1707();
  await RL.applyTo([b]);
  assert.equal(b.generatorQty, 3);
  assert.equal("soldGeneratorQty" in b, false, "not even marked as read");
}));

test("server: no database, or no table yet, is simply no deletions", async () => {
  await withDb({ isConfigured: () => false }, async (RL) => {
    const b = NEX_1707();
    await RL.applyTo([b]);
    assert.equal(b.generatorQty, 3);
  });
  await withDb({ isConfigured: () => true, query: async () => { const e = new Error('relation "acknowledged_warnings" does not exist'); e.code = "42P01"; throw e; } }, async (RL) => {
    const b = NEX_1707();
    await RL.applyTo([b]);
    assert.equal(b.generatorQty, 3);
  });
});

/* ---------------- the wiring ---------------- */
test("the board takes deleted lines off before it works anything out, on every refresh", () => {
  const appJs = readFileSync(path.join(ROOT, "app.js"), "utf8");
  // Before statuses are computed, and straight after the feed lands.
  assert.match(appJs, /function applyResourcingStatuses\(\) \{\s+if \(!window\.NexusResourcing\) return;\s+applyRemovedLinesAll\(\);/);
  assert.match(appJs, /STATE\.loaded = true;\s+applyRemovedLinesAll\(\);/);
  // Not before the list of deletions has been read once (the server already applied them).
  assert.match(appJs, /if \(!RS \|\| !RS\.applyRemovedLines \|\| !STATE\.acksLoaded\) return;/);
  // Another screen's deletion arrives with the refresh, read alongside the
  // feed so the two land together, and never holding the board up for long.
  assert.match(appJs, /Promise\.race\(\[loadAcknowledgements\(\), delay\(2500\)\]\)/);
  assert.match(appJs, /return Promise\.all\(\[loadBookings\(\), acksRead\]\)\.then\(function \(both\) \{/);
  // The lanes' cache notices a deleted line.
  assert.match(appJs, /hit\.qty === b\.generatorQty && hit\.sold === b\.generatorUnits/);
});

test("the server applies them where it reads the feed", () => {
  assert.match(readFileSync(path.join(ROOT, "api", "bookings.js"), "utf8"), /require\('\.\.\/lib\/removed-lines'\)\.applyTo\(full\)/);
  const feed = readFileSync(path.join(ROOT, "lib", "feed.js"), "utf8");
  assert.match(feed, /async function getBookings\(\) \{\s+return withRemovedLines\(await rawBookings\(\)\);/);
});

test("Delete is only offered on a line with nothing allocated, and never on the last generator line", () => {
  const fleetJs = readFileSync(path.join(ROOT, "fleet.js"), "utf8");
  assert.match(fleetJs, /\(!a && canDelete && genLineCount > 1 \? delBtn\("generator", idx, req\) : ""\)/);
  // No window.confirm: a second tap confirms, and a double tap is one delete.
  const act = /else if \(act === "line-remove"\) \{[\s\S]*?\n      \}\n      else if \(act === "line-restore"\)/.exec(fleetJs);
  assert.ok(act);
  const code = act[0].replace(/\/\*[\s\S]*?\*\//g, "");
  assert.ok(!/window\.confirm|window\.prompt/.test(code));
  assert.match(act[0], /Tap again to delete/);
  assert.match(act[0], /if \(t\.disabled\) return;/);
  // It says deleting, and says so when it did not happen.
  assert.match(act[0], /Deleting\\u2026/);
  assert.match(act[0], /"Not deleted\. "/);
});
