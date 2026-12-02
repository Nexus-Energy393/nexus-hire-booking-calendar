/*
 * End-to-end, in a real browser: delete a line from a job, and a unit overdue
 * for service that asks for nothing.
 *
 * Justin, 3 Dec 2026: "Enable a line item to be deleted, ie: Generator
 * 20 kVA #2, Tue 1 Dec to Mon 7 Dec, 7 days. also, if a generator is to be
 * picked and it is overdue for a service, create a warning only, no notes
 * required."
 *
 * NEX-1707 as production had it that morning: three 20 kVA lines, #351 (a 35,
 * 235 h past its service) on line 1 from Nexy, lines 2 and 3 "Needed now".
 * The API is stubbed at the network layer, so what runs is the shipped
 * app.js / fleet.js / resourcing-status.js / styles.css.
 *
 *   node test/e2e/delete-line.e2e.js [/path/to/board] [/path/for/screenshots]
 */
"use strict";
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");

const ROOT = process.argv[2] || require("node:path").join(__dirname, "..", "..");
const SHOTS = process.argv[3] || "";
const PORT = 8096;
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

const DEAL = "cmx2jbj2w0005qdml43pm2z2o";
const START = day(-2), END = day(4);
const JOB = {
  id: "e2e-del", pipedriveDealId: DEAL, crmDealId: DEAL, jobNumber: "NEX-1707",
  customer: "K Property Group", contact: "Sam Site", contactPhone: "0400 000 003",
  site: "12 Example Street", suburb: "Carrum Downs", state: "VIC", jobType: "general-hire",
  status: "confirmed", dealOwner: "Justin Mace", generatorSize: "20kVA", generatorQty: 3,
  generatorLines: ["20kVA Generator Hire - 60hr - Weekly Rate"],
  generatorUnits: [
    { kva: 20, line: "20kVA Generator Hire - 60hr - Weekly Rate", start: null, end: null },
    { kva: null, line: "Delivery or collection of a trailer generator (per trip)", start: null, end: null },
    { kva: null, line: "Delivery or collection of a trailer generator (per trip)", start: null, end: null },
  ],
  deliveryRequired: true, startDate: START, endDate: END, durationDays: 7,
  allocatedUnits: [{ fleetNumber: "351", label: "#351 · HIMOINSA HRYW-35 T5 · 35 kVA", kva: 35, status: "OUT", start: day(-3), end: END }],
};
const OVERDUE = { state: "overdue", severity: "critical", hoursUntilDue: -235, nextServiceDueHours: 1245, currentEngineHours: 1480 };
const FLEET = {
  as351: { asset_id: "as351", fleet_number: "351", asset_name: "35kVA Diesel Generator - Trailer Mounted", generator_size_kva: 35, current_engine_hours: 1480, service: OVERDUE },
  as202: { asset_id: "as202", fleet_number: "202", asset_name: "20kVA Diesel Generator - Trailer Mounted", generator_size_kva: 20, current_engine_hours: 912,
           service: { state: "overdue", severity: "critical", hoursUntilDue: -12, nextServiceDueHours: 900 } },
  as201: { asset_id: "as201", fleet_number: "201", asset_name: "20kVA Diesel Generator - Trailer Mounted", generator_size_kva: 20, current_engine_hours: 300,
           service: { state: "ok", severity: "none", hoursUntilDue: 140, nextServiceDueHours: 440 } },
};

let allocations, acks, log, mode, job, seq;
function reset() { allocations = []; acks = []; log = []; mode = "up"; job = JSON.parse(JSON.stringify(JOB)); seq = 0; }
function boardRow(id, asset, body) {
  return { allocation_id: id, pipedrive_deal_id: DEAL, asset_id: asset.asset_id, stock_item_id: null, allocation_status: "allocated", dispatch_status: "",
    hire_start: body.hire_start || START, hire_end: body.hire_end || END, override_note: body.override_note || null,
    fleet_number: asset.fleet_number, generator_size_kva: asset.generator_size_kva, asset_name: asset.asset_name,
    asset: Object.assign({}, asset), service: asset.service };
}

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
      log.push({ method: req.method(), name: name, query: Object.fromEntries(q), body: body, token: req.headers()["x-fleet-admin-token"] || "" });
    }
    if (name === "bookings") return json(200, { ok: true, count: 1, bookings: [job] });
    if (name === "allocations") {
      if (req.method() === "POST") {
        const asset = FLEET[body.asset_id];
        if (!asset) return json(404, { ok: false, error: "Asset not found." });
        const row = boardRow("b" + (++seq), asset, body);
        allocations.push(row);
        const out = { ok: true, allocation: row, nexy: "skipped" };
        if (asset.service.state === "overdue") { out.warning = "#" + asset.fleet_number + " is overdue for service by " + Math.abs(asset.service.hoursUntilDue) + " h."; out.service = asset.service; }
        return json(201, out);
      }
      if (req.method() === "PATCH") {
        const id = q.get("id");
        allocations = allocations.map((a) => a.allocation_id !== id ? a : Object.assign({}, a, body));
        return json(200, { ok: true, allocation: allocations.find((a) => a.allocation_id === id) });
      }
      return json(200, { ok: true, allocations: allocations });
    }
    if (name === "jobsheet") {
      const asked = String(q.get("fleet") || "").split(",").filter(Boolean);
      const serviceByFleet = {};
      asked.forEach((f) => { Object.values(FLEET).forEach((a) => { if (a.fleet_number === f) serviceByFleet[f] = a.service; }); });
      if (req.method() === "GET") return json(200, { ok: true, dbConfigured: true, writesEnabled: true, engineHours: [], allocations: allocations, serviceByFleet: serviceByFleet });
      return json(200, { ok: true });
    }
    if (name === "availability") {
      const taken = allocations.filter((a) => a.allocation_status !== "released").map((a) => a.asset_id);
      return json(200, { ok: true, dbConfigured: true, kind: "generator", conflicted: [], crossHireRequired: false,
        available: Object.values(FLEET).filter((a) => taken.indexOf(a.asset_id) < 0) });
    }
    if (name === "acknowledgements") {
      if (req.method() === "GET") return json(200, { ok: true, acknowledgements: acks });
      if (mode === "down") return json(500, { ok: false, error: "The fleet database did not answer." });
      if (req.method() === "POST") {
        const row = { deal_id: body.dealId, warning_key: body.key, warning_text: body.text, note: body.note, acknowledged_by: body.by, acknowledged_at: new Date().toISOString() };
        acks = acks.filter((a) => !(a.deal_id === row.deal_id && a.warning_key === row.warning_key)).concat([row]);
        return json(200, { ok: true, acknowledgement: row });
      }
      if (req.method() === "DELETE") {
        acks = acks.filter((a) => !(a.deal_id === q.get("dealId") && a.warning_key === q.get("key")));
        return json(200, { ok: true });
      }
    }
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
  const context = await browser.newContext({ viewport: { width: width, height: height }, deviceScaleFactor: 2, timezoneId: "Australia/Melbourne", locale: "en-AU",
    hasTouch: width < 700, isMobile: width < 700 });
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
  await s.page.waitForSelector("#jsEquipmentHolder table.js-equip", { timeout: 15000 });
  await s.page.waitForTimeout(500);
}
const settle = (s) => s.page.waitForFunction(() => {
  const r = document.querySelector("#jsEquipmentHolder .js-resourcing");
  return r && !r.classList.contains("is-refreshing") && !document.querySelector("#jsEquipmentHolder .js-line-del:disabled, #jsEquipmentHolder .js-line-back:disabled");
}, null, { timeout: 8000 }).then(() => s.page.waitForTimeout(200));
const genLines = (s) => s.page.$$eval("#jsEquipmentHolder table.js-equip tbody tr[data-slot-row], #jsEquipmentHolder table.js-equip tbody tr.is-returned", (rows) => rows.map((r) => ({
  item: r.querySelector("td").innerText.replace(/\s+/g, " ").trim(),
  allocated: r.querySelectorAll("td")[2].innerText.replace(/\s+/g, " ").trim(),
  status: r.querySelectorAll("td")[3].innerText.replace(/\s+/g, " ").trim(),
  buttons: Array.from(r.querySelectorAll("td.js-actions-col button")).map((b) => b.textContent.trim()),
})));
const removed = (s) => s.page.$$eval("#jsEquipmentHolder .rs-removed-row", (rows) => rows.map((r) => r.innerText.replace(/\s+/g, " ").trim()));
const sheetText = (s) => s.page.$eval("#jsEquipmentHolder", (e) => e.innerText.replace(/\s+/g, " "));
const hero = (s) => s.page.$eval("#jsHeroHolder", (e) => e.innerText.replace(/\s+/g, " "));
const pill = (s) => s.page.$eval("#jsStatusPill", (e) => e.textContent.trim());
const delBtn = (s, n) => s.page.locator("#jsEquipmentHolder table.js-equip tbody tr[data-slot-row]").nth(n).locator(".js-line-del");
const shot = async (s, name, sel) => {
  if (!SHOTS) return;
  if (sel) await s.page.locator(sel).first().evaluate((e) => e.scrollIntoView({ block: "center" }));
  await s.page.waitForTimeout(250);
  await s.page.screenshot({ path: SHOTS + "/" + name + ".png" });
};
const overflow = (s) => s.page.evaluate(function () {
  const m = document.querySelector(".modal.jobsheet-modal");
  return m ? m.scrollWidth - m.clientWidth : 0;
});
const posts = (name, method) => log.filter((l) => l.name === name && l.method === (method || "POST"));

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

    await step("the job as it stood: three 20 kVA lines, and only the empty ones can be deleted", async () => {
      const rows = await genLines(s);
      assert.deepEqual(rows.map((r) => r.item.split(" 20 kVA")[1].trim().slice(0, 2)), ["#1", "#2", "#3"]);
      assert.match(rows[0].allocated, /#351/);
      assert.ok(rows[0].buttons.indexOf("Delete") < 0, "a line with a unit on it must not offer Delete");
      assert.deepEqual(rows[1].buttons, ["Allocate generator", "Cross-hire", "Delete"]);
      assert.deepEqual(rows[2].buttons, ["Allocate generator", "Cross-hire", "Delete"]);
      assert.equal(await pill(s), "Part allocated");
    });
    await shot(s, "1-three-lines-dark", "#jsEquipmentHolder");

    await step("#351 is flagged overdue before it is picked: amber, with the hours, asking for nothing", async () => {
      const rows = await genLines(s);
      assert.match(rows[0].allocated, /Service overdue 235h/);
      const warn = await s.page.$eval("#jsEquipmentHolder .js-svc-warn", (e) => ({ text: e.innerText.replace(/\s+/g, " ").trim(), cls: e.className }));
      assert.equal(warn.text, "#351 is overdue for service by 235 h. Warning only. It can still be picked and sent.");
      assert.match(warn.cls, /rs-alert warn/);
      assert.ok(!/crit/.test(warn.cls), "it is a warning, not a stop");
      assert.ok(!/override/i.test(await sheetText(s)), "nothing on the sheet asks for an override note");
    });

    await step("ticking Picked on the overdue unit just picks it: no note, no question", async () => {
      await s.page.locator('#jsEquipmentHolder input[data-act="pick-crm"]').check();
      await s.page.waitForSelector('#jsEquipmentHolder input[data-act="pick"]:checked', { timeout: 8000 });
      const made = posts("allocations", "POST");
      assert.equal(made.length, 1);
      assert.equal(made[0].body.asset_id, "as351");
      assert.ok(made[0].body.override_note == null, "an override note was sent: " + made[0].body.override_note);
      assert.deepEqual(posts("allocations", "PATCH").map((l) => l.body), [{ dispatch_status: "picked" }]);
      assert.deepEqual(s.dialogs, [], "a dialog opened: " + JSON.stringify(s.dialogs));
      // Still said, now from the board row itself.
      assert.equal(await s.page.$$eval("#jsEquipmentHolder .js-svc-warn", (e) => e.length), 1);
    });

    await step("Delete asks for a second tap, and an unconfirmed tap puts itself back", async () => {
      await delBtn(s, 2).click();
      assert.equal(await delBtn(s, 2).textContent(), "Tap again to delete");
      assert.equal(posts("acknowledgements").length, 0, "one tap must not delete");
      assert.equal((await genLines(s)).length, 3);
      await s.page.waitForTimeout(5300);
      assert.equal(await delBtn(s, 2).textContent(), "Delete");
    });

    await step("deleting line 3 takes it off, signs it, and offers the way back", async () => {
      await delBtn(s, 2).click();
      await delBtn(s, 2).click();
      await s.page.waitForSelector("#jsEquipmentHolder .rs-removed-row", { timeout: 8000 });
      await settle(s);
      const sent = posts("acknowledgements");
      assert.equal(sent.length, 1);
      assert.equal(sent[0].body.dealId, DEAL);
      assert.equal(sent[0].body.key, "line-removed:gen:20:-:-:of3:1");
      assert.equal(sent[0].body.by, "Jo Yard");
      assert.match(sent[0].body.text, /^Generator 20 kVA #3, /);
      assert.equal(sent[0].token, "e2e-token");
      const rows = await genLines(s);
      assert.equal(rows.length, 2);
      const gone = await removed(s);
      assert.equal(gone.length, 1);
      assert.match(gone[0], /^Deleted Generator 20 kVA #3, .* by Jo Yard, .* Put back$/i);
      assert.match(await sheetText(s), /Taken off this jobsheet only\. The deal and its quote in Nexy are unchanged\./);
    });
    await shot(s, "2-one-deleted-dark", "#jsEquipmentHolder");

    await step("deleting line 2 leaves one line, which cannot be deleted, and the job stops waiting", async () => {
      await delBtn(s, 1).click();
      await delBtn(s, 1).click();
      await s.page.waitForFunction(() => document.querySelectorAll("#jsEquipmentHolder .rs-removed-row").length === 2, null, { timeout: 8000 });
      await settle(s);
      assert.equal(posts("acknowledgements")[1].body.key, "line-removed:gen:20:-:-:of3:2");
      const rows = await genLines(s);
      assert.equal(rows.length, 1);
      assert.match(rows[0].item, /^Generator 20 kVA(?! #)/, "one line needs no number");
      assert.ok(rows[0].buttons.indexOf("Delete") < 0);
      assert.equal(await s.page.$$eval("#jsEquipmentHolder .js-line-del", (e) => e.length), 0);
      assert.notEqual(await pill(s), "Part allocated");
      assert.ok(!/to fill/.test(await hero(s)), "Job Control still wants a machine: " + (await hero(s)));
    });

    await step("the calendar behind the sheet counts one generator too", async () => {
      const row = await s.page.$eval('[data-deal-id="' + DEAL + '"]', (e) => e.innerText.replace(/\s+/g, " "));
      assert.ok(!/3 gens/.test(row), row);
    });

    await step("Put back returns the line, and its record goes", async () => {
      await s.page.locator("#jsEquipmentHolder .js-line-back").first().click();
      await s.page.waitForFunction(() => document.querySelectorAll("#jsEquipmentHolder .rs-removed-row").length === 1, null, { timeout: 8000 });
      await settle(s);
      const del = posts("acknowledgements", "DELETE");
      assert.equal(del.length, 1);
      assert.equal(del[0].query.dealId, DEAL);
      assert.match(del[0].query.key, /^line-removed:gen:20:-:-:of3:[12]$/);
      assert.equal((await genLines(s)).length, 2);
      assert.equal(await pill(s), "Part allocated");
    });

    await step("if the board cannot save it, the line stays and the sheet says so", async () => {
      mode = "down";
      await delBtn(s, 1).click();
      await delBtn(s, 1).click();
      await s.page.waitForSelector("#jsEquipmentHolder .rs-line-msg.err:not([hidden])", { timeout: 8000 });
      assert.match(await s.page.$eval("#jsEquipmentHolder .rs-line-msg", (e) => e.textContent), /^Not deleted\. The fleet database did not answer\./);
      assert.equal((await genLines(s)).length, 2);
      assert.equal(await delBtn(s, 1).textContent(), "Delete");
      assert.equal(await delBtn(s, 1).isDisabled(), false);
      mode = "up";
    });

    await step("the picker shows a unit is overdue before it is chosen, and allocates it with nothing asked", async () => {
      await s.page.locator('#jsEquipmentHolder tr[data-slot-row="1"] button[data-act="alloc-gen"]').click();
      await s.page.waitForSelector("#allocList .alloc-opt", { timeout: 8000 });
      const opts = await s.page.$$eval("#allocList .alloc-opt", (els) => els.map((e) => e.innerText.replace(/\s+/g, " ").trim()));
      const o202 = opts.find((o) => /#202/.test(o));
      assert.match(o202, /Service overdue 12h/);
      assert.ok(!/Service overdue/.test(opts.find((o) => /#201/.test(o))));
      const before = posts("allocations", "POST").length;
      await s.page.locator('#allocList .alloc-opt:has-text("#202") button[data-alloc]').click();
      await s.page.waitForFunction(() => !document.querySelector("#allocList"), null, { timeout: 8000 });
      await settle(s);
      const made = posts("allocations", "POST").slice(before);
      assert.equal(made.length, 1);
      assert.equal(made[0].body.asset_id, "as202");
      assert.ok(made[0].body.override_note == null);
      assert.deepEqual(s.dialogs, []);
      const warns = await s.page.$$eval("#jsEquipmentHolder .js-svc-warn", (els) => els.map((e) => e.innerText.replace(/\s+/g, " ").trim()));
      assert.deepEqual(warns, ["#351 is overdue for service by 235 h. Warning only. It can still be picked and sent.",
                               "#202 is overdue for service by 12 h. Warning only. It can still be picked and sent."]);
    });
    await shot(s, "3-overdue-warning-dark", "#jsEquipmentHolder");

    await step("marking the job ready with an overdue unit on it asks nothing and writes no note", async () => {
      /* The job is inside its hire dates, so its status reads On Hire either
         way; what is being proved is what the button SENDS, and that nothing
         is asked. It used to stop for an override note here. */
      const before = posts("allocations", "PATCH").length;
      await s.page.locator("#jsReadyBtn").click();
      const deadline = Date.now() + 8000;
      while (posts("allocations", "PATCH").length === before && Date.now() < deadline) await s.page.waitForTimeout(100);
      await settle(s);
      const sent = posts("allocations", "PATCH").slice(before);
      assert.deepEqual(sent.map((l) => l.body), [{ dispatch_status: "ready" }]);
      assert.deepEqual(s.dialogs, []);
      assert.equal(allocations.find((a) => a.asset_id === "as351").dispatch_status, "ready");
    });

    await step("a deletion is still there after the page is loaded again", async () => {
      await s.page.reload({ waitUntil: "load" });
      await s.page.waitForTimeout(900);
      await openJob(s);
      assert.equal((await genLines(s)).length, 2);
      assert.equal((await removed(s)).length, 1);
    });

    await step("no script errors, no browser prompts", async () => {
      assert.deepEqual(s.errors, []);
      assert.deepEqual(s.dialogs, []);
    });
    await s.context.close();

    /* ---------------- phone, light ---------------- */
    reset();
    s = await screen(browser, "light", 390, 844);
    await openJob(s);

    await step("phone: nothing is wider than the screen, and Delete is thumb sized on its own row", async () => {
      assert.ok((await overflow(s)) <= 1, "the sheet scrolls sideways by " + (await overflow(s)) + "px");
      const box = await delBtn(s, 1).boundingBox();
      assert.ok(box.height >= 44, "Delete is " + box.height + "px tall");
      assert.ok(box.width >= 200, "Delete should have the row to itself, it is " + box.width + "px wide");
      const alloc = await s.page.locator('#jsEquipmentHolder tr[data-slot-row="1"] button[data-act="alloc-gen"]').boundingBox();
      assert.ok(box.y >= alloc.y + alloc.height - 1, "Delete sits beside Allocate, where a thumb would hit it");
    });
    await shot(s, "4-phone-lines", '#jsEquipmentHolder tr[data-slot-row="1"]');

    await step("phone: the service warning reads in full", async () => {
      const w = await s.page.locator("#jsEquipmentHolder .js-svc-warn").boundingBox();
      assert.ok(w.width <= 390);
      assert.match(await s.page.$eval("#jsEquipmentHolder .js-svc-warn", (e) => e.innerText), /#351 is overdue for service by 235 h\./);
    });

    await step("phone: two taps delete a line, and Put back is thumb sized", async () => {
      await delBtn(s, 2).tap();
      assert.equal(await delBtn(s, 2).textContent(), "Tap again to delete");
      await delBtn(s, 2).tap();
      await s.page.waitForSelector("#jsEquipmentHolder .rs-removed-row", { timeout: 8000 });
      await settle(s);
      assert.equal((await genLines(s)).length, 2);
      const back = await s.page.locator("#jsEquipmentHolder .js-line-back").boundingBox();
      assert.ok(back.height >= 44, "Put back is " + back.height + "px tall");
      assert.ok((await overflow(s)) <= 1);
    });
    await shot(s, "5-phone-deleted", "#jsEquipmentHolder .rs-removed");

    await step("phone: a double tap on the confirm is one delete, not two", async () => {
      const before = posts("acknowledgements").length;
      await delBtn(s, 1).tap();
      await Promise.all([delBtn(s, 1).tap().catch(() => {}), delBtn(s, 1).tap({ timeout: 800 }).catch(() => {})]);
      await s.page.waitForFunction(() => document.querySelectorAll("#jsEquipmentHolder .rs-removed-row").length === 2, null, { timeout: 8000 });
      await settle(s);
      assert.equal(posts("acknowledgements").length - before, 1);
      assert.equal((await genLines(s)).length, 1);
    });

    await step("phone: no script errors, no browser prompts", async () => {
      assert.deepEqual(s.errors, []);
      assert.deepEqual(s.dialogs, []);
    });
    await s.context.close();

    /* ---------------- the office screen: somebody else deletes ---------------- */
    reset();
    s = await screen(browser, "light", 1366, 820);
    const rowText = () => s.page.$eval('[data-deal-id="' + DEAL + '"]', (e) => e.innerText.replace(/\s+/g, " "));
    await step("a line deleted on another screen comes off this one at its next refresh", async () => {
      assert.match(await rowText(), /3 gens/);
      /* The yard tablet deletes two lines. This screen has not been told. */
      ["1", "2"].forEach((n) => acks.push({ deal_id: DEAL, warning_key: "line-removed:gen:20:-:-:of3:" + n, warning_text: "Generator 20 kVA #3",
        note: "Line deleted on the jobsheet", acknowledged_by: "Yard Tablet", acknowledged_at: new Date().toISOString() }));
      await s.page.locator("#refreshBtn").click();
      await s.page.waitForFunction((id) => !/3 gens/.test(document.querySelector('[data-deal-id="' + id + '"]').innerText), DEAL, { timeout: 8000 });
      assert.ok(!/gens/.test(await rowText()), await rowText());
      await openJob(s);
      assert.equal((await genLines(s)).length, 1);
      const gone = await removed(s);
      assert.equal(gone.length, 2);
      assert.match(gone[0], /by Yard Tablet/);
      /* And when they put one back, it returns here too. */
      acks.pop();
      await s.page.locator(".modal-close, #modalClose").first().click().catch(() => {});
      await s.page.locator("#refreshBtn").click();
      await s.page.waitForFunction((id) => /2 gens/.test(document.querySelector('[data-deal-id="' + id + '"]').innerText), DEAL, { timeout: 8000 });
      assert.deepEqual(s.errors, []);
    });
    await s.context.close();
  } finally {
    await browser.close();
    srv.kill();
  }
  console.log("\n  " + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
