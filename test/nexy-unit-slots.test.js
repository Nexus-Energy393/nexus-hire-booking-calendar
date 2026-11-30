/*
 * A job as Nexy's feed sends it, with its unit allocated on the deal in Nexy.
 *
 * Justin, 30 Nov 2026: "I have allocated the #351 but we have all these 20kva
 * sets on the list". NEX-1707 sold one 20 kVA; Nexy's feed counted the two
 * delivery fees as generators ("Delivery or collection of a trailer
 * generator"), so the sheet drew three 20 kVA slots. The count is fixed in
 * Nexy. These hold the board's reading of that job: one sold is one slot,
 * and the size going out is the unit's, wherever it was allocated.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const R = require(path.join(__dirname, "..", "resourcing-status.js"));

const NEX1707 = (over) => Object.assign({
  pipedriveDealId: "cmx2jbj2w0005qdml43pm2z2o", jobNumber: "NEX-1707", customer: "K Property Group", contactPhone: "0400 000 007",
  startDate: "2026-12-01", endDate: "2026-12-07", generatorSize: "20kVA", generatorQty: 1,
  generatorLines: ["20kVA Generator Hire - 60hr - Weekly Rate"],
  generatorUnits: [{ kva: 20, line: "20kVA Generator Hire - 60hr - Weekly Rate", start: null, end: null }],
  allocatedUnits: [{ fleetNumber: "351", label: "#351 · HIMOINSA HRYW-35 T5 · 35 kVA", kva: 35, status: "OUT", start: "2026-11-30", end: "2026-12-07" }],
}, over || {});

test("one generator sold and allocated in Nexy is one slot, filled", () => {
  const st = R.computeJobStatus(NEX1707(), [], []);
  const gens = st.requirements.filter((r) => r.kind === "generator");
  assert.equal(gens.length, 1);
  assert.equal(gens[0].label, "Generator 20 kVA", "a single generator is not numbered");
  assert.equal(gens[0].alloc.source, "crm");
  assert.equal(gens[0].alloc.fleet_number, "351");
  assert.ok(!st.missing.some((m) => /fleet number not allocated/.test(m)), st.missing.join(" | "));
  assert.notEqual(st.key, "part-allocated");
  assert.notEqual(st.key, "needs-equipment");
});

test("the size allocated is the Nexy unit's, not the size sold", () => {
  // It read "Generator size allocated 20 kVA" above a row naming the 35 kVA unit.
  const st = R.computeJobStatus(NEX1707(), [], []);
  assert.equal(st.generatorSize, "35 kVA");
  assert.equal(R.generatorSizeLabel(NEX1707(), []), "35 kVA");
  assert.deepEqual(st.substitutions.map((w) => w.text), ["#351 35 kVA allocated against a 20 kVA sale"]);
  // A Nexy unit that is no longer on the job does not get to name the size.
  const back = NEX1707({ allocatedUnits: [Object.assign({}, NEX1707().allocatedUnits[0], { status: "RETURNED" })] });
  assert.equal(R.generatorSizeLabel(back, []), "20 kVA");
  // Nothing allocated anywhere: the size sold, as before.
  assert.equal(R.generatorSizeLabel(NEX1707({ allocatedUnits: [] }), []), "20 kVA");
});

test("a board row for the same unit still leads", () => {
  const row = { allocation_id: "b1", asset_id: "as351", allocation_status: "allocated", dispatch_status: "",
    hire_start: "2026-11-30", hire_end: "2026-12-07", fleet_number: "351", generator_size_kva: 35,
    asset: { asset_id: "as351", fleet_number: "351", generator_size_kva: 35, asset_name: "HIMOINSA HRYW-35 T5" } };
  const st = R.computeJobStatus(NEX1707(), [row], []);
  const gens = st.requirements.filter((r) => r.kind === "generator");
  assert.equal(gens.length, 1, "the Nexy unit and its board row are one machine");
  assert.equal(gens[0].alloc.allocation_id, "b1");
  assert.equal(st.generatorSize, "35 kVA");
});

test("the unit keeps its own dates: out a day before the job", () => {
  const st = R.computeJobStatus(NEX1707(), [], []);
  assert.equal(st.units.length, 1);
  assert.equal(st.units[0].start, "2026-11-30");
  assert.equal(st.units[0].end, "2026-12-07");
  assert.equal(R.unitOffsetText(st.units[0], NEX1707()), "Starts 1 day before the job");
});
