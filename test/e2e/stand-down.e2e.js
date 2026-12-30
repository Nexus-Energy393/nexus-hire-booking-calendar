/*
 * End-to-end, in a real browser: a stood down hire reads as stood down.
 *
 * Justin, 30 Dec 2026: "Do you want me to build the hire board and client
 * portal display next?" "yes". Nexy sends each job's stand downs in the feed
 * as dates (standDowns: [{ start, end, restart }]).
 *
 * What only a browser can prove:
 *   1. the row says "Stood down until <the day hire restarts>" in full, at
 *      office width and on a phone: the date is the point, so it is never cut;
 *   2. the stood down days are hatched inside the bar, edge to edge with the
 *      day lines, and only those days;
 *   3. the hatch sits under the bar's words and a click on it still opens the
 *      job, whose sheet says it is stood down;
 *   4. a job with no stand down is untouched;
 *   5. the List and Day views say the same thing.
 *
 * NOT part of `npm test`: it needs Playwright and a Chromium.
 *   node test/e2e/stand-down.e2e.js [/path/to/board]
 * Set E2E_CHANNEL=chrome to drive an installed Chrome instead of Playwright's.
 */
"use strict";
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const path = require("node:path");

const ROOT = process.argv[2] || path.join(__dirname, "..", "..");
const PORT = 8097;
const BASE = "http://127.0.0.1:" + PORT;

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log("  ok   " + name); }
  catch (e) { fail++; console.log("  FAIL " + name + "\n       " + String(e.message).split("\n")[0]); }
}

/* Local dates, the way the board reads them. */
function ymd(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
function plus(n) { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + n); return d; }
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const short = (d) => WD[d.getDay()] + " " + d.getDate() + " " + MON[d.getMonth()];

const BOOKING = (over) => Object.assign({
  id: "b", pipedriveDealId: "d", jobNumber: "NEX-1", customer: "Job", suburb: "Preston", site: "",
  jobType: "general", jobTypeLabel: "Hire", status: "confirmed", prospective: false,
  generatorSize: "20", generatorQty: 1, allocatedUnits: [], outageWindow: "", durationDays: null, standDowns: [],
}, over);

(async () => {
  /* Stood down since nine days ago, back on hire in five: it is on screen in
     the 3 Week view whatever day this runs, and starts before the first column. */
  const sdStart = plus(-9), sdEnd = plus(4), sdRestart = plus(5);
  const nextStart = plus(6), nextEnd = plus(8);
  const bookings = [
    BOOKING({ id: "stood", pipedriveDealId: "stood", jobNumber: "NEX-1707", customer: "K Property Group", startDate: ymd(plus(-12)), endDate: ymd(plus(12)),
      standDowns: [{ start: ymd(sdStart), end: ymd(sdEnd), restart: ymd(sdRestart) }] }),
    BOOKING({ id: "next", pipedriveDealId: "next", customer: "Stand down to come", startDate: ymd(plus(-2)), endDate: ymd(plus(12)),
      standDowns: [{ start: ymd(nextStart), end: ymd(nextEnd), restart: ymd(plus(9)) }] }),
    BOOKING({ id: "plain", pipedriveDealId: "plain", customer: "Plain hire", startDate: ymd(plus(-1)), endDate: ymd(plus(9)) }),
  ];
  const WANT = "Stood down until " + short(sdRestart);

  const srv = spawn("node", [path.join(__dirname, "serve.js"), ROOT, String(PORT)], { stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 600));
  const browser = await chromium.launch(process.env.E2E_CHANNEL ? { channel: process.env.E2E_CHANNEL, args: ["--no-sandbox"] } : {});
  const errors = [];
  async function open(width, height) {
    const page = await browser.newPage({ viewport: { width, height } });
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.route("**/api/**", (route) => {
      const body = route.request().url().includes("/api/bookings")
        ? { ok: true, count: bookings.length, bookings }
        : { ok: true, items: [], events: [], groups: [], allocations: [], dismissals: [], acknowledgements: [], staff: [], assets: [] };
      return route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
    });
    await page.goto(BASE + "/");
    await page.waitForSelector('.tl-row[data-deal-id="stood"]', { timeout: 15000 });
    await page.click('#viewTabs .tab[data-view="fortnight"]');
    await page.waitForSelector('.tl-row[data-deal-id="stood"]');
    return page;
  }
  const measure = (page) => page.evaluate(() => {
    const row = (id) => document.querySelector('.tl-row[data-deal-id="' + id + '"]');
    const info = (id) => {
      const r = row(id);
      const cells = [].slice.call(r.querySelectorAll(".tl-cell"));
      const lbl = r.querySelector(".tl-unit-sd");
      const marks = [].slice.call(r.querySelectorAll(".tl-bar-sd")).map((m) => {
        const b = m.getBoundingClientRect();
        const cov = cells.filter((c) => { const cb = c.getBoundingClientRect(); const mid = cb.left + cb.width / 2; return mid > b.left && mid < b.right; });
        return {
          first: cov.length ? cov[0].getAttribute("data-date") : null, last: cov.length ? cov[cov.length - 1].getAttribute("data-date") : null,
          offL: cov.length ? b.left - cov[0].getBoundingClientRect().left : 99, offR: cov.length ? b.right - cov[cov.length - 1].getBoundingClientRect().right : 99,
          z: getComputedStyle(m).zIndex, pe: getComputedStyle(m).pointerEvents,
        };
      });
      return {
        label: lbl ? lbl.textContent : null, cut: lbl ? lbl.scrollWidth > lbl.clientWidth + 1 : false,
        stood: r.classList.contains("is-stood-down"), marks, title: r.querySelector(".tl-bar").title, aria: r.querySelector(".tl-bar").getAttribute("aria-label"),
        firstCell: cells[0].getAttribute("data-date"),
      };
    };
    return { stood: info("stood"), next: info("next"), plain: info("plain"), wide: document.documentElement.scrollWidth - window.innerWidth };
  });

  try {
    // ---------------------------------------------------------- the office
    const page = await open(1500, 900);
    const m = await measure(page);
    check("the row says " + WANT, () => assert.equal(m.stood.label, WANT));
    check("the row's words are not cut short", () => assert.equal(m.stood.cut, false));
    check("the row is marked as stood down", () => assert.equal(m.stood.stood, true));
    check("one hatch, over the stood down days on screen and only those", () => {
      assert.equal(m.stood.marks.length, 1);
      const firstOnScreen = ymd(sdStart) < m.stood.firstCell ? m.stood.firstCell : ymd(sdStart);
      assert.equal(m.stood.marks[0].first, firstOnScreen);
      assert.equal(m.stood.marks[0].last, ymd(sdEnd));
    });
    check("the hatch meets the day lines (within 1.5px)", () => {
      assert.ok(Math.abs(m.stood.marks[0].offL) <= 1.5, "left edge is " + m.stood.marks[0].offL.toFixed(2) + "px off");
      assert.ok(Math.abs(m.stood.marks[0].offR) <= 1.5, "right edge is " + m.stood.marks[0].offR.toFixed(2) + "px off");
      assert.ok(Math.abs(m.next.marks[0].offL) <= 1.5 && Math.abs(m.next.marks[0].offR) <= 1.5, "the upcoming one is off the day lines");
    });
    check("the hatch is under the bar's words and takes no clicks", () => {
      assert.equal(m.stood.marks[0].z, "-1");
      assert.equal(m.stood.marks[0].pe, "none");
    });
    check("the hover and the screen reader say the window in full", () => {
      const line = "Stood down " + short(sdStart) + " to " + short(sdEnd) + ", back on hire " + short(sdRestart);
      assert.ok(m.stood.title.includes(line), "hover: " + m.stood.title);
      assert.ok(m.stood.aria.includes(line), "aria: " + m.stood.aria);
    });
    check("a stand down still to come is announced, and hatched on its own days", () => {
      assert.equal(m.next.label, "Stand down from " + short(nextStart));
      assert.equal(m.next.stood, false);
      assert.equal(m.next.marks[0].first, ymd(nextStart));
      assert.equal(m.next.marks[0].last, ymd(nextEnd));
    });
    check("a job with no stand down is untouched", () => {
      assert.equal(m.plain.label, null);
      assert.equal(m.plain.marks.length, 0);
      assert.ok(!/Stood down/.test(m.plain.title));
    });

    // a click on the hatched part of the bar opens the job, and the sheet says it
    const box = await (await page.$('.tl-row[data-deal-id="stood"] .tl-bar-sd')).boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForSelector(".jh-alert.al-standdown, .js-chip.al-standdown", { timeout: 8000 }).catch(() => {});
    const sheet = await page.evaluate(() => ({
      chips: [].slice.call(document.querySelectorAll(".jh-alert.al-standdown, .js-chip.al-standdown")).map((e) => e.textContent.trim()),
      text: document.body.innerText,
    }));
    check("a click on the hatch opens the job sheet, which says it is stood down", () => {
      assert.ok(sheet.chips.length > 0, "no stand down chip on the sheet");
      assert.equal(sheet.chips[0], WANT);
      assert.ok(/On hire, stood down/.test(sheet.text), "the banner still reads as running");
    });
    await page.keyboard.press("Escape");

    await page.click('#viewTabs .tab[data-view="list"]');
    await page.waitForSelector(".data-table");
    const list = await page.evaluate(() => [].slice.call(document.querySelectorAll(".data-row")).map((r) => ({ cust: r.children[1].textContent, sd: r.querySelector(".list-sd") ? r.querySelector(".list-sd").textContent : null })));
    check("the List view says it under the status", () => {
      assert.equal(list.find((r) => r.cust === "K Property Group").sd, WANT);
      assert.equal(list.find((r) => r.cust === "Plain hire").sd, null);
    });

    await page.click('#viewTabs .tab[data-view="day"]');
    await page.waitForSelector(".day-wrap");
    const day = await page.evaluate(() => [].slice.call(document.querySelectorAll(".booking-card")).map((c) => ({ cust: c.querySelector(".bc-cust").textContent, sd: c.querySelector(".bc-stand-down") ? c.querySelector(".bc-stand-down").textContent : null })));
    check("the Day view says it on the day's card", () => {
      assert.equal(day.find((r) => r.cust === "K Property Group").sd, "Stood down " + short(sdStart) + " to " + short(sdEnd) + ", back on hire " + short(sdRestart));
      assert.equal(day.find((r) => r.cust === "Plain hire").sd, null);
      assert.equal(day.find((r) => r.cust === "Stand down to come").sd, null); // not stood down today
    });
    await page.close();

    // ------------------------------------------------------------ a phone
    const phone = await open(390, 844);
    const pm = await measure(phone);
    check("on a phone the row still says it in full", () => {
      assert.equal(pm.stood.label, WANT);
      assert.equal(pm.stood.cut, false);
    });
    check("on a phone the page does not scroll sideways", () => assert.ok(pm.wide <= 0, "page is " + pm.wide + "px wider than the screen"));
    await phone.close();

    check("no script errors", () => assert.deepEqual(errors, []));
  } finally {
    await browser.close();
    srv.kill();
  }
  console.log("\n" + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})();
