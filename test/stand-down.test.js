/*
 * A hire that is on site and not working.
 *
 * Justin, 30 Dec 2026, after stand down went live in Nexy: "Do you want me to
 * build the hire board and client portal display next?" "yes".
 *
 * Nexy sends each job's stand downs in the bookings feed as plain dates. The
 * board has to say three things without anyone doing date arithmetic: the set
 * is stood down, it is still on site (so nobody goes to collect it or books it
 * out again), and the day it goes back on hire.
 *
 * The real case the wording was written against: K Property Group, NEX-1707,
 * stood down Thu 24 Dec 2026 over Christmas, back on hire Mon 11 Jan 2027.
 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const SD = require(path.join(ROOT, "stand-down.js"));

const XMAS = { start: "2026-12-24", end: "2027-01-10", restart: "2027-01-11" };
const job = (standDowns, over) => Object.assign({ id: "kp", customer: "K Property Group", startDate: "2026-12-21", endDate: "2027-01-15", standDowns }, over);

// ------------------------------------------------------------ the words
test("stood down today: the row says so and names the day hire restarts", () => {
  assert.equal(SD.label(job([XMAS]), "2026-12-30"), "Stood down until Mon 11 Jan");
});

test("the first and the last stood down day both count as stood down", () => {
  assert.equal(SD.label(job([XMAS]), "2026-12-24"), "Stood down until Mon 11 Jan");
  assert.equal(SD.label(job([XMAS]), "2027-01-10"), "Stood down until Mon 11 Jan");
});

test("the day hire restarts it is back on hire: nothing is said", () => {
  assert.equal(SD.label(job([XMAS]), "2027-01-11"), "");
  assert.equal(SD.on(job([XMAS]), "2027-01-11"), null);
});

test("a stand down still to come is announced by its first day", () => {
  assert.equal(SD.label(job([XMAS]), "2026-12-22"), "Stand down from Thu 24 Dec");
});

test("a job with no stand down says nothing, whatever shape the field arrives in", () => {
  for (const b of [job([]), job(null), job(undefined), {}, null]) {
    assert.equal(SD.label(b, "2026-12-30"), "");
    assert.deepEqual(SD.windowsOf(b), []);
    assert.deepEqual(SD.spansIn(b, "2026-12-28", "2027-01-17"), []);
  }
});

test("a window in full, for the hover, the day card and a screen reader", () => {
  assert.equal(SD.line(XMAS), "Stood down Thu 24 Dec to Sun 10 Jan, back on hire Mon 11 Jan");
  assert.equal(SD.line({ start: "2027-03-05", end: "2027-03-05", restart: "2027-03-06" }), "Stood down Fri 5 Mar, back on hire Sat 6 Mar");
});

test("the hover lists what is running or coming, not what is over", () => {
  const b = job([{ start: "2026-11-28", end: "2026-11-29", restart: "2026-11-30" }, XMAS]);
  assert.deepEqual(SD.linesFrom(b, "2026-12-30"), ["Stood down Thu 24 Dec to Sun 10 Jan, back on hire Mon 11 Jan"]);
});

test("the next one is announced once the current one is over", () => {
  const easter = { start: "2027-03-26", end: "2027-03-29", restart: "2027-03-30" };
  const b = job([easter, XMAS]); // out of order, as a feed might send them
  assert.equal(SD.label(b, "2026-12-30"), "Stood down until Mon 11 Jan");
  assert.equal(SD.label(b, "2027-01-11"), "Stand down from Fri 26 Mar");
});

// --------------------------------------------------- bad data from the feed
test("a window that is not real dates is dropped, never drawn", () => {
  const b = job([
    { start: "2027-02-30", end: "2027-03-02" },          // not a day
    { start: "2027-01-10", end: "2027-01-04" },          // ends before it starts
    { start: "24/12/2026", end: "10/01/2027" },          // not the feed's format
    null, "stood down", 7,
    XMAS,
  ]);
  assert.deepEqual(SD.windowsOf(b), [XMAS]);
});

test("a missing or impossible restart is worked out as the day after the last day", () => {
  assert.equal(SD.windowsOf(job([{ start: "2026-12-24", end: "2027-01-10" }]))[0].restart, "2027-01-11");
  assert.equal(SD.windowsOf(job([{ start: "2026-12-24", end: "2027-01-10", restart: "2026-12-01" }]))[0].restart, "2027-01-11");
  assert.equal(SD.windowsOf(job([{ start: "2027-01-31", end: "2027-01-31" }]))[0].restart, "2027-02-01");
});

test("today in any other shape is not guessed at", () => {
  assert.equal(SD.label(job([XMAS]), ""), "");
  assert.equal(SD.label(job([XMAS]), "30/12/2026"), "");
  assert.equal(SD.on(job([XMAS]), undefined), null);
});

// ------------------------------------------------------ where it is drawn
test("the days on screen: a window that started before the first column is cut there", () => {
  // The 3 Week view opened on Mon 28 Dec: the stand down began the Thursday before.
  assert.deepEqual(SD.spansIn(job([XMAS]), "2026-12-28", "2027-01-17").map((s) => [s.start, s.end, s.col, s.days, s.cutLeft, s.cutRight]),
    [["2026-12-28", "2027-01-10", 0, 14, true, false]]);
});

test("the days on screen: a window that runs past the last column is cut there", () => {
  assert.deepEqual(SD.spansIn(job([XMAS]), "2026-12-21", "2026-12-27").map((s) => [s.start, s.end, s.col, s.days, s.cutLeft, s.cutRight]),
    [["2026-12-24", "2026-12-27", 3, 4, false, true]]);
});

test("the days on screen: whole when it fits, nothing when it is off screen", () => {
  assert.deepEqual(SD.spansIn(job([XMAS]), "2026-12-21", "2027-01-31").map((s) => [s.col, s.days, s.cutLeft, s.cutRight]), [[3, 18, false, false]]);
  assert.deepEqual(SD.spansIn(job([XMAS]), "2027-01-11", "2027-01-31"), []);
  assert.deepEqual(SD.spansIn(job([XMAS]), "2026-12-01", "2026-12-23"), []);
});

test("a day does not move with daylight saving or the device's clock", () => {
  // Daylight saving ends Sun 4 Apr 2027 in Melbourne: a 25 hour day.
  const b = job([{ start: "2027-04-02", end: "2027-04-06", restart: "2027-04-07" }]);
  assert.deepEqual(SD.spansIn(b, "2027-03-29", "2027-04-11").map((s) => [s.col, s.days]), [[4, 5]]);
  assert.equal(SD.shortDay("2027-04-04"), "Sun 4 Apr");
  assert.equal(SD.addDays("2027-04-03", 2), "2027-04-05");
});

// --------------------------------------------------- several jobs, one row
test("a merged row carries its jobs' windows, each drawn once", () => {
  const a = job([XMAS], { id: "a" }), z = job([XMAS], { id: "z" });
  const g = { isGroup: true, members: [a, z] };
  assert.deepEqual(SD.windowsOf(g), [XMAS]);
  assert.equal(SD.label(g, "2026-12-30"), "Stood down until Mon 11 Jan");
});

test("a merged row where only some jobs are stood down says part", () => {
  const g = { isGroup: true, members: [job([XMAS], { id: "a" }), job([], { id: "z" })] };
  assert.equal(SD.partOnly(g, "2026-12-30"), true);
  assert.equal(SD.label(g, "2026-12-30"), "Part stood down until Mon 11 Jan");
  assert.equal(SD.partOnly(job([XMAS]), "2026-12-30"), false);
});

// ----------------------------------------------------------- the wiring
test("the board loads stand-down.js before app.js", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const at = (f) => html.indexOf('<script src="' + f + '"></script>');
  assert.ok(at("stand-down.js") > 0, "stand-down.js is not loaded");
  assert.ok(at("stand-down.js") < at("app.js"), "app.js would start before stand-down.js");
});

test("every view that shows a job reads the same words", () => {
  const app = fs.readFileSync(path.join(ROOT, "app.js"), "utf8");
  const body = (name) => { const i = app.indexOf("function " + name + "("); assert.ok(i > 0, name + " is gone"); return app.slice(i, app.indexOf("\nfunction ", i + 10)); };
  assert.match(body("timelineRow"), /standDownLabel\(b\)/, "the timeline row does not say it");
  assert.match(body("timelineRow"), /standDownSpans\(b, segStart, segEnd\)/, "the timeline bar is not hatched");
  assert.match(body("renderList"), /standDownLabel\(b\)/, "the list does not say it");
  assert.match(body("renderDay"), /NexusStandDown\.on\(b, ymdStr\(day\)\)/, "the day view does not say it");
  assert.match(body("jsActiveAlerts"), /standDownLabel\(b\)/, "the jobsheet does not say it");
  assert.match(body("jsLifecycle"), /On hire, stood down/, "the jobsheet banner still reads as running");
});

test("the hatch sits under the bar's words and lets a click through", () => {
  const css = fs.readFileSync(path.join(ROOT, "styles.css"), "utf8");
  const rule = /\.tl-bar-sd \{([^}]*)\}/.exec(css);
  assert.ok(rule, ".tl-bar-sd has no rule");
  assert.match(rule[1], /z-index: -1/);
  assert.match(rule[1], /pointer-events: none/);
});

test("stood down does not look like tentative: its stripes are upright, tentative's hatch is diagonal", () => {
  // Found on the live board, 30 Dec 2026: a tentative booking is already drawn
  // as a diagonal grey hatch, and the stand down mark was a diagonal hatch too.
  const css = fs.readFileSync(path.join(ROOT, "styles.css"), "utf8");
  const angle = (sel) => { const r = new RegExp(sel.replace(/\./g, "\\.") + " \\{([^}]*)\\}").exec(css); assert.ok(r, sel + " has no rule"); return /repeating-linear-gradient\((\d+)deg/.exec(r[1])[1]; };
  assert.equal(angle(".tl-bar.is-prospective"), "135");
  assert.equal(angle(".tl-bar-sd"), "90");
});

test("no em dashes in anything this adds", () => {
  for (const f of ["stand-down.js", "test/stand-down.test.js"]) {
    assert.ok(!fs.readFileSync(path.join(ROOT, f), "utf8").includes("\u2014"), f + " has an em dash");
  }
});
