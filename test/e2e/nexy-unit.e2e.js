/*
 * End-to-end, in a real browser: a unit allocated in Nexy, on the jobsheet.
 *
 * Justin, 30 Nov 2026: "investigate an fix these ongoing errors in the nexy
 * job sheet. I have allocated the #351 but we have all these 20kva sets on
 * the list".
 *
 * NEX-1707, the first delivered dry hire booked online: one 20 kVA sold, #351
 * (a 35) allocated on the deal in Nexy and put on hire a day early. Nexy's
 * feed counted the two delivery fees as generators ("Delivery or collection
 * of a trailer generator"), so the sheet drew "Generator 20 kVA #1, #2, #3"
 * with two of them not allocated. The count is fixed in Nexy (src/lib/
 * hire-calendar.ts). What is held here is this board's half:
 *   - the job as the fixed feed sends it reads as ONE generator, allocated;
 *   - the hours line says the unit is here from Nexy and how to record on it,
 *     instead of "Allocate a generator" under a row that reads Allocated;
 *   - "Allocate on board" allocates the unit Nexy named, in one tap, rather
 *     than opening the whole fleet to pick the same unit again.
 * The API is stubbed at the network layer, so what runs is the shipped
 * app.js / fleet.js / resourcing-status.js / styles.css.
 *
 *   node test/e2e/nexy-unit.e2e.js [/path/to/board] [/path/for/screenshots]
 */
"use strict";
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");

const ROOT = process.argv[2] || require("node:path").join(__dirname, "..", "..");
const SHOTS = process.argv[3] || "";
const PORT = 8098;
const BASE = "http://127.0.0.1:" + PORT;

let pass = 0, fail = 0;
async function step(name, fn) {
  try { await fn(); pass++; console.log("  ok   " + name); }
  catch (e) { fail++; console.log("  FAIL " + name + "\n       " + (e && e.message)); }
}
function day(offset) {
  const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + offset);
  const p = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}

const DEAL = "cmnexyunit0001";
/* The job starts tomorrow; #351 went out today, a day early. */
const OUT = day(0), START = day(1), END = day(7);
const JOB = {
  id: "e2e-nu", pipedriveDealId: DEAL, crmDealId: DEAL, jobNumber: "NEX-1707",
  customer: "K Property Group", contact: "Kim Hirer", contactPhone: "0400 000 007",
  site: "Mount Martha VIC 3934, Australia", suburb: "Mount Martha", state: "VIC", jobType: "general-hire",
  status: "confirmed", dealOwner: "Justin Mace", generatorSize: "20kVA", generatorQty: 1,
  generatorLines: ["20kVA Generator Hire - 60hr - Weekly Rate"],
  generatorUnits: [{ kva: 20, line: "20kVA Generator Hire - 60hr - Weekly Rate", start: null, end: null }],
  deliveryRequired: false, outageWindow: "Morning",
  startDate: START, endDate: END, durationDays: 7,
  allocatedUnits: [{ fleetNumber: "351", label: "#351 · HIMOINSA HRYW-35 T5 · 35 kVA", kva: 35, status: "OUT", start: OUT, end: END }],
};
/* What Nexy sent until 30 Nov: the two delivery fees counted as generators. */
const OLD_FEED = { generatorQty: 3, generatorUnits: [JOB.generatorUnits[0], { kva: null, line: "Delivery or collection of a trailer generator (per trip)", start: null, end: null }, { kva: null, line: "Delivery or collection of a trailer generator (per trip)", start: null, end: null }] };

const ASSET_351 = { asset_id: "as351", fleet_number: "351", generator_size_kva: 35, current_engine_hours: 412.5, asset_name: "HIMOINSA HRYW-35 T5", status: "available" };
const ASSET_201 = { asset_id: "as201", fleet_number: "201", generator_size_kva: 20, current_engine_hours: 1890, asset_name: "Himoinsa 20 kVA three-phase", status: "available" };
const boardRow = (id, body) => ({
  allocation_id: id, pipedrive_deal_id: DEAL, asset_id: "as351", stock_item_id: null, allocation_status: "allocated",
  dispatch_status: "", hire_start: body.hire_start, hire_end: body.hire_end, fleet_number: "351", generator_size_kva: 35,
  asset_name: ASSET_351.asset_name, override_note: body.override_note || null,
  asset: ASSET_351, service: { state: "ok", hoursUntilDue: 180 },
});

let allocations, hours, log, job, boardKnowsUnit;
function reset() { allocations = []; hours = []; log = []; job = JSON.parse(JSON.stringify(JOB)); boardKnowsUnit = true; }

async function installRoutes(page) {
  await page.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.hostname !== "127.0.0.1") return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();
    const q = url.searchParams;
    const json = (status, body) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    const name = url.pathname.slice(5);
    let body = null;
    if (req.method() !== "GET") {
      try { body = JSON.parse(req.postData() || "null"); } catch (e) { body = null; }
      log.push({ method: req.method(), name: name, query: Object.fromEntries(q), body: body });
    }
    if (name === "bookings") return json(200, { ok: true, count: 1, bookings: [job] });
    if (name === "availability") {
      log.push({ method: "GET", name: name, query: Object.fromEntries(q) });
      return json(200, { ok: true, dbConfigured: true, kind: "generator", available: boardKnowsUnit ? [ASSET_201, ASSET_351] : [ASSET_201], conflicted: [] });
    }
    if (name === "allocations") {
      if (q.get("xhireSuppliers")) return json(200, { ok: true, suppliers: [] });
      if (req.method() === "POST") {
        const rec = boardRow("b" + (allocations.length + 1), body || {});
        allocations.push(rec);
        return json(200, { ok: true, allocation: rec });
      }
      if (req.method() === "PATCH") {
        const id = q.get("id");
        allocations = allocations.map((a) => a.allocation_id !== id ? a : Object.assign({}, a, body || {}));
        return json(200, { ok: true, allocation: allocations.find((a) => a.allocation_id === id) });
      }
      return json(200, { ok: true, allocations: allocations });
    }
    if (name === "jobsheet") {
      if (req.method() === "GET") return json(200, { ok: true, dbConfigured: true, writesEnabled: true, engineHours: hours, allocations: allocations });
      return json(200, { ok: true });
    }
    if (name === "acknowledgements") return json(200, { ok: true, acknowledgements: [] });
    if (name === "staff") {
      if (q.get("action") === "allocations") return json(200, { ok: true, allocations: [] });
      if (q.get("action") === "conflicts") return json(200, { ok: true, conflicted_deal_ids: [], conflicts_by_deal: {} });
      return json(200, { ok: true, staff: [] });
    }
    if (name === "groups") return json(200, { ok: true, groups: {} });
    if (name === "dismissals") return json(200, { ok: true, dismissed: [] });
    if (name === "notes") return json(200, { ok: true, notes: {} });
    if (name === "events") return json(200, { ok: true, events: [] });
    return json(200, { ok: true });
  });
}

async function screen(browser, theme, width, height) {
  const context = await browser.newContext({ viewport: { width: width, height: height }, deviceScaleFactor: 2, timezoneId: "Australia/Melbourne", locale: "en-AU" });
  await context.addInitScript(function (t) {
    try {
      localStorage.setItem("nexusFleetAdminToken", "e2e-token");
      localStorage.setItem("nexusStaffName", "Jo Yard");
      localStorage.setItem("nexus-theme", t);
    } catch (e) {}
  }, theme || "light");
  const page = await context.newPage();
  const s = { context, page, dialogs: [], errors: [] };
  page.on("pageerror", function (e) { s.errors.push(String(e)); });
  page.on("dialog", async function (d) { s.dialogs.push({ type: d.type(), message: d.message() }); try { await d.dismiss(); } catch (e) {} });
  await installRoutes(page);
  await page.goto(BASE + "/", { waitUntil: "load" });
  await page.waitForTimeout(900);
  return s;
}
async function openJob(s) {
  await s.page.evaluate(function (id) { location.hash = "#/jobsheet/" + id; }, DEAL);
  await s.page.waitForSelector("#jsEquipmentHolder .js-equip tbody tr", { timeout: 15000 });
  await s.page.waitForTimeout(500);
}
const rows = (s) => s.page.$$eval("#jsEquipmentHolder .js-equip tbody tr", (els) => els.map((e) => e.innerText.replace(/\s+/g, " ").trim()));
const equip = (s) => s.page.$eval("#jsEquipmentHolder", (e) => e.innerText.replace(/\s+/g, " "));
const shot = async (s, name, sel) => {
  if (!SHOTS) return;
  if (sel) await s.page.locator(sel).first().evaluate((e) => e.scrollIntoView({ block: "start" }));
  await s.page.waitForTimeout(250);
  await s.page.screenshot({ path: SHOTS + "/" + name + ".png" });
};
const overflow = (s) => s.page.evaluate(function () {
  const m = document.querySelector(".modal.jobsheet-modal");
  return m ? m.scrollWidth - m.clientWidth : 0;
});

(async () => {
  const srv = spawn(process.execPath, [__dirname + "/serve.js", ROOT, String(PORT)], { stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 500));
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ["--no-sandbox"] });
  let s;
  try {
    /* ---------------- desktop, dark (as framed in Nexy) ---------------- */
    reset();
    s = await screen(browser, "dark", 1366, 820);
    await openJob(s);
    await step("one generator was sold, so the sheet lists one", async () => {
      const r = await rows(s);
      assert.equal(r.length, 1, "rows: " + JSON.stringify(r));
      assert.match(r[0], /^Generator 20 kVA /);
      assert.doesNotMatch(r[0], /#1\b/, "a single generator is not numbered");
      assert.match(r[0], /#351/);
      assert.match(r[0], /from Nexy/);
      assert.match(r[0], /Allocated/);
      assert.doesNotMatch(await equip(s), /not allocated/i);
    });
    await step("it says the unit is here from Nexy, not to allocate a generator", async () => {
      const t = await equip(s);
      assert.doesNotMatch(t, /Allocate a generator to record engine hours/);
      assert.match(t, /#351 is on this job from Nexy/);
      assert.match(t, /Allocate on board/);
    });
    await step("the unit's own dates are said: out a day before the job", async () => {
      const r = await rows(s);
      assert.match(r[0], /On hire/);
      assert.match(r[0], /Starts 1 day before the job/);
    });
    await shot(s, "1-nexy-unit-dark", ".js-card-alloc");

    await step("Allocate on board allocates the unit Nexy named, in one tap", async () => {
      await s.page.click('#jsEquipmentHolder [data-act="alloc-crm"]');
      await s.page.waitForSelector("#jsEquipmentHolder .rs-gtable", { timeout: 8000 });
      assert.equal(await s.page.$$eval(".fleet-modal, .fm-overlay", (e) => e.length), 0, "it opened the fleet picker instead");
      const posts = log.filter((l) => l.method === "POST" && l.name === "allocations");
      assert.equal(posts.length, 1, "allocations made: " + posts.length);
      assert.equal(posts[0].body.asset_id, "as351");
      assert.equal(posts[0].body.pipedrive_deal_id, DEAL);
      /* The unit's own window (it went out a day early), not the job's. */
      assert.equal(posts[0].body.hire_start, OUT);
      assert.equal(posts[0].body.hire_end, END);
      /* A 35 on a 20 kVA sale is written down, as the picker does. */
      assert.match(posts[0].body.override_note || "", /Size substitution: 35 kVA allocated \(requested 20 kVA\)/);
      const r = await rows(s);
      assert.equal(r.length, 1, "still one generator: " + JSON.stringify(r));
      assert.doesNotMatch(r[0], /from Nexy/);
      assert.match(r[0], /Change/);
      assert.match(await equip(s), /Engine hours & fuel/i);
      assert.match(await equip(s), /#351 35 kVA 412\.5 h/, "the unit has its hours and fuel row");
    });
    await shot(s, "2-on-board-dark", ".js-card-alloc");
    await step("no script errors, no browser prompts", async () => {
      assert.deepEqual(s.errors, []);
      assert.deepEqual(s.dialogs, []);
    });
    await s.context.close();

    /* ---------------- a unit the board has never heard of ---------------- */
    reset(); boardKnowsUnit = false;
    s = await screen(browser, "light", 1366, 820);
    await openJob(s);
    await step("a unit the board does not hold is said plainly, and nothing is written", async () => {
      await s.page.click('#jsEquipmentHolder [data-act="alloc-crm"]');
      await s.page.waitForTimeout(700);
      assert.equal(s.dialogs.length, 1);
      assert.match(s.dialogs[0].message, /#351 is booked in Nexy but the board has no asset with that fleet number/);
      assert.equal(log.filter((l) => l.method === "POST" && l.name === "allocations").length, 0);
      const r = await rows(s);
      assert.match(r[0], /from Nexy/);
    });
    await s.context.close();

    /* ---------------- ticking Picked still does both ---------------- */
    reset();
    s = await screen(browser, "light", 1366, 820);
    await openJob(s);
    await step("ticking Picked on a Nexy unit still allocates it on the board and picks it", async () => {
      await s.page.click('#jsEquipmentHolder [data-act="pick-crm"]');
      await s.page.waitForSelector("#jsEquipmentHolder .rs-gtable", { timeout: 8000 });
      const posts = log.filter((l) => l.method === "POST" && l.name === "allocations");
      const patches = log.filter((l) => l.method === "PATCH" && l.name === "allocations");
      assert.equal(posts.length, 1);
      assert.equal(posts[0].body.asset_id, "as351");
      assert.equal(patches.length, 1);
      assert.equal(patches[0].body.dispatch_status, "picked");
      assert.equal(await s.page.$eval('#jsEquipmentHolder [data-act="pick"]', (e) => e.checked), true);
      assert.deepEqual(s.dialogs, []);
    });
    await s.context.close();

    /* ---------------- the feed as it was: the board draws what it is told ---------------- */
    reset(); Object.assign(job, JSON.parse(JSON.stringify(OLD_FEED)));
    s = await screen(browser, "dark", 1366, 820);
    await openJob(s);
    await step("(for the record) the old feed's three units drew three slots", async () => {
      const r = await rows(s);
      assert.equal(r.length, 3);
      assert.match(r[1], /Generator 20 kVA #2 .*not allocated/);
    });
    await shot(s, "0-old-feed-dark", ".js-card-alloc");
    await s.context.close();

    /* ---------------- phone ---------------- */
    reset();
    s = await screen(browser, "light", 390, 844);
    await openJob(s);
    await step("phone: one generator, nothing wider than the screen", async () => {
      const r = await rows(s);
      assert.equal(r.length, 1);
      assert.match(r[0], /#351/);
      assert.ok((await overflow(s)) <= 1, "the sheet scrolls sideways by " + (await overflow(s)) + "px");
    });
    await step("phone: Allocate on board works in one tap, and a second tap cannot double it", async () => {
      const b = s.page.locator('#jsEquipmentHolder [data-act="alloc-crm"]');
      await b.scrollIntoViewIfNeeded();
      /* Two taps as fast as a thumb can: the button is off after the first. */
      await b.dispatchEvent("click");
      await b.dispatchEvent("click").catch(() => {});
      await s.page.waitForSelector("#jsEquipmentHolder .rs-gtable", { timeout: 8000 });
      await s.page.waitForTimeout(400);
      assert.equal(log.filter((l) => l.method === "POST" && l.name === "allocations").length, 1, "one unit, one board row");
      assert.equal((await rows(s)).length, 1);
    });
    await shot(s, "3-phone-light", ".js-card-alloc");
    await step("phone: no script errors, no browser prompts", async () => {
      assert.deepEqual(s.errors, []);
      assert.deepEqual(s.dialogs, []);
    });
    await s.context.close();
  } finally {
    await browser.close();
    srv.kill();
  }
  console.log("\n  " + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})();
