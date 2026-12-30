/*
 * app.js - Nexus Generator Hire Booking Board
 * Front-end rendering for calendar (month) / 2-week / list (Jemena-style table) / week / day /
 * missing-info / sync views, desktop filters, large-screen office mode,
 * fleet-conflict detection and booking detail with a deep-link back to the Nexy CRM deal.
 *
 * Data source: in sample mode it reads window.NEXUS_SAMPLE_BOOKINGS.
 * In live mode set window.NEXUS_CONFIG.apiBase and it fetches GET {apiBase}/bookings,
 * falling back to sample data if the live feed is empty or unreachable.
 */
(function () {
"use strict";

var CONFIG = window.NEXUS_CONFIG || {};
var CRM_BASE = (CONFIG.crmBase || "https://nexus-crm-gilt.vercel.app").replace(/\/+$/, "");
var REFRESH_MS = (CONFIG.autoRefreshSeconds || 60) * 1000;

/* ── inline SVG: staff conflict badge (appears on calendar tiles) ── */
var STAFF_CONFLICT_SVG =
  '<svg class="bs-staff-warn" viewBox="0 0 22 18" width="20" height="16"' +
  ' xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">' +
  '<circle cx="6.5" cy="4.5" r="3" fill="rgba(255,255,255,0.92)"/>' +
  '<path d="M0.5 17.5Q0.5 10.5 6.5 10.5Q9.5 10.5 11 12.5" fill="rgba(255,255,255,0.92)"/>' +
  '<path d="M11 17.5L22 17.5L16.5 8Z" fill="#fbbf24" stroke="white" stroke-width="0.7" stroke-linejoin="round"/>' +
  '<line x1="16.5" y1="10.5" x2="16.5" y2="14.5" stroke="#1e1b4b" stroke-width="1.4" stroke-linecap="round"/>' +
  '<circle cx="16.5" cy="16.5" r="0.8" fill="#1e1b4b"/>' +
  '</svg>';

/* ── inline SVG: Nexus logo (jobsheet print header) ──────────────── */
var NEXUS_LOGO_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 295 88" width="162" height="48"' +
  ' role="img" aria-label="Nexus Generator Hire &amp; Electrical">' +
  '<rect x="0" y="3" width="17" height="65" rx="2.5" fill="#22c55e"/>' +
  '<polygon points="17,3 33,3 50,68 34,68" fill="#22c55e"/>' +
  '<rect x="50" y="3" width="17" height="65" rx="2.5" fill="#22c55e"/>' +
  '<ellipse cx="8.5" cy="24" rx="5.5" ry="13" transform="rotate(15 8.5 24)" fill="white"/>' +
  '<text x="76" y="68" font-family="\'Helvetica Neue\',Helvetica,Arial,sans-serif"' +
  ' font-size="66" font-weight="800" fill="#22c55e" letter-spacing="-1">exus</text>' +
  '<text x="1" y="84" font-family="\'Helvetica Neue\',Helvetica,Arial,sans-serif"' +
  ' font-size="11.5" fill="#888" letter-spacing="3.8">GENERATOR HIRE &amp; ELECTRICAL</text>' +
  '</svg>';

/*
 * How many weeks the default board view spans.
 *
 * A named constant because four separate places have to agree about it: the
 * renderer, the period label, the arrow-key nav step, and the CSS grid rows.
 * As four literal 2s they could drift apart, and a period label that disagrees
 * with the grid it sits above is the kind of bug nobody reports, they just stop
 * trusting the screen.
 *
 * The view's internal id is still "fortnight". That is historical and it is
 * deliberately left alone: renaming 38 references across the app to change a
 * number is churn, not clarity, and nothing a user ever sees says "fortnight".
 */
var SPAN_WEEKS = 3;

var STATE = {
  // The board opens on the multi-week span: a week is too short to see a job
  // coming, a month is too dense to read. This is the window crews plan in.
  view: "fortnight",
  cursor: startOfDay(new Date()),
  bookings: [],
  // Typed events (installs, deliveries, refuels, ad-hoc jobs) from the board's
  // own database. Kept separate from bookings, which are the CRM's and remain
  // read-only, and merged only at render time.
  events: [],
  filters: { search: "", type: "", status: "", size: "", owner: "" },
  showProspective: true,   // forward-look: in-negotiation planned outages (greyed tiles)
  tv: false,
  groups: {},
  mergeBarHidden: false,
  live: false,
  everLive: false,
  loaded: false,
  lastUpdated: null,
  staffConflicts: {},          // deal id (string) → true when staff is double-booked
  staffConflictPartners: {}    // deal id (string) → [conflicting deal ids]
};

// ---------- date helpers ----------
function startOfDay(d) { var x = new Date(d); x.setHours(0,0,0,0); return x; }
function addDays(d, n) { var x = new Date(d); x.setDate(x.getDate()+n); return x; }
function parseDate(s) { if (!s) return null; var x = new Date(s + "T00:00:00"); return isNaN(x) ? null : startOfDay(x); }
function sameDay(a, b) { return a && b && a.getTime() === startOfDay(b).getTime(); }
function fmt(d, opts) { return d ? d.toLocaleDateString("en-AU", opts || {day:"numeric",month:"short",year:"numeric"}) : "TBC"; }
function fmtShort(d) { return d ? d.toLocaleDateString("en-AU", {day:"numeric",month:"short"}) : "TBC"; }
function fmtWhen(d) { return d ? d.toLocaleDateString("en-AU", {weekday:"short", day:"numeric", month:"short"}) : "TBC"; }
function startOfWeek(d) { var x = startOfDay(d); var day = (x.getDay()+6)%7; return addDays(x, -day); } // Monday start

// ---------- stand down (stand-down.js): on site, not working ----------
/* Nexy sends each job's stand downs as plain dates. The words and the spans
   are worked out in stand-down.js; these only hand it today, the board's way
   (the device's own day, which in the yard and the office is Melbourne's). */
var PAUSE_SVG = '<svg class="sd-ico" viewBox="0 0 12 12" width="10" height="10" aria-hidden="true" focusable="false"><rect x="2.5" y="2" width="2.5" height="8" rx=".6" fill="currentColor"/><rect x="7" y="2" width="2.5" height="8" rx=".6" fill="currentColor"/></svg>';
function standDownNow(b) { var S = window.NexusStandDown; return !!(S && S.on(b, ymdStr(new Date()))); }
function standDownLabel(b) { var S = window.NexusStandDown; return S ? S.label(b, ymdStr(new Date())) : ""; }
function standDownLines(b) { var S = window.NexusStandDown; return S ? S.linesFrom(b, ymdStr(new Date())) : []; }
function standDownSpans(b, from, to) { var S = window.NexusStandDown; return (S && from && to) ? S.spansIn(b, ymdStr(from), ymdStr(to)) : []; }

// ---------- booking helpers ----------
function bStart(b) { return parseDate(b.startDate); }
function bEnd(b) {
  var s = bStart(b);
  var e = parseDate(b.endDate);
  if (e) return e;
  if (s && b.durationDays) return addDays(s, b.durationDays - 1);
  if (s && b.jobType === "planned-outage") return s;
  return s;
}
function durationDays(b) {
  var s = bStart(b), e = bEnd(b);
  /* THE DATES DECIDE. durationDays is a field on the CRM record; bEnd() prefers
     the live endDate. So after an extension or an early off-hire return the bar
     was drawn from the new dates while every duration readout - the bar label,
     the List column, the printed jobsheet, "day 3 of 2" - still quoted the old
     number. Compute from the dates when we have both, and keep the field only
     as a fallback for a booking whose dates are incomplete. */
  if (s && e) return Math.round((e - s) / 86400000) + 1;
  if (b.durationDays) return b.durationDays;
  if (s && e) return Math.round((e - s) / 86400000) + 1;
  return null;
}
/* The machine(s) Nexy allocated to a job, as one line a person reads at a
   glance: "#H71 · Honda EU70is · 7 kVA". Two units of the same spec fold into
   "#H71 + #H72 · Honda EU70is · 7 kVA". Empty until a unit is allocated. */
function allocatedLine(b) {
  var units = (b && b.allocatedUnits) || [];
  if (!units.length) return "";
  var bySpec = {}, order = [];
  units.forEach(function (u) {
    var fn = String(u.fleetNumber || "").replace(/^#+/, "").trim();
    var parts = String(u.label || "").split(" \u00b7 ");
    if (parts.length && parts[0].charAt(0) === "#") parts.shift();   /* the label leads with the fleet number */
    var spec = parts.join(" \u00b7 ").trim();
    if (!fn && !spec) return;
    if (!bySpec[spec]) { bySpec[spec] = []; order.push(spec); }
    if (fn) bySpec[spec].push("#" + fn);
  });
  return order.map(function (spec) {
    var ids = bySpec[spec].join(" + ");
    return ids && spec ? ids + " \u00b7 " + spec : (ids || spec);
  }).join(" + ");
}
/* The size a job SOLD, as one short label. One size: generatorSize exactly as
   Nexy sends it ("60kVA"). Mixed sizes: every unit ("60 + 35 kVA"), since
   generatorSize only names the lead unit and NEX-1651 read as a 60 kVA job
   on the calendar row while its jobsheet said 60 + 35. */
function soldSizeText(b) {
  var R = window.NexusResourcing;
  var mixed = R && R.soldSizeLabel && R.soldSizeLabel(b);
  /* "60 kVA + 35 kVA" becomes "60 + 35 kVA", short enough to stay whole in a
     calendar row head. */
  if (mixed) return mixed.replace(/ kVA(?= \+ )/g, "");
  return (b && b.generatorSize) || "";
}
/* The units on a job for the calendar row head, which has room for about 28
   characters. One spec: allocatedLine as it always was ("#H71 + #H72 · Honda
   EU70is · 7 kVA"). Mixed specs: just the fleet numbers ("#602 + #351"), with
   the sizes on the line above and the full detail in the tooltip. */
function allocatedShort(b) {
  var units = (b && b.allocatedUnits) || [];
  var specs = {};
  units.forEach(function (u) { specs[String(u.label || "").split(" \u00b7 ").slice(1).join(" \u00b7 ")] = true; });
  if (Object.keys(specs).length < 2) return allocatedLine(b);
  return units.map(function (u) { return "#" + String(u.fleetNumber || "").replace(/^#+/, "").trim(); })
    .filter(function (t) { return t !== "#"; }).join(" + ") || allocatedLine(b);
}
/* A job with more than one generator, counted on its calendar row. NEX-1622
   was eight 60 kVA sets, two of ours and six from Kennards, and its row read
   "60kVA" and "#601 + #451": nothing said eight, and nothing said cross-hire.
   The row head has room for about twenty characters, so the count leads the
   line and the fleet numbers follow it: "8 gens · 6 cross-hired · #601 + ...".
   The whole of it is in the tooltip. A one-unit job reads exactly as it did. */
function rowSum(b) {
  if (!window.NexusJobBrain || b.isGroup) return null;
  /* Counted from the board's allocation rows once they have loaded: the feed
     alone does not name every cross-hire, and would call a covered slot open. */
  var counts = null;
  var rows = STATE.allocationsByDeal ? (STATE.allocationsByDeal[String(b.pipedriveDealId)] || []) : null;
  if (rows && window.NexusResourcing) {
    try { counts = window.NexusJobBrain.analyse(b, rows, []).counts; } catch (e) { counts = null; }
  }
  return window.NexusJobBrain.rowSummary(b, counts);
}
function rowLead(b) {
  var s = rowSum(b);
  if (!s) return "";
  var bits = [s.total + " gens"];
  if (s.open) bits.push(s.open + " to fill");
  if (s.crossHired) bits.push(s.crossHired + " cross-hired");
  return bits.join(" \u00b7 ");
}
/* True when a job sold a unit of the size picked in the size filter, so a
   60 + 35 job is found under 35 kVA as well as 60 kVA. */
function soldSizeMatches(b, size) {
  if (!size || (b && b.generatorSize) === size) return true;
  var want = /(\d+(?:\.\d+)?)\s*kva/i.exec(String(size)) || /(\d+(?:\.\d+)?)/.exec(String(size));
  if (!want) return false;
  return ((b && b.generatorUnits) || []).some(function (u) { return u && Number(u.kva) === Number(want[1]); });
}
function allocatedFleetNumbers(b) {
  var out = {};
  function add(v) { v = String(v || "").replace(/^#+/, "").trim().toUpperCase(); if (v) out[v] = true; }
  String((b && b.equipmentId) || "").split(/[,+\/]/).forEach(add);
  ((b && b.allocatedUnits) || []).forEach(function (u) { add(u.fleetNumber); });
  return Object.keys(out);
}
function statusMeta(b) {
  if (b && b.resourcingStatus) {
    var rmap = {
      "needs-equipment": { label: "Needs equipment",    cls: "st-equipment" },
      "part-allocated":  { label: "Part allocated",     cls: "st-duration" },
      "cross-hire":      { label: "Cross-hire required",cls: "st-equipment" },
      "conflict":        { label: "Conflict",           cls: "st-review" },
      "allocated":       { label: "Allocated",          cls: "st-confirmed" },
      "on-hire":         { label: "On Hire",           cls: "st-onhire" },
      "ready":           { label: "Ready for dispatch", cls: "st-confirmed" },
      "completed":       { label: "Completed",          cls: "st-completed" }
    };
    if (rmap[b.resourcingStatus]) return rmap[b.resourcingStatus];
  }
  var map = {
    "confirmed":     { label: "Confirmed",      cls: "st-confirmed" },
    "needs-duration": { label: "Needs duration", cls: "st-duration" },
    "needs-equipment":{ label: "Needs equipment",cls: "st-equipment" },
    "needs-review":  { label: "Needs review",   cls: "st-review" },
    "completed":     { label: "Completed",      cls: "st-completed" },
    "cancelled":     { label: "Cancelled",      cls: "st-cancelled" },
    "prospective":   { label: "Tentative",      cls: "st-prospective" }
  };
  return map[b.status] || { label: b.status || "Unknown", cls: "st-review" };
}
function typeMeta(b) {
  var map = {
    "planned-outage": { label: "Planned outage", cls: "jt-outage" },
    "emergency":      { label: "Emergency hire", cls: "jt-emergency" },
    "general":        { label: "General hire",   cls: "jt-general" }
  };
  return map[b.jobType] || { label: "Hire", cls: "jt-general" };
}
function dealUrl(b) {
  if (b && b.crmUrl) return b.crmUrl;
  var id = (b && (b.crmDealId || b.pipedriveDealId)) || "";
  // No id means no deal page. Returning CRM_BASE + "/deals/" sent people to a
  // 404, which is a worse answer than not opening anything.
  return id ? (CRM_BASE + "/deals/" + id) : "";
}

/* Only a PROSPECTIVE CRM DEAL opens in Nexy. A tentative EVENT is also
   flagged prospective — it is a board-native row with no deal behind it, so
   crmDealId and pipedriveDealId are both "" — and it was taking this branch
   and opening crm.nexusenergy.au/deals/ with nothing on the end. Its editor,
   which is where Delete lives, was unreachable from the calendar. */
function opensInCrm(b) {
  return !!(b && b.prospective && b.kind !== "event" && dealUrl(b));
}

/* ---------- each unit on its own dates ----------
   Justin, 11 Nov 2026: "allow each unit to be on hired and off hired on
   individual dates and reflect this in the hire calendar". The rule (Nexy's
   booking per unit, then the quote line's dates, then the job's) lives in
   resourcing-status.js so the calendar, jobsheet and server sync agree. */
var UNIT_CACHE = typeof WeakMap === "function" ? new WeakMap() : null;
var NO_ALLOCS = [];
function bookingUnits(b) {
  var RS = window.NexusResourcing;
  if (!RS || !RS.unitPeriods || !b || b.isGroup || b.kind === "event" || b.prospective) return [];
  var allocs = (STATE.allocationsByDeal || {})[String(b.pipedriveDealId)] || NO_ALLOCS;
  if (!(b.generatorQty > 1) && !(b.generatorUnits || []).length && !(b.allocatedUnits || []).length && !allocs.length) return [];
  /* spansDay asks this for every job on every day of a month, so remember the
     answer until the job's allocations (or the day) change. */
  var today = ymdStr(new Date());
  var hit = UNIT_CACHE && UNIT_CACHE.get(b);
  /* qty and the unit list too: a line deleted on the jobsheet (or put back)
     changes them without touching the allocations or the dates. */
  if (hit && hit.allocs === allocs && hit.today === today && hit.end === b.endDate && hit.start === b.startDate &&
      hit.qty === b.generatorQty && hit.sold === b.generatorUnits) return hit.units;
  var units = RS.unitPeriods(b, allocs);
  if (UNIT_CACHE) UNIT_CACHE.set(b, { allocs: allocs, today: today, start: b.startDate, end: b.endDate, qty: b.generatorQty, sold: b.generatorUnits, units: units });
  return units;
}
/* "1 of 2 back" while a job is part-returned; "" otherwise. */
function unitsBackText(units) {
  var n = (units || []).length;
  var back = (units || []).filter(function (p) { return p.state === "returned"; }).length;
  return back && back < n ? back + " of " + n + " units back" : "";
}
/* "#602 · 60 kVA: Tue 10 Nov → Sun 16 Nov · 7 days · On hire", one per line. */
function unitLinesText(units) {
  var RS = window.NexusResourcing;
  return (units || []).map(function (p) {
    var kva = p.kva != null ? (String(Math.round(p.kva * 10) / 10) + " kVA") : "Size TBC";
    var tag = p.fleet ? "#" + p.fleet + " \u00b7 " + kva : kva + " (not allocated)";
    return tag + ": " + RS.unitRangeText(p) + " \u00b7 " + RS.unitStateText(p);
  }).join("\n");
}
/* Units worth a lane each: they do not all simply share the job's dates. */
function unitLanes(b) {
  var units = bookingUnits(b);
  return units.length && window.NexusResourcing.hasOwnDates(b, units) ? units : [];
}
/* The job runs from its first unit out to its last unit back. */
function bookingWindow(b) {
  var s = bStart(b), e = bEnd(b) || s;
  var lanes = unitLanes(b);
  if (lanes.length) {
    var w = window.NexusResourcing.jobWindow(b, lanes);
    if (w.start) s = parseDate(w.start) || s;
    if (w.end) e = parseDate(w.end) || e;
  }
  return { s: s, e: e, lanes: lanes };
}

/* ---------- where a job sits on the timeline, to the half day ----------
   Justin, 23 Nov 2026: "A night booking should not span over 2 full days",
   and, once quarters were live, "rather than break the day into 1/4, lets
   just make it 1/2".

   Every bar ran from the start of its first date to the end of its last, so a
   9pm to 5:30am outage filled two whole day columns and read as a two day job.
   Each day column is two halves now, split at noon (no line is drawn for it),
   and a job with times starts and ends in the half its times fall in: a night
   job is the afternoon of one day and the morning of the next. The rule is
   NexusResourcing.dayParts; this turns it into the days and parts one bar is
   drawn across.

   A job's units can go out before its own start date or come back after its
   end (bookingWindow widens for that). The times belong to the job's own
   dates, so a widened end is a whole day. */
var TL_Q = 2; // the same number as NexusResourcing.DAY_PARTS (test/day-quarters.test.js holds them together)
function timelineSpan(b) {
  var win = bookingWindow(b);
  if (!win.s) return null;
  var s = startOfDay(win.s), e = startOfDay(win.e || win.s);
  var bs = bStart(b), be = bEnd(b) || bs;
  var RS = window.NexusResourcing;
  var q = (RS && RS.dayParts && bs)
    ? RS.dayParts(b, ymdStr(bs), ymdStr(be))
    : { timed: false, startPart: 0, endPart: TL_Q - 1, extraEndDays: 0, startMin: null, endMin: null, words: false };
  var startQ = (bs && s.getTime() === bs.getTime()) ? q.startPart : 0;
  var endQ = TL_Q - 1;
  if (be && e.getTime() === be.getTime()) {
    endQ = q.endPart;
    if (q.extraEndDays) e = startOfDay(addDays(e, q.extraEndDays));
  }
  if (e.getTime() === s.getTime() && endQ < startQ) endQ = startQ;
  return { s: s, e: e, startQ: startQ, endQ: endQ, q: q, lanes: win.lanes };
}
function tlDayText(d) { return d.toLocaleDateString("en-AU", { weekday: "short", day: "numeric" }); }
/* When a job is on, said the short way a bar can carry beside it:
   "Tue 24, 9pm \u2192 Wed 25, 5:30am", "Wed 25 \u00b7 8am \u2192 4:30pm", "Wed 25 \u00b7 1 day".
   A job with no times keeps the board's own "24 Nov \u2192 30 Nov \u00b7 7d". */
function timelineWhen(b, sp) {
  var RS = window.NexusResourcing;
  var q = sp.q, one = sp.s.getTime() === sp.e.getTime();
  var days = durationDays(b);
  if (q.timed && q.startMin != null && RS && RS.clockText) {
    var from = RS.clockText(q.startMin), to = q.endMin != null ? RS.clockText(q.endMin) : "";
    if (one) return tlDayText(sp.s) + " \u00b7 " + (to ? from + " \u2192 " + to : "from " + from);
    return tlDayText(sp.s) + ", " + from + " \u2192 " + tlDayText(sp.e) + (to ? ", " + to : "");
  }
  if (q.timed && q.words && b.outageWindow) {
    var word = String(b.outageWindow).trim();
    return (one ? tlDayText(sp.s) : tlDayText(sp.s) + " \u2192 " + tlDayText(sp.e)) + " \u00b7 " + word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
  }
  if (one) return tlDayText(sp.s) + " \u00b7 1 day";
  return fmtShort(bStart(b)) + " \u2192 " + fmtShort(bEnd(b)) + (days ? " \u00b7 " + days + "d" : "");
}

/* On a staggered job, which units go out or come back on this day:
   "Out today: 35 kVA (not allocated)" / "Back today: #602 · 60 kVA". */
function unitMovesOn(b, day) {
  var lanes = unitLanes(b);
  if (!lanes.length) return null;
  var d = ymdStr(day);
  var tag = function (p) {
    var kva = p.kva != null ? (String(Math.round(p.kva * 10) / 10) + " kVA") : "Size TBC";
    return p.fleet ? "#" + p.fleet + " \u00b7 " + kva : kva + " (not allocated)";
  };
  var out = lanes.filter(function (p) { return p.start === d; }).map(tag);
  var back = lanes.filter(function (p) { return (p.state === "returned" ? p.returnedOn : p.plannedEnd) === d; }).map(tag);
  if (!out.length && !back.length) return null;
  var box = el("div", "bc-unit-moves");
  box.innerHTML = (out.length ? '<div class="um-out"><strong>Out today:</strong> ' + escapeHtml(out.join(", ")) + '</div>' : "") +
    (back.length ? '<div class="um-back"><strong>Back today:</strong> ' + escapeHtml(back.join(", ")) + '</div>' : "");
  return box;
}

function spansDay(b, day) {
  var w = bookingWindow(b);
  var s = w.s, e = w.e;
  if (!s) return false;
  if (!e) e = s;
  return day.getTime() >= s.getTime() && day.getTime() <= e.getTime();
}

// ---------- fleet conflict detection ----------
function detectConflicts(bookings) {
  // A real fleet conflict is the SAME physical unit promised to two overlapping
  // jobs — both bookings carry the same allocated fleet number. Two hires that
  // merely share a SIZE are NOT a conflict: the fleet holds several units of most
  // sizes and staff allocate the specific machines on the board. Keying on size
  // used to raise a false "double-booked" alarm (e.g. two unrelated 40kVA hires,
  // a size we don't even stock), which is what this replaces.
  var conflicts = [];
  // A unit allocated in Nexy (allocatedUnits) counts exactly like the free-text fleet number.
  var active = bookings.filter(function (b) {
    return !b.prospective && b.status !== "cancelled" && b.status !== "completed" && allocatedFleetNumbers(b).length && bStart(b);
  });
  for (var i = 0; i < active.length; i++) {
    for (var j = i + 1; j < active.length; j++) {
      var a = active[i], c = active[j];
      var ua = allocatedFleetNumbers(a), uc = allocatedFleetNumbers(c);
      var shared = ua.filter(function (u) { return uc.indexOf(u) !== -1; });
      if (!shared.length) continue;   // different (or unallocated) units — normal pipeline
      var as = bStart(a), ae = bEnd(a) || as, cs = bStart(c), ce = bEnd(c) || cs;
      if (as.getTime() <= ce.getTime() && cs.getTime() <= ae.getTime()) {
        conflicts.push({ a: a, b: c, resource: "#" + shared[0] });
      }
    }
  }
  return conflicts;
}

// ---------- filtering ----------
function applyFilters(bookings) {
  var f = STATE.filters;
  var q = f.search.trim().toLowerCase();
  return bookings.filter(function (b) {
    if (b.prospective && !STATE.showProspective) return false;
    if (b.prospective && STATE.dismissed && STATE.dismissed.has(String(b.pipedriveDealId))) return false;
    if (f.type && b.jobType !== f.type) return false;
    if (f.status && b.status !== f.status) return false;
    if (f.size && !soldSizeMatches(b, f.size)) return false;
    if (f.owner && b.dealOwner !== f.owner) return false;
    if (q) {
      var qNum = q.replace(/^(#|job\s*|deal\s*)+/i, ""); /* "#458", "job 458", "deal 458" -> "458" */
      var hay = [b.customer, b.contact, b.site, b.suburb, b.dealOwner, b.generatorSize, b.notes,
                 b.pipedriveDealId, b.equipmentId, allocatedLine(b)].join(" ").toLowerCase();
      if (hay.indexOf(q) === -1 && (qNum === q || hay.indexOf(qNum) === -1)) return false;
    }
    return true;
  });
}

// ---------- data loading ----------
// Live mode: GET {apiBase}/bookings. If the live feed errors or returns no
// bookings, fall back to the bundled sample data so the board is never blank.
function delay(ms) { return new Promise(function (res) { setTimeout(res, ms); }); }
// Fetch /bookings with a couple of quick retries so a cold serverless lambda on the
// first request doesn't immediately drop the board to the sample fallback.
function fetchLive(url, attempt) {
  attempt = attempt || 0;
  return fetch(url, { headers: { "Accept": "application/json" } })
    .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
    .then(function (data) {
      var list = (data && data.bookings) ? data.bookings : (Array.isArray(data) ? data : []);
      if (list && list.length) return list;
      if (attempt < 2) return delay(900 * (attempt + 1)).then(function () { return fetchLive(url, attempt + 1); });
      return [];
    })
    .catch(function (e) {
      if (attempt < 2) return delay(900 * (attempt + 1)).then(function () { return fetchLive(url, attempt + 1); });
      throw e;
    });
}
// On a live miss/error never blank the board: keep the last-known live data if we
// ever had it, otherwise show the bundled sample set.
function onLiveMiss(sample) {
  if (STATE.everLive && STATE.bookings && STATE.bookings.length) { STATE.live = true; return STATE.bookings; }
  STATE.live = false;
  return sample;
}
function loadBookings() {
  var sample = window.NEXUS_SAMPLE_BOOKINGS || [];
  if (CONFIG.apiBase) {
    var url = CONFIG.apiBase.replace(/\/$/, "") + "/bookings";
    return fetchLive(url, 0)
      .then(function (list) {
        if (list && list.length) { STATE.live = true; STATE.everLive = true; return list; }
        return onLiveMiss(sample);
      })
      .catch(function (e) {
        console.warn("[app] live feed unavailable:", e && e.message);
        return onLiveMiss(sample);
      });
  }
  STATE.live = false;
  return Promise.resolve(sample);
}

/* ---------- fleet allocations -> calendar status (live, not cosmetic) ---------- */
/* Lines deleted on a jobsheet come off the booking itself, so the calendar
   row, the lanes, the jobsheet and Job Control all count the same lines (see
   applyRemovedLines in resourcing-status.js).

   Only once this screen has read the list of deletions. The feed arrives with
   them already taken off by the server; applying an empty list before the
   first read lands would put every deleted line back for a moment. */
function applyRemovedLinesAll() {
  var RS = window.NexusResourcing;
  if (!RS || !RS.applyRemovedLines || !STATE.acksLoaded) return;
  (STATE.bookings || []).forEach(function (b) {
    if (!b || b.isGroup || b.kind === "event") return;
    RS.applyRemovedLines(b, acksFor(b));
  });
}

function applyResourcingStatuses() {
  if (!window.NexusResourcing) return;
  applyRemovedLinesAll();
  var byDeal = STATE.allocationsByDeal || {};
  var hoursByDeal = STATE.hoursByDeal || {};
  STATE.bookings.forEach(function (b) {
    b.resourcingStatus = null; b.resourcing = null;
    if (b.status === "cancelled" || b.status === "completed" || b.prospective) return;
    // A job with NO board allocation can still be resourced: the unit may be
    // booked against the deal in Nexy, which computeJobStatus folds in. This
    // returned early on an empty board list, so the calendar never saw the
    // CRM units at all and NEX-1493 stayed orange on the board while its
    // jobsheet said Allocated.
    var allocs = byDeal[String(b.pipedriveDealId)] || [];
    var crmUnits = ((b.allocatedUnits || []).length > 0);
    if (!allocs.length && !crmUnits) return;
    // acksFor too: a dismissed size warning has to stop colouring the tile,
    // or "make it stick" only ever held inside the open jobsheet.
    var st = window.NexusResourcing.computeJobStatus(b, allocs, hoursByDeal[String(b.pipedriveDealId)] || [], acksFor(b));
    b.resourcing = st;
    b.resourcingStatus = st.key;
    /* The CRM's own flag WINS.
       This used to be `b.refuellingRequired = !!st.refuellingRequired`, which
       overwrote what the feed sold with a value derived from engine-hour rows.
       STATE.hoursByDeal is only ever populated for a jobsheet somebody has
       opened this session (there is no bulk hours endpoint), so for every
       other deal that derivation ran on an empty array and answered false -
       destroying a `refuellingRequired: true` that came straight from the
       deal. The fuel chip vanished and the hero tile read "Not needed" on a
       hire sold with ongoing refuelling. Only ever ADD to it. */
    if (st.refuellingRequired) b.refuellingRequired = true;
  });
}

function loadAllocationSummary() {
  if (!CONFIG.apiBase || !window.fetch) return;
  fetch(CONFIG.apiBase.replace(/\/$/, "") + "/allocations", { headers: { "Accept": "application/json" } })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      var byDeal = {};
      (data.allocations || []).forEach(function (a) {
        var k = String(a.pipedrive_deal_id);
        (byDeal[k] = byDeal[k] || []).push(a);
      });
      STATE.allocationsByDeal = byDeal;
      applyResourcingStatuses();
      render();
    })
    .catch(function () { /* resourcing feed unavailable: CRM statuses stand */ });
}

function loadStaffConflicts() {
  if (!CONFIG.apiBase || !window.fetch) return;
  fetch(CONFIG.apiBase.replace(/\/$/, "") + "/staff?action=conflicts",
    { headers: { "Accept": "application/json" } })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      var map = {};
      (data.conflicted_deal_ids || []).forEach(function (id) { map[String(id)] = true; });
      STATE.staffConflicts = map;
      STATE.staffConflictPartners = data.conflicts_by_deal || {};
      render();
    })
    .catch(function () { /* staff conflict feed unavailable — no icons shown */ });
}

/* Called by fleet.js after any allocation / hours change so the open jobsheet
   AND the calendar pill update together from real allocation state. */
window.NexusJobsheetSync = function (dealId, allocations, engineHours) {
  STATE.allocationsByDeal = STATE.allocationsByDeal || {};
  STATE.allocationsByDeal[String(dealId)] = allocations || [];
  STATE.hoursByDeal = STATE.hoursByDeal || {};
  if (engineHours) STATE.hoursByDeal[String(dealId)] = engineHours;
  applyResourcingStatuses();
  render();
  var b = null;
  STATE.bookings.forEach(function (x) { if (String(x.pipedriveDealId) === String(dealId)) b = x; });
  if (b && document.getElementById("jsStatusPill")) jsUpdateStatusUI(b);
  return b;
};

/*
 * The pill beside the clock says what the board is actually showing.
 *
 * refresh() has always called syncDbIndicator "if it exists", and it did not:
 * the function was lost in a refactor, so the pill read a green "Live data"
 * from the first paint, before a single booking had loaded, and went on
 * reading it if the feed never answered. Three honest states: loading (until
 * the first read lands), live, and not live (sample data on screen because
 * the feed could not be reached). A routine refresh does not flicker it.
 */
function syncDbIndicator() {
  var pill = document.getElementById("dbIndicator"), text = document.getElementById("dbIndicatorText");
  if (!pill || !text) return;
  var state = !STATE.loaded ? "updating" : STATE.live ? "live" : (CONFIG.apiBase ? "off" : "sample");
  pill.classList.toggle("updating", state === "updating");
  pill.classList.toggle("off", state === "off");
  pill.classList.toggle("sample", state === "sample");
  text.textContent = state === "updating" ? "Loading" : state === "live" ? "Live data" : state === "off" ? "Feed offline" : "Sample data";
}

function refresh() {
  STATE.updating = true;
  syncDbIndicator();
  updateDataSourceNote();
  /* The list of deleted lines and accepted warnings is read WITH the feed,
     every refresh, and the two land together. Read once at start-up, a line
     deleted on the yard tablet never reached the office screen; read after
     the feed, the feed (cached for a minute on the server) would paint a
     line that was deleted ten seconds ago before the list took it off again.
     Never held up by it for long: a slow read is left to finish on its own,
     and the first load is read by init() as it always was. */
  var acksRead = STATE.acksLoaded
    ? Promise.race([loadAcknowledgements(), delay(2500)]).catch(function () {})
    : Promise.resolve();
  return Promise.all([loadBookings(), acksRead]).then(function (both) {
    var bookings = both[0];
    STATE.updating = false;
    STATE.bookings = bookings;
    STATE.lastUpdated = new Date();
    STATE.loaded = true;
    applyRemovedLinesAll();
    syncDbIndicator();
    updateDataSourceNote();
    populateFilterOptions();
    render();
    loadAllocationSummary();
    loadStaffConflicts();
    loadEvents();
  });
}

/*
 * Typed events for a generous window around the cursor.
 *
 * Deliberately wide (a year back, a year forward) and loaded once rather than
 * per navigation: these are hundreds of rows, not thousands, and refetching on
 * every arrow press made the board flicker. Failure is silent by design - if
 * the events endpoint is down the board shows hires exactly as it always did.
 */
function loadEvents() {
  if (!window.NexusEvents) return Promise.resolve();
  var from = addDays(STATE.cursor, -365), to = addDays(STATE.cursor, 365);
  // ymdStr is the local-date helper this file already has (app.js ~448); the
  // inline toISOString version shifted both ends of the window by a day.
  var ymd = ymdStr;
  return window.NexusEvents.load(ymd(from), ymd(to)).then(function (items) {
    STATE.events = items || [];
    render();
  });
}

/*
 * The type toggle bar.
 *
 * Injected next to the existing filters rather than into the rail, because it
 * is a filter and belongs with the others. Created once and reused; re-running
 * only repaints the chips.
 */
function renderTypeToggles() {
  if (!window.NexusEvents) return;
  var host = document.getElementById("eventToggles");
  if (!host) {
    var bar = document.querySelector(".filters") || document.querySelector(".toolbar");
    if (!bar) return;
    host = document.createElement("div");
    host.id = "eventToggles";
    bar.appendChild(host);
  }
  if (host.dataset.painted === "1") return;
  window.NexusEvents.renderToggles(host, function () { render(); });
  host.dataset.painted = "1";
}

function updateDataSourceNote() {
  var note = document.getElementById("dataSourceNote");
  if (!note) return;
  if (!STATE.loaded && CONFIG.apiBase) {
    note.innerHTML = "Loading live data from the Nexy hire pipeline\u2026";
  } else if (STATE.live) {
    note.innerHTML = "Live data - synced from the Nexy CRM hire pipeline.";
  } else if (CONFIG.apiBase) {
    note.innerHTML = "Showing sample data - couldn't reach the live Nexy feed just now; it will retry automatically.";
  } else {
    note.innerHTML = "Sample data mode - connect the Nexy hire feed to go live. See README.";
  }
}

// ---------- rendering ----------
function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }

/* ==========================================================================
 * Drag a typed event to another day to reschedule it.
 *
 * Only typed events move: a HIRE or PLANNED OUTAGE comes from the CRM feed and
 * its dates live in the CRM, so there is nowhere here to save a move to - those
 * tiles stay put. A single-day event dropped on a new day starts on that day; a
 * multi-day event keeps its length, shifting its end by the same number of days.
 *
 * The move is saved through the same PATCH the editor uses (which also pins the
 * event, so the next feed sync will not drag it back). Wiring is delegated on
 * the calendar root once, so it survives every re-render without re-binding.
 * ======================================================================== */
var EVENT_DRAG = null;

function ymdStr(d) {
  var x = startOfDay(d), m = x.getMonth() + 1, day = x.getDate();
  return x.getFullYear() + "-" + (m < 10 ? "0" : "") + m + "-" + (day < 10 ? "0" : "") + day;
}
function dayDiff(a, b) {
  return Math.round((new Date(b + "T00:00:00").getTime() - new Date(a + "T00:00:00").getTime()) / 86400000);
}
function addDaysStr(s, n) {
  var d = new Date(s + "T00:00:00"); d.setDate(d.getDate() + n);
  return ymdStr(d);
}

/* Mark an event tile as draggable and stash what a drop needs to know. */
function makeEventDraggable(elm, b) {
  if (!elm || !b || b.kind !== "event" || !b.eventId) return;
  elm.setAttribute("draggable", "true");
  elm.classList.add("ev-draggable");
  elm.dataset.eventId = b.eventId;
  elm.dataset.evStart = b.startDate || "";
  elm.dataset.evEnd = b.endDate || "";
  elm.dataset.evTitle = b.customer || "Event";
}

/* A brief, non-blocking status message (drag save feedback, iframe-safe). */
function evToast(msg, ok) {
  var t = el("div", "ev-toast " + (ok ? "ok" : "err")); t.textContent = msg;
  document.body.appendChild(t);
  requestAnimationFrame(function () { t.classList.add("show"); });
  setTimeout(function () {
    t.classList.remove("show");
    setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 300);
  }, 2400);
}

function setupEventDrag() {
  var root = document.getElementById("calendarRoot");
  if (!root || root.__evDragWired) return;
  root.__evDragWired = true;

  function clearTargets() {
    var ns = root.querySelectorAll(".ev-drop-target");
    for (var i = 0; i < ns.length; i++) ns[i].classList.remove("ev-drop-target");
  }
  function cellFrom(target) { return target && target.closest ? target.closest("[data-date]") : null; }

  root.addEventListener("dragstart", function (e) {
    var tile = e.target && e.target.closest ? e.target.closest(".ev-draggable[data-event-id]") : null;
    if (!tile) return;
    EVENT_DRAG = { id: tile.dataset.eventId, start: tile.dataset.evStart, end: tile.dataset.evEnd, title: tile.dataset.evTitle };
    try { e.dataTransfer.setData("text/plain", EVENT_DRAG.id); e.dataTransfer.effectAllowed = "move"; } catch (x) {}
    tile.classList.add("ev-dragging");
  });

  root.addEventListener("dragend", function () {
    EVENT_DRAG = null;
    clearTargets();
    var ds = root.querySelectorAll(".ev-dragging");
    for (var i = 0; i < ds.length; i++) ds[i].classList.remove("ev-dragging");
  });

  root.addEventListener("dragover", function (e) {
    if (!EVENT_DRAG) return;
    var cell = cellFrom(e.target);
    if (!cell) return;
    e.preventDefault();                                   // required, or drop never fires
    try { e.dataTransfer.dropEffect = "move"; } catch (x) {}
    if (!cell.classList.contains("ev-drop-target")) { clearTargets(); cell.classList.add("ev-drop-target"); }
  });

  root.addEventListener("drop", function (e) {
    if (!EVENT_DRAG) return;
    var cell = cellFrom(e.target);
    if (!cell) return;
    e.preventDefault();
    var to = cell.getAttribute("data-date");
    var payload = EVENT_DRAG;
    clearTargets();
    if (!to || !payload || !window.NexusEvents) return;
    if (to === payload.start) return;                     // dropped back on the same day
    var delta = dayDiff(payload.start, to);
    var newEnd = payload.end ? addDaysStr(payload.end, delta) : null;
    window.NexusEvents.save({ start_date: to, end_date: newEnd }, payload.id).then(function (r) {
      if (r && r.ok) { loadEvents(); }
      else { evToast((r && r.error) || "Could not move the event.", false); }
    });
  });
}

function bookingCard(b, compact) {
  var sm = statusMeta(b), tm = typeMeta(b);
  var card = el("div", "booking-card " + tm.cls + " " + sm.cls + (compact ? " compact" : "") + (b.prospective ? " is-prospective" : ""));
  card.setAttribute("data-id", b.id);
  var size = allocatedLine(b) || soldSizeText(b) || "Size TBC";
  // Use the helper, not the raw field: typed events never carry durationDays,
  // so the Day card said "Duration TBC" for a job the List view called 3 days.
  var _dd = durationDays(b);
  var dur = _dd ? (_dd + (_dd === 1 ? " day" : " days")) : "Duration TBC";
  var cardConflict = STATE.staffConflicts && STATE.staffConflicts[String(b.pipedriveDealId)];
  card.innerHTML =
    '<div class="bc-top"><span class="bc-cust">' + escapeHtml(b.customer || "Unknown customer") + '</span>' +
    (cardConflict ? '<span class="bc-staff-conflict" title="Staff scheduling conflict">' + STAFF_CONFLICT_SVG + '</span>' : '') +
    '</div>' +
    '<div class="bc-subrow"><span class="bc-site">' + escapeHtml(b.suburb || b.site || "Site TBC") + '</span>' +
    '<span class="bc-status">' + sm.label + '</span></div>' +
    (compact ? "" :
      '<div class="bc-meta"><span>' + escapeHtml(size) + '</span><span>' + tm.label + '</span></div>' +
      '<div class="bc-dates">' + fmtShort(bStart(b)) + ' &rarr; ' + fmtShort(bEnd(b)) + ' &middot; ' + dur + '</div>' +
      '<div class="bc-owner">' + escapeHtml(b.dealOwner || "Unassigned") + '</div>');
  card.addEventListener("click", function () { if (opensInCrm(b)) { window.open(dealUrl(b), "_blank", "noopener"); return; } openModal(b); });
  makeEventDraggable(card, b);
  return card;
}

/* ============================================================================
 * MERGE GROUPS — bookings that are really ONE job (e.g. JB Sheetmetal split
 * across two deals) are linked so the board draws them as a single row. This is
 * non-destructive: the CRM deals + invoices are untouched, we only record the
 * grouping (api/groups). Detection suggests likely merges; a manager confirms.
 * ========================================================================== */
function groupsApiBase() { return (CONFIG.apiBase || "/api").replace(/\/$/, ""); }
function groupsAuthHeaders() {
  var h = { "Content-Type": "application/json" };
  var t = ""; try { t = localStorage.getItem("nexusFleetAdminToken") || ""; } catch (e) {}
  if (t) h["x-fleet-admin-token"] = t;
  return h;
}
function normName(s) { return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); }

function loadGroups() {
  return fetch(groupsApiBase() + "/groups", { headers: { Accept: "application/json" } })
    .then(function (r) { return r.json(); })
    .then(function (d) { STATE.groups = (d && d.groups) || {}; })
    .catch(function () { STATE.groups = STATE.groups || {}; });
}

/* Dismissed pending bookings: a set of deal ids to hide while they are still
   prospective (not won). Kept server-side so a dismissal sticks across devices
   and the office screen, and reappears the moment the deal is marked won. */
function loadDismissals() {
  return fetch(groupsApiBase() + "/dismissals", { headers: { Accept: "application/json" } })
    .then(function (r) { return r.json(); })
    .then(function (d) { STATE.dismissed = new Set((d && d.dismissed) || []); })
    .catch(function () { STATE.dismissed = STATE.dismissed || new Set(); });
}

/* Remove a pending (not-won) booking from the board. Prospective only — a won
   booking has no dismiss control and is never filtered by this. */
function dismissBooking(b) {
  if (!b || !b.prospective) return;
  if (!groupsAuthHeaders()["x-fleet-admin-token"]) {
    alert("Enter the Fleet admin token (Sync view) to dismiss bookings.");
    return;
  }
  if (!window.confirm("Remove this pending booking" + (b.customer ? " (" + b.customer + ")" : "") +
    " from the board?\n\nIt won't come back unless the deal is marked won in Nexy.")) return;
  fetch(groupsApiBase() + "/dismissals", {
    method: "POST", headers: groupsAuthHeaders(),
    body: JSON.stringify({ dealId: String(b.pipedriveDealId) })
  })
    .then(function (r) { return r.json(); })
    .then(function (res) { if (!res.ok) throw new Error(res.error || "Dismiss failed"); return loadDismissals(); })
    .then(function () { render(); })
    .catch(function (e) { alert(e.message); });
}
/* Who is at this screen.

   Every recorded_by on this board - engine hours, refuels, and now accepted
   warnings - is meant to be somebody's name. Until now the only way to get one
   in was to retype it into a box on each dialog, so most rows carried nobody,
   and "accepted by nobody" is not an audit trail.

   Asked once, kept on the device, changeable from Sync. */
var NEXUS_WHO_KEY = "nexusStaffName";

function jsWho(opts) {
  opts = opts || {};
  var name = "";
  try { name = (localStorage.getItem(NEXUS_WHO_KEY) || "").trim(); } catch (e) {}
  if (name || !opts.ask) return name;
  var typed = window.prompt(
    "Your name, so what you record on this board has somebody against it.\n" +
    "(Kept on this device. Change it any time under Sync.)", "");
  return jsSetWho(typed);
}

function jsSetWho(name) {
  name = String(name == null ? "" : name).trim().slice(0, 120);
  try {
    if (name) localStorage.setItem(NEXUS_WHO_KEY, name);
    else localStorage.removeItem(NEXUS_WHO_KEY);
  } catch (e) {}
  return name;
}

/* Accepted dispatch warnings, per deal, kept server-side so an acceptance
   sticks across devices and the office screen — and so it is somebody's name
   against it, not an anonymous click in one browser's localStorage.

   The acceptance is keyed to the exact fact (see undersizeKey), so swapping
   the unit or changing what was sold brings the warning straight back. */
/* Reads are numbered as they start, and an answer is only used if nothing
   newer is already held: a later read's answer, or a save made on this screen
   (see setLocalAck). This is no longer only run at start-up and after a save -
   opening a jobsheet re-reads too - so a slow read can land AFTER the one that
   followed a save. Unnumbered, it would put back a list from before the save
   and the notice would go from confirmed back to required on its own. */
var ACK_READS = 0, ACK_HELD = 0;
function loadAcknowledgements() {
  var read = ++ACK_READS;
  return fetch(groupsApiBase() + "/acknowledgements", { headers: { Accept: "application/json" } })
    .then(function (r) { return r.json(); })
    .then(function (d) {
      if (read <= ACK_HELD) return;
      ACK_HELD = read;
      var by = {};
      ((d && d.acknowledgements) || []).forEach(function (row) {
        var k = String(row.deal_id);
        (by[k] = by[k] || []).push(row);
      });
      STATE.acks = by;
      STATE.acksLoaded = true;
      // Recompute, not just re-render. The tile colour is read from
      // b.resourcingStatus, which was worked out before the acknowledgements
      // arrived, so an accepted warning kept colouring the calendar even
      // though the open jobsheet agreed it was settled.
      applyResourcingStatuses();
    })
    .catch(function () { STATE.acks = STATE.acks || {}; });
}

function acksFor(b) {
  var by = STATE.acks || {};
  return (by[String(b.pipedriveDealId)] || []).concat(by[String(b.crmDealId)] || []);
}

/* Accept one warning, or take the acceptance back. Admin-gated: this is the
   one control on the jobsheet that can stop a fault blocking dispatch. */
function ackWarning(b, key, text) {
  if (!groupsAuthHeaders()["x-fleet-admin-token"]) {
    alert("Enter the Fleet admin token (Sync view) to accept a warning.");
    return;
  }
  /* Asked BEFORE the decision, and required. An acceptance is somebody
     overriding a dispatch check; unsigned, it is just the warning gone. */
  var who = jsWho({ ask: true });
  if (!who) { alert("Enter your name first - an accepted warning has to have somebody against it."); return; }
  var why = window.prompt(
    "Accept this warning and stop it blocking dispatch?\n\n" + text +
    "\n\nAccepted by: " + who +
    "\n\nIt comes back by itself if the unit is swapped or the job is resold at a different size.\n\nWhy is it acceptable? (optional)");
  if (why === null) return; // cancelled
  fetch(groupsApiBase() + "/acknowledgements", {
    method: "POST", headers: groupsAuthHeaders(),
    body: JSON.stringify({ dealId: String(b.pipedriveDealId), key: key, text: text, note: why || null, by: who || null })
  })
    .then(function (r) { return r.json(); })
    .then(function (res) { if (!res.ok) throw new Error(res.error || "Could not accept the warning"); return loadAcknowledgements(); })
    .then(function () { jsUpdateStatusUI(b); render(); })
    .catch(function (e) { alert(e.message); });
}

function unackWarning(b, key) {
  if (!groupsAuthHeaders()["x-fleet-admin-token"]) {
    alert("Enter the Fleet admin token (Sync view) to change this.");
    return;
  }
  fetch(groupsApiBase() + "/acknowledgements?dealId=" + encodeURIComponent(String(b.pipedriveDealId)) +
        "&key=" + encodeURIComponent(key), { method: "DELETE", headers: groupsAuthHeaders() })
    .then(function (r) { return r.json(); })
    .then(function (res) { if (!res.ok) throw new Error(res.error || "Could not undo"); return loadAcknowledgements(); })
    .then(function () { jsUpdateStatusUI(b); render(); })
    .catch(function (e) { alert(e.message); });
}

/* The saved acknowledgement for one key on this job, or null.

   Rows are held exactly as the API sends them: warning_key, acknowledged_by,
   acknowledged_at. The electrical card used to look for `key`, `by` and `at`.
   Those are the names computeJobStatus gives a row AFTER it has reshaped it
   for the hero; nothing that came off the wire has ever carried them. So a
   confirmation saved, with a name and a time against it, and the card could
   not find it: the amber notice stayed up on jobs that had been confirmed,
   however many times Confirm was pressed. */
function ackRowFor(b, key) {
  var hit = null;
  acksFor(b).forEach(function (a) { if (a && String(a.warning_key) === String(key)) hit = a; });
  return hit;
}

/* Put one row into STATE.acks, or take it out (row = null), the moment the
   server says the write went through.

   loadAcknowledgements swallows its own failures. On a phone that got the save
   through and then lost the re-read, the sheet repainted from the list it had
   before and looked exactly as if nothing had been saved. */
function setLocalAck(b, key, row) {
  ACK_HELD = ACK_READS;   /* every read already on its way was asked before this */
  var by = STATE.acks = STATE.acks || {};
  [String(b.pipedriveDealId), String(b.crmDealId)].forEach(function (k) {
    if (by[k]) by[k] = by[k].filter(function (a) { return String(a.warning_key) !== String(key); });
  });
  if (row) {
    var mine = String(b.pipedriveDealId);
    (by[mine] = by[mine] || []).push(row);
  }
}

/* What to tell somebody when the save did not happen. fetch reports no signal
   in the browser's own words ("Failed to fetch", "Load failed"), and none of
   them mean anything to the person holding the phone. */
function ackFailure(e) {
  var m = String((e && e.message) || "");
  if (/failed to fetch|load failed|networkerror/i.test(m)) return "Could not reach the board. Check the connection and try again.";
  return m || "Try again.";
}

/* What a confirmation is recorded as. The same words the rows already saved
   carry, so old and new read as one list. */
var ELEC_ACK_TEXT = "Electrical connection \u2014 electrician, isolation plan and inspection confirmed";

/* Confirm the electrical notice, or take the confirmation back. One click each
   way.

   It used to go through ackWarning, the size warnings' path, which asks "Accept
   this warning and stop it blocking dispatch? ... Why is it acceptable?". That
   question is right for an undersized generator, where accepting overrides a
   dispatch check. It was wrong here in every clause: this notice has never
   blocked dispatch, nothing about it comes back when a unit is swapped, and the
   button already says Confirm. A second question about the same click is one
   people learn to click through.

   Still signed. The admin token and a name are required, and the name and the
   time are what the green notice then shows. Undo sits where Confirm was. */
function setElectricalConfirmed(b, btn, confirmed) {
  if (!groupsAuthHeaders()["x-fleet-admin-token"]) {
    alert("Enter the Fleet admin token (Sync view) to " + (confirmed ? "confirm this." : "change this."));
    return;
  }
  var who = "";
  if (confirmed) {
    who = jsWho({ ask: true });
    if (!who) { alert("Enter your name first - a confirmation has to have somebody against it."); return; }
  }
  var dealId = String(b.pipedriveDealId);
  var key = btn.getAttribute(confirmed ? "data-ack-key" : "data-unack-key");
  /* Say it is happening, and take the button away while it is: on a slow
     connection a second tap would be a second save. data-saving keeps
     jsPaintElecNotice from putting the button back early. */
  var holder = btn.closest("#jsElecHolder");
  if (holder) holder.setAttribute("data-saving", "1");
  function saved() { if (holder) holder.removeAttribute("data-saving"); jsPaintElecNotice(b); }
  btn.disabled = true;
  btn.textContent = "Saving\u2026";
  var sent = confirmed
    ? fetch(groupsApiBase() + "/acknowledgements", {
        method: "POST", headers: groupsAuthHeaders(),
        body: JSON.stringify({ dealId: dealId, key: key, text: ELEC_ACK_TEXT, note: null, by: who })
      })
    : fetch(groupsApiBase() + "/acknowledgements?dealId=" + encodeURIComponent(dealId) +
            "&key=" + encodeURIComponent(key), { method: "DELETE", headers: groupsAuthHeaders() });
  sent
    .then(function (r) {
      /* An error page is not JSON. Say which error, not "Unexpected token <". */
      return r.json().catch(function () { throw new Error("The board returned an error (HTTP " + r.status + "). Try again."); });
    })
    .then(function (res) {
      if (!res.ok) throw new Error(res.error || "The board did not accept it. Try again.");
      /* The API answers a save with the row it stored: its clock, not this
         device's. The stand-in is only for an answer that came back without. */
      setLocalAck(b, key, confirmed
        ? (res.acknowledgement || { deal_id: dealId, warning_key: key, warning_text: ELEC_ACK_TEXT, note: null,
                                    acknowledged_by: who, acknowledged_at: new Date().toISOString() })
        : null);
      return loadAcknowledgements();
    })
    .then(saved)
    .catch(function (e) {
      /* Put the button back first, so the sheet is usable behind the alert,
         then ask the server what it actually holds: a save whose answer was
         lost on the way back did happen, and the notice should say so. */
      saved();
      loadAcknowledgements().then(function () { jsPaintElecNotice(b); });
      alert((confirmed ? "The confirmation was not saved.\n\n" : "The confirmation was not removed.\n\n") + ackFailure(e));
    });
}

/* ---------- delete a line from a job, or put it back ----------
   Justin, 3 Dec 2026: "Enable a line item to be deleted, ie: Generator
   20 kVA #2, Tue 1 Dec to Mon 7 Dec, 7 days".

   A deletion is one signed row in the acknowledgements table (who, when, the
   words on the line), keyed to exactly what the deal sold, so it lapses by
   itself if the quote changes. It changes nothing in Nexy: the deal and its
   quote stand. The rules are in resourcing-status.js (applyRemovedLines).

   fleet.js draws the Delete and Put back buttons and calls these. Both answer
   done({ ok, error? }) and never throw; the screen is repainted from the
   booking before done is called. */
function jobLineBookings(b) {
  /* The booking the sheet was opened with, and the copy the last refresh
     brought in: the same job, possibly two objects. */
  var list = [b];
  (STATE.bookings || []).forEach(function (x) {
    if (x !== b && x && !x.isGroup && String(x.pipedriveDealId) === String(b.pipedriveDealId)) list.push(x);
  });
  return list;
}
function jobLineRepaint(b) {
  var RS = window.NexusResourcing;
  jobLineBookings(b).forEach(function (x) { if (RS && RS.applyRemovedLines) RS.applyRemovedLines(x, acksFor(x)); });
  applyResourcingStatuses();
  render();
  if (document.getElementById("jsStatusPill")) {
    var cur = jobLineBookings(b).pop();
    jsUpdateStatusUI(cur);
  }
}
/* One change to a job's lines at a time. Which record a deletion writes
   depends on the ones already saved ("the second of three"), so two sent
   together would both write the first and one line would quietly stay. */
var JOB_LINE_BUSY = {};
function jobLineBusy(b, done) {
  var id = String(b.pipedriveDealId);
  if (JOB_LINE_BUSY[id]) { done({ ok: false, error: "The last change to this job is still saving. Try again in a moment." }); return true; }
  JOB_LINE_BUSY[id] = true;
  return false;
}
function jobLineFree(b) { delete JOB_LINE_BUSY[String(b.pipedriveDealId)]; }

function removeJobLine(b, line, done) {
  done = done || function () {};
  var RS = window.NexusResourcing;
  if (!b || !RS || !RS.removalForSlot) { done({ ok: false, error: "This line cannot be deleted here." }); return; }
  if (!groupsAuthHeaders()["x-fleet-admin-token"]) { done({ ok: false, error: "Enter the Fleet admin token (Sync view) to delete a line." }); return; }
  if (jobLineBusy(b, done)) return;
  var finish = done;
  done = function (r) { jobLineFree(b); finish(r); };
  var rec = line && line.kind === "stock" ? RS.removalForCable(b) : RS.removalForSlot(b, line && line.slot, acksFor(b));
  if (!rec) { done({ ok: false, error: "A job keeps at least one generator line, so this one stays." }); return; }
  /* Asked once per device and kept. A deletion with a name against it is the
     record; with no name it still carries its time. */
  var who = jsWho({ ask: true });
  var dealId = String(b.pipedriveDealId);
  var text = String((line && line.text) || rec.label).slice(0, 400);
  fetch(groupsApiBase() + "/acknowledgements", {
    method: "POST", headers: groupsAuthHeaders(),
    body: JSON.stringify({ dealId: dealId, key: rec.key, text: text, note: "Line deleted on the jobsheet", by: who || null })
  })
    .then(function (r) { return r.json().catch(function () { throw new Error("The board returned an error (HTTP " + r.status + "). Try again."); }); })
    .then(function (res) {
      if (!res.ok) throw new Error(res.error || "The board did not accept it. Try again.");
      setLocalAck(b, rec.key, res.acknowledgement || { deal_id: dealId, warning_key: rec.key, warning_text: text,
        note: "Line deleted on the jobsheet", acknowledged_by: who || null, acknowledged_at: new Date().toISOString() });
      jobLineRepaint(b);
      done({ ok: true, key: rec.key, label: rec.label });
      loadAcknowledgements().then(render);
    })
    .catch(function (e) { done({ ok: false, error: ackFailure(e) }); });
}
function restoreJobLine(b, key, done) {
  done = done || function () {};
  if (!b || !key) { done({ ok: false, error: "Nothing to put back." }); return; }
  if (!groupsAuthHeaders()["x-fleet-admin-token"]) { done({ ok: false, error: "Enter the Fleet admin token (Sync view) to put a line back." }); return; }
  if (jobLineBusy(b, done)) return;
  var finish = done;
  done = function (r) { jobLineFree(b); finish(r); };
  /* Under whichever id the record was written against. */
  var row = ackRowFor(b, key);
  var dealId = String((row && row.deal_id) || b.pipedriveDealId);
  fetch(groupsApiBase() + "/acknowledgements?dealId=" + encodeURIComponent(dealId) + "&key=" + encodeURIComponent(key),
        { method: "DELETE", headers: groupsAuthHeaders() })
    .then(function (r) { return r.json().catch(function () { throw new Error("The board returned an error (HTTP " + r.status + "). Try again."); }); })
    .then(function (res) {
      if (!res.ok) throw new Error(res.error || "The board did not accept it. Try again.");
      setLocalAck(b, key, null);
      jobLineRepaint(b);
      done({ ok: true });
      loadAcknowledgements().then(render);
    })
    .catch(function (e) { done({ ok: false, error: ackFailure(e) }); });
}
window.NexusJobLines = { remove: removeJobLine, restore: restoreJobLine, fmtWhen: function (v) { return jsFmtAckWhen(v); } };

function groupOfBooking(b) {
  var g = STATE.groups || {};
  return g[String(b.pipedriveDealId)] || g[String(b.crmDealId)] || null;
}

/* Collapse bookings sharing a group into one synthetic "grouped" booking. */
function applyGroups(bookings) {
  var g = STATE.groups || {};
  if (!g || !Object.keys(g).length) return bookings;
  var byGroup = {}, out = [];
  bookings.forEach(function (b) {
    var m = groupOfBooking(b);
    if (!m) { out.push(b); return; }
    (byGroup[m.group_id] = byGroup[m.group_id] || { members: [], label: m.label }).members.push(b);
  });
  Object.keys(byGroup).forEach(function (gid) {
    var members = byGroup[gid].members;
    if (members.length === 1) { out.push(members[0]); return; }
    out.push(makeGroupBooking(gid, members, byGroup[gid].label));
  });
  return out;
}
function makeGroupBooking(gid, members, label) {
  members = members.slice().sort(function (a, z) { return (bStart(a) || new Date(0)) - (bStart(z) || new Date(0)); });
  var start = null, end = null;
  members.forEach(function (b) {
    var s = bStart(b), e = bEnd(b) || s;
    if (s && (!start || s < start)) start = s;
    if (e && (!end || e > end)) end = e;
  });
  var sizes = members.map(function (b) { return b.generatorSize; }).filter(Boolean);
  var units = members.reduce(function (acc, b) { return acc.concat(b.allocatedUnits || []); }, []);
  var head = members[0];
  return Object.assign({}, head, {
    isGroup: true, groupId: gid, members: members, memberCount: members.length,
    allocatedUnits: units,
    pipedriveDealId: "grp:" + gid,
    customer: label || head.customer,
    generatorSize: sizes.length ? (sizes.length > 2 ? sizes.slice(0, 2).join(", ") + " +" + (sizes.length - 2) : sizes.join(", ")) : head.generatorSize,
    jobNumber: null,
    startDate: start ? ymdStr(start) : head.startDate,
    endDate: end ? ymdStr(end) : head.endDate,
    durationDays: (start && end) ? Math.round((startOfDay(end) - startOfDay(start)) / 86400000) + 1 : head.durationDays,
    status: members.some(function (b) { return b.status !== "confirmed" && b.status !== "completed" && !b.prospective; }) ? "needs-review" : head.status,
  });
}

function datesNearby(a, b, gapDays) {
  var as = startOfDay(bStart(a)).getTime(), ae = startOfDay(bEnd(a) || bStart(a)).getTime();
  var bs = startOfDay(bStart(b)).getTime(), be = startOfDay(bEnd(b) || bStart(b)).getTime();
  var gap = gapDays * 86400000;
  return (as - gap) <= be && (bs - gap) <= ae;
}
/* Same customer + same suburb + overlapping/adjacent dates, among ungrouped. */
function suggestGroups(bookings) {
  var pool = bookings.filter(function (b) {
    return !b.isGroup && !b.prospective && b.status !== "cancelled" && b.status !== "completed" && bStart(b) && !groupOfBooking(b);
  });
  var byCust = {};
  pool.forEach(function (b) { var k = normName(b.customer); if (k) (byCust[k] = byCust[k] || []).push(b); });
  var out = [];
  Object.keys(byCust).forEach(function (k) {
    var list = byCust[k]; if (list.length < 2) return;
    var used = {};
    list.forEach(function (b, i) {
      if (used[i]) return;
      var cluster = [b]; used[i] = 1;
      for (var j = i + 1; j < list.length; j++) {
        if (used[j]) continue;
        var c = list[j];
        var sameSub = normName(b.suburb || b.site) === normName(c.suburb || c.site) || !b.suburb || !c.suburb;
        if (sameSub && datesNearby(b, c, 2)) { cluster.push(c); used[j] = 1; }
      }
      if (cluster.length >= 2) out.push(cluster);
    });
  });
  return out;
}

function mergeBookings(dealIds, label) {
  if (!groupsAuthHeaders()["x-fleet-admin-token"]) { alert("Enter the Fleet admin token (Sync view) to merge bookings."); return Promise.resolve(); }
  return fetch(groupsApiBase() + "/groups", { method: "POST", headers: groupsAuthHeaders(), body: JSON.stringify({ dealIds: dealIds, label: label }) })
    .then(function (r) { return r.json(); })
    .then(function (res) { if (!res.ok) throw new Error(res.error || "Merge failed"); return loadGroups(); })
    .then(function () { render(); })
    .catch(function (e) { alert(e.message); });
}
function unmergeGroup(groupId) {
  return fetch(groupsApiBase() + "/groups?groupId=" + encodeURIComponent(groupId), { method: "DELETE", headers: groupsAuthHeaders() })
    .then(function (r) { return r.json(); })
    .then(function (res) { if (!res.ok) throw new Error(res.error || "Unmerge failed"); return loadGroups(); })
    .then(function () { closeModal(); render(); })
    .catch(function (e) { alert(e.message); });
}

/* Suggestions banner above the board. */
function renderMergeBar(suggestions) {
  var host = document.getElementById("calendarRoot");
  var bar = document.getElementById("mergeBar");
  if (!suggestions.length) { if (bar) bar.parentNode.removeChild(bar); return; }
  if (!bar) { bar = el("div"); bar.id = "mergeBar"; host.parentNode.insertBefore(bar, host); }
  bar.className = "merge-bar";
  var names = suggestions.slice(0, 3).map(function (c) { return escapeHtml(c[0].customer || "?") + " (" + c.length + ")"; }).join(", ");
  bar.innerHTML =
    '<span class="merge-bar-txt"><strong>' + suggestions.length + '</strong> possible ' + (suggestions.length === 1 ? "merge" : "merges") +
    ' &mdash; ' + names + (suggestions.length > 3 ? "…" : "") + '</span>' +
    '<button class="merge-bar-btn" id="mergeReviewBtn" type="button">Review merges</button>' +
    '<button class="merge-bar-x" id="mergeDismiss" type="button" title="Hide for now">×</button>';
  bar.querySelector("#mergeReviewBtn").addEventListener("click", function () { openMergeReview(suggestions); });
  bar.querySelector("#mergeDismiss").addEventListener("click", function () { STATE.mergeBarHidden = true; bar.parentNode.removeChild(bar); });
}

function openMergeReview(suggestions) {
  var m = document.getElementById("bookingModal");
  m.classList.remove("jobsheet-modal");
  var rows = suggestions.map(function (c, i) {
    var when = fmtShort(bStart(c[0])) + " – " + fmtShort(c.reduce(function (mx, b) { var e = bEnd(b) || bStart(b); return (!mx || e > mx) ? e : mx; }, null));
    var items = c.map(function (b) { return '<li>' + escapeHtml((b.jobNumber ? b.jobNumber + " · " : "") + (b.generatorSize || "")) + " · " + fmtShort(bStart(b)) + "–" + fmtShort(bEnd(b) || bStart(b)) + '</li>'; }).join("");
    return '<div class="mg-sug"><div class="mg-sug-head"><div><div class="mg-sug-cust">' + escapeHtml(c[0].customer || "Unknown") + '</div>' +
      '<div class="mg-sug-sub">' + escapeHtml(c[0].suburb || c[0].site || "") + ' · ' + when + ' · ' + c.length + ' bookings</div></div>' +
      '<button class="btn primary sm mg-do" data-i="' + i + '">Merge as one job</button></div><ul class="mg-sug-items">' + items + '</ul></div>';
  }).join("");
  m.innerHTML = '<div class="mg-modal"><div class="mg-modal-head"><h3>Suggested merges</h3><button class="modal-close" id="mgClose">×</button></div>' +
    '<p class="mg-modal-intro">These look like one job split across bookings — same customer, site and overlapping dates. Merging groups them into a single row on the board; the deals and invoices stay separate.</p>' +
    '<div class="mg-list">' + rows + '</div></div>';
  document.getElementById("modalBackdrop").hidden = false;
  m.querySelector("#mgClose").addEventListener("click", closeModal);
  m.querySelectorAll(".mg-do").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var c = suggestions[Number(btn.getAttribute("data-i"))];
      btn.disabled = true; btn.textContent = "Merging…";
      mergeBookings(c.map(function (b) { return b.pipedriveDealId; }), c[0].customer).then(function () { closeModal(); });
    });
  });
}

/* A grouped bar/row opens a small chooser of its member jobs. */
function openGroupModal(group) {
  var m = document.getElementById("bookingModal");
  m.classList.remove("jobsheet-modal");
  var items = (group.members || []).map(function (b) {
    return '<button class="mg-member" data-deal="' + escapeHtml(String(b.pipedriveDealId)) + '">' +
      '<span class="mg-member-main">' + escapeHtml((b.jobNumber ? b.jobNumber + " · " : "") + (b.generatorSize || "Booking")) + '</span>' +
      '<span class="mg-member-sub">' + fmtShort(bStart(b)) + " – " + fmtShort(bEnd(b) || bStart(b)) + '</span></button>';
  }).join("");
  m.innerHTML = '<div class="mg-modal"><div class="mg-modal-head"><h3>' + escapeHtml(group.customer || "Merged job") +
    ' <span class="mg-count">' + group.memberCount + ' bookings</span></h3><button class="modal-close" id="mgClose2">×</button></div>' +
    '<p class="mg-modal-intro">One job, grouped from ' + group.memberCount + ' bookings. Open any to see its jobsheet.</p>' +
    '<div class="mg-members">' + items + '</div>' +
    '<div class="mg-modal-foot"><button class="btn ghost sm" id="mgUnmerge">Unmerge</button></div></div>';
  document.getElementById("modalBackdrop").hidden = false;
  m.querySelector("#mgClose2").addEventListener("click", closeModal);
  m.querySelector("#mgUnmerge").addEventListener("click", function () { if (window.confirm("Unmerge this job back into separate bookings?")) unmergeGroup(group.groupId); });
  m.querySelectorAll(".mg-member").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var id = btn.getAttribute("data-deal");
      var bk = (group.members || []).filter(function (x) { return String(x.pipedriveDealId) === id; })[0];
      if (bk) openModal(bk);
    });
  });
}

function render() {
  var root = document.getElementById("calendarRoot");
  /* Sync keeps its DOM across refreshes - see renderSync. Everything else is a
     pure function of the data and is cheaper to rebuild than to diff. */
  if (!(STATE.view === "sync" && document.getElementById("syncPanel"))) root.innerHTML = "";
  var filtered = applyFilters(STATE.bookings);
  var visible = applyGroups(filtered);
  renderConflicts(detectConflicts(visible));
  renderMergeBar(STATE.mergeBarHidden ? [] : suggestGroups(filtered));
  document.body.setAttribute("data-mode", STATE.tv ? "tv" : "desktop");

  // Overlay scheduled SERVICE jobs from the Nexus hub onto the calendar views
  // only (never list/alerts/sync, and never conflict detection above).
  var cal = (window.NexusServiceItems) ? visible.concat(window.NexusServiceItems(STATE.filters) || []) : visible;

  /*
   * Typed events join the same stream, so every renderer below - month, week,
   * day, the span band, lane packing - handles them without knowing they are
   * new. Type toggles apply to hires and outages too, which is why the filter
   * runs over `cal` rather than only over the events: switching "Hire" off has
   * to actually hide hires, not just the events.
   */
  if (window.NexusEvents) {
    cal = cal.concat(STATE.events || []);
    cal = cal.filter(function (item) {
      var key = item.kind === "event" ? item.eventType
              : (item.jobType === "planned-outage" ? "outage" : "hire");
      return !window.NexusEvents.isHidden(key);
    });
    renderTypeToggles();
  }
  if (STATE.view === "month") renderMonth(root, cal);
  else if (STATE.view === "fortnight") renderFortnight(root, cal);
  else if (STATE.view === "week") renderWeek(root, cal);
  else if (STATE.view === "day") renderDay(root, cal);
  else if (STATE.view === "list") renderList(root, visible);
  else if (STATE.view === "missing") renderMissing(root, visible);
  else if (STATE.view === "sync") renderSync(root);
  else if (STATE.view === "fleet") {
    if (window.NexusFleet) window.NexusFleet.renderFleetPage(root);
    else root.innerHTML = "<p class='empty'>Fleet module not loaded.</p>";
    updatePeriodLabel();
    return;
  }
  else if (STATE.view === "staff") {
    if (window.NexusStaff) window.NexusStaff.render(root);
    else root.innerHTML = "<p class='empty'>Staff module not loaded.</p>";
    updatePeriodLabel();
    return;
  }
  else if (STATE.view === "offhire") {
    if (window.NexusOffHire) window.NexusOffHire.render(root);
    else root.innerHTML = "<p class='empty'>Off Hire module not loaded.</p>";
    updatePeriodLabel();
    return;
  }

  updatePeriodLabel();
  var lu = document.getElementById("lastUpdated");
  lu.textContent = STATE.lastUpdated ? "Last updated: " + STATE.lastUpdated.toLocaleTimeString("en-AU") : "";
}
window.__hireRerender = render;

function renderMonth(root, bookings) {
  // Month is now the same continuous timeline as every other view, sized to the
  // weeks that touch this calendar month (Mon of the 1st's week, six weeks on).
  // The old month/span-week grid design has been retired.
  root.innerHTML = "";
  var first = new Date(STATE.cursor.getFullYear(), STATE.cursor.getMonth(), 1);
  renderTimeline(root, bookings, startOfWeek(first), 42, { view: "month" });
}

// ---------- CONTINUOUS TIMELINE (3-Week + Week) ----------
/*
 * A generator hire runs for days or weeks. The old week-row grid (renderSpanWeeks)
 * chopped every hire at each week boundary, repeated its customer label in each
 * week, and stacked the long-runners into a tall near-empty "span band" that
 * shoved the day cells off the bottom of the screen. That is a MONTH calendar's
 * model, wrong for an operations board.
 *
 * This is the operator's board instead: ONE continuous day axis across the whole
 * window and ONE unbroken bar per hire on its own row. A sticky identity column
 * on the left always shows who/where; a sticky day header on top always shows
 * when; today and weekends are banded straight down the grid. No week-wrapping,
 * no repeated labels, no unbounded band. Rows are grouped On hire now / Upcoming /
 * Back this period so the yard sees "what's out and what's coming" at a glance.
 */
function renderTimeline(root, bookings, gridStart, numDays, opts) {
  opts = opts || {};
  gridStart = startOfDay(gridStart);
  var winStart = gridStart;
  var winEnd = startOfDay(addDays(gridStart, numDays - 1));
  var today = startOfDay(new Date());
  var todayCol = Math.round((today.getTime() - winStart.getTime()) / 86400000);

  var rows = bookings.filter(function (b) {
    if (b.status === "cancelled") return false;
    /* The span, not the dates: a 10pm to 6am outage entered on ONE date is
       still running this morning, and belongs on the board until it ends. */
    var sp = timelineSpan(b);
    if (!sp) return false;
    if (sp.e.getTime() < today.getTime()) return false; // forward view: a hire already returned is history
    return !(sp.e.getTime() < winStart.getTime() || sp.s.getTime() > winEnd.getTime());
  });

  var tl = el("div", "tl tl-" + (opts.view || "fortnight"));
  tl.style.setProperty("--tl-days", String(numDays));
  tl.style.setProperty("--tl-qcols", String(numDays * TL_Q)); // the track's real columns: two halves a day
  tl.style.setProperty("--tl-parts", String(TL_Q));
  tl.style.minWidth = "calc(var(--tl-head) + " + numDays + " * var(--tl-col-min))";

  // ---- sticky day header: one row of day columns, banded ----
  var headRow = el("div", "tl-headrow");
  var corner = el("div", "tl-corner");
  corner.innerHTML = '<span class="tl-corner-lbl">' + (opts.view === "week" ? "This week" : "Equipment bookings") +
    '</span><span class="tl-corner-n">' + rows.length + '</span>';
  headRow.appendChild(corner);
  var dayHead = el("div", "tl-daycols");
  for (var d = 0; d < numDays; d++) {
    var date = addDays(gridStart, d);
    var dow = date.getDay();
    var cls = "tl-day";
    if (dow === 0 || dow === 6) cls += " is-weekend";
    if (sameDay(date, today)) cls += " is-today";
    if (dow === 1 && d !== 0) cls += " is-weekstart";
    var cell = el("div", cls);
    var showMonth = date.getDate() === 1 || d === 0;
    cell.innerHTML =
      '<span class="tl-dow">' + date.toLocaleDateString("en-AU", { weekday: "short" }) + '</span>' +
      '<span class="tl-dnum">' + date.getDate() + '</span>' +
      (showMonth ? '<span class="tl-mon">' + date.toLocaleDateString("en-AU", { month: "short" }) + '</span>' : '');
    dayHead.appendChild(cell);
  }
  headRow.appendChild(dayHead);
  tl.appendChild(headRow);

  if (!rows.length) {
    var empty = el("div", "tl-empty");
    empty.innerHTML =
      '<p class="tl-empty-title">Nothing on the board</p>' +
      '<p class="tl-empty-sub">No hires between ' + fmtShort(winStart) + ' and ' + fmtShort(winEnd) +
      ' with the current filters.</p>';
    tl.appendChild(empty);
    root.appendChild(tl);
    return;
  }

  // ---- one combined list: on hire now + upcoming, no section headings ----
  // "Equipment bookings" is a single forward list — what is out now and what is
  // coming next, earliest start first (so live hires lead, then upcoming). Any
  // hire that already came back was dropped above, so there is no past section.
  // Within a day, the morning's job sits above the night's.
  var startQOf = function (b) { var sp = timelineSpan(b); return sp ? sp.startQ : 0; };
  rows = rows.map(function (b) { return { b: b, day: startOfDay(bStart(b)).getTime(), q: startQOf(b) }; })
    .sort(function (a, z) { return a.day - z.day || a.q - z.q || (durationDays(z.b) || 0) - (durationDays(a.b) || 0); })
    .map(function (r) { return r.b; });

  var body = el("div", "tl-body");
  tl.appendChild(body);
  rows.forEach(function (b) { body.appendChild(timelineRow(b, gridStart, numDays, todayCol)); });

  /* Now, as a hairline down today's column. With bars placed by time of day,
     this is what says whether tonight's job is still ahead or already on. */
  if (todayCol >= 0 && todayCol < numDays) {
    var nowAt = new Date();
    var nowLine = el("div", "tl-now");
    nowLine.style.setProperty("--tl-now", ((todayCol + (nowAt.getHours() * 60 + nowAt.getMinutes()) / 1440) / numDays).toFixed(5));
    nowLine.setAttribute("aria-hidden", "true");
    body.appendChild(nowLine);
  }

  root.appendChild(tl);
}

function timelineRow(b, gridStart, numDays, todayCol) {
  var winStart = startOfDay(gridStart);
  var winEnd = startOfDay(addDays(gridStart, numDays - 1));
  var win = timelineSpan(b);
  var s = win.s;
  var e = win.e;
  var segStart = s.getTime() < winStart.getTime() ? winStart : s;
  var segEnd   = e.getTime() > winEnd.getTime()   ? winEnd   : e;
  var startCol = Math.round((segStart.getTime() - winStart.getTime()) / 86400000);
  var endCol   = Math.round((segEnd.getTime()   - winStart.getTime()) / 86400000);
  var contLeft  = s.getTime() < winStart.getTime();
  var contRight = e.getTime() > winEnd.getTime();
  /* The same span in half-day columns. A bar cut off by the edge of the window
     runs to that edge. */
  var q0 = startCol * TL_Q + (contLeft ? 0 : win.startQ);
  var q1 = endCol * TL_Q + (contRight ? TL_Q - 1 : win.endQ);
  var spanQ = q1 - q0 + 1;
  var totalQ = numDays * TL_Q;
  /* Under two day columns there is no room for the dates inside the bar (it
     printed "24 Nov \u2192 25 No" and stopped), so they sit beside it, on
     whichever side of the row has the room. */
  var when = timelineWhen(b, win);
  var noteOut = spanQ < 2 * TL_Q;

  var sm = statusMeta(b), tm = typeMeta(b);
  var row = el("div", "tl-row " + tm.cls + " " + sm.cls + (b.prospective ? " is-prospective" : ""));
  row.setAttribute("data-deal-id", b.pipedriveDealId);

  /* A stood down set is still on site: the row says so, and until when. */
  var sdLabel = standDownLabel(b), sdLines = standDownLines(b);
  if (standDownNow(b)) row.classList.add("is-stood-down");

  var head = el("div", "tl-rowhead");
  var machine = allocatedLine(b);
  var job = b.isGroup ? '<span class="tl-job tl-job-grp">' + b.memberCount + ' jobs</span>' : (b.jobNumber ? '<span class="tl-job">' + escapeHtml(b.jobNumber) + '</span>' : '');
  head.innerHTML =
    '<span class="tl-dot" title="' + escapeHtml(sm.label) + '"></span>' +
    '<span class="tl-rh-main">' +
      '<span class="tl-cust">' + escapeHtml(b.customer || "Unknown customer") + '</span>' +
      '<span class="tl-sub">' + escapeHtml(b.suburb || b.site || "Site TBC") +
        (soldSizeText(b) ? '<span class="tl-gen"> · ' + escapeHtml(soldSizeText(b)) + '</span>' : '') +
      '</span>' +
      (rowLead(b) ? '<span class="tl-unit tl-unit-multi"><span class="tl-qty">' + escapeHtml(rowLead(b)) + '</span>' +
                      (machine ? ' · ' + escapeHtml(allocatedShort(b)) : '') + '</span>'
        : (machine ? '<span class="tl-unit">' + escapeHtml(allocatedShort(b)) + '</span>' : '')) +
      (unitsBackText(win.lanes) ? '<span class="tl-unit tl-unit-back">' + escapeHtml(unitsBackText(win.lanes)) + '</span>' : '') +
      (sdLabel ? '<span class="tl-unit tl-unit-sd">' + PAUSE_SVG + escapeHtml(sdLabel) + '</span>' : '') +
    '</span>' + job;
  head.title = (b.customer || "Unknown customer") + "\n" + (b.suburb || b.site || "Site TBC") +
    (soldSizeText(b) ? " · " + soldSizeText(b) : "") + (machine ? "\n" + machine : "\nNo unit allocated yet") +
    (rowSum(b) ? "\n" + rowSum(b).text : "") +
    (sdLines.length ? "\n" + sdLines.join("\n") : "");
  head.addEventListener("click", function () {
    if (b.isGroup) { openGroupModal(b); return; }
    if (opensInCrm(b)) { window.open(dealUrl(b), "_blank", "noopener"); return; }
    openModal(b);
  });
  row.appendChild(head);

  var track = el("div", "tl-track");
  /* Only lanes that fall in the weeks on screen take a row: a unit that came
     back last week is said in the row label ("1 of 2 back"), not as an empty
     line under the bar. */
  var lanes = win.lanes.filter(function (p) {
    var ls = parseDate(p.start), le = parseDate(p.end || p.start);
    return ls && le && le.getTime() >= winStart.getTime() && ls.getTime() <= winEnd.getTime();
  });
  if (lanes.length) {
    row.classList.add("has-lanes");
    track.style.gridTemplateRows = "var(--tl-row-h) repeat(" + lanes.length + ", var(--tl-lane-h))";
  }
  for (var d = 0; d < numDays; d++) {
    var date = addDays(gridStart, d);
    var dow = date.getDay();
    var ccls = "tl-cell";
    if (dow === 0 || dow === 6) ccls += " is-weekend";
    if (d === todayCol) ccls += " is-today";
    if (dow === 1 && d !== 0) ccls += " is-weekstart";
    var cell = el("div", ccls);
    cell.style.gridColumn = (d * TL_Q + 1) + " / span " + TL_Q; // a day cell is its two halves
    if (lanes.length) cell.style.gridRow = "1 / span " + (lanes.length + 1);
    cell.setAttribute("data-date", ymdStr(date));
    track.appendChild(cell);
  }
  /* The stood down days of the bar, as shares of its width: whole days, cut
     to the half-day columns the bar itself covers (a job that goes out at
     noon starts its bar at noon). */
  var sdParts = [];
  standDownSpans(b, segStart, segEnd).forEach(function (sp) {
    var a = Math.max(q0, (startCol + sp.col) * TL_Q);
    var z = Math.min(q1, (startCol + sp.col + sp.days) * TL_Q - 1);
    if (z < a) return;
    sdParts.push({ from: (a - q0) / spanQ, span: (z - a + 1) / spanQ, cutLeft: sp.cutLeft, cutRight: sp.cutRight });
  });
  var bar = buildTimelineBar(b, sm, tm, { startCol: startCol, endCol: endCol, contLeft: contLeft, contRight: contRight, when: when, noteOut: noteOut, tight: spanQ < TL_Q, standDown: sdParts });
  bar.style.gridColumn = (q0 + 1) + " / " + (q1 + 2);
  track.appendChild(bar);
  if (noteOut && when) {
    var freeRight = totalQ - 1 - q1, freeLeft = q0;
    var onRight = freeRight >= 2.5 * TL_Q || freeRight >= freeLeft; // two and a half days of room is plenty
    var note = el("div", "tl-note" + (onRight ? "" : " is-left"));
    note.textContent = when;
    note.style.gridColumn = onRight ? (q1 + 2) + " / -1" : "1 / " + (q0 + 1);
    note.setAttribute("aria-hidden", "true"); // the bar's own label says it
    if (onRight ? freeRight > 0 : freeLeft > 0) track.appendChild(note);
  }
  lanes.forEach(function (p, i) {
    var lane = buildUnitLane(b, p, winStart, winEnd, win);
    if (!lane) return;
    lane.style.gridRow = String(i + 2);
    track.appendChild(lane);
  });
  row.appendChild(track);
  return row;
}

/* One unit's own span under its job's bar: "#602 · 60 kVA" from the day it
   goes out to the day it is due back (or came back). Colour is its state:
   blue on hire, green outline booked ahead, amber outline still to allocate,
   amber due back today, red overdue, grey tick returned. */
function buildUnitLane(b, p, winStart, winEnd, span) {
  var RS = window.NexusResourcing;
  var ls = parseDate(p.start), le = parseDate(p.end || p.start);
  if (!ls || !le) return null;
  if (le.getTime() < winStart.getTime() || ls.getTime() > winEnd.getTime()) return null;
  /* A unit that goes out on the job's start date goes out at the job's start
     time, and one due back on its end date comes back at its end time. A unit
     on its own dates, or already back, keeps whole days. */
  var bs = bStart(b), be = bEnd(b) || bs, q = span && span.q;
  var laneQ0 = (q && bs && ls.getTime() === bs.getTime()) ? q.startPart : 0;
  var laneQ1 = TL_Q - 1;
  if (q && be && le.getTime() === be.getTime() && p.state !== "returned") {
    laneQ1 = q.endPart;
    if (q.extraEndDays) le = startOfDay(addDays(le, q.extraEndDays));
  }
  var cl = ls.getTime() < winStart.getTime(), cr = le.getTime() > winEnd.getTime();
  var a = cl ? winStart : ls, z = cr ? winEnd : le;
  var c0 = Math.round((a.getTime() - winStart.getTime()) / 86400000);
  var c1 = Math.round((z.getTime() - winStart.getTime()) / 86400000);
  var lq0 = c0 * TL_Q + (cl ? 0 : laneQ0), lq1 = c1 * TL_Q + (cr ? TL_Q - 1 : laneQ1);
  if (lq1 < lq0) lq1 = lq0;
  var kva = p.kva != null ? (String(Math.round(p.kva * 10) / 10) + " kVA") : "Size TBC";
  var tag = p.fleet ? "#" + p.fleet + " \u00b7 " + kva : kva + " \u00b7 not allocated";
  var lane = el("div", "tl-lane st-" + p.state + (p.mismatch ? " is-mismatch" : "") + (cl ? " cont-left" : "") + (cr ? " cont-right" : ""));
  lane.style.gridColumn = (lq0 + 1) + " / " + (lq1 + 2);
  lane.setAttribute("role", "button");
  lane.setAttribute("tabindex", "0");
  lane.setAttribute("data-deal-id", b.pipedriveDealId);
  var state = RS.unitStateText(p);
  var why = p.mismatch && p.sold ? " \u00b7 sold for " + RS.unitRangeText({ start: p.sold.start || p.start, end: p.sold.end || p.plannedEnd, days: null }) : "";
  lane.innerHTML = '<span class="tl-lane-tag">' + escapeHtml(tag) + '</span>' +
    '<span class="tl-lane-st">' + escapeHtml(state) + '</span>' +
    (p.mismatch ? '<span class="tl-lane-flag" aria-hidden="true">!</span>' : '');
  lane.title = tag + "\n" + RS.unitRangeText(p) + "\n" + state + why;
  lane.setAttribute("aria-label", (b.customer || "") + ", " + tag + ", " + RS.unitRangeText(p) + ", " + state + why);
  var open = function () { if (opensInCrm(b)) { window.open(dealUrl(b), "_blank", "noopener"); return; } openModal(b); };
  lane.addEventListener("click", open);
  lane.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
  lane.addEventListener("mouseenter", function () { highlightDeal(b.pipedriveDealId, true); });
  lane.addEventListener("mouseleave", function () { highlightDeal(b.pipedriveDealId, false); });
  return lane;
}

function buildTimelineBar(b, sm, tm, seg) {
  var bar = el("div", "tl-bar " + tm.cls + " " + sm.cls + (b.prospective ? " is-prospective" : ""));
  if (!seg.contLeft)  bar.classList.add("bar-start");
  if (!seg.contRight) bar.classList.add("bar-end");
  if (seg.contLeft)   bar.classList.add("cont-left");
  if (seg.contRight) bar.classList.add("cont-right");
  if (seg.tight) bar.classList.add("is-tight"); // under a day wide: no room for padding
  var hasStaffConflict = STATE.staffConflicts && STATE.staffConflicts[String(b.pipedriveDealId)];
  var days = durationDays(b);

  var left = seg.contLeft ? '<span class="tl-chev" aria-hidden="true">‹</span>' : typeMark(tm);
  var miles = "";
  if (!seg.contLeft) {
    miles += milestoneDot("delivery", "Delivery to site");
    if (b.electricalConnectionRequired) miles += milestoneDot("connect", "Electrical connection");
    if (b.refuellingRequired) miles += milestoneDot("refuel", "Ongoing refuelling");
  }
  if (hasStaffConflict) miles += '<span class="tl-staff-conflict" title="Labour conflict — staff double-booked">' + STAFF_CONFLICT_SVG + '</span>';
  var right = seg.contRight ? '<span class="tl-chev" aria-hidden="true">›</span>' : milestoneDot("offhire", "Off-hire / pickup");
  var dur = fmtShort(bStart(b)) + " → " + fmtShort(bEnd(b)) + (days ? " · " + days + "d" : "");

  bar.innerHTML =
    '<span class="tl-bar-cap tl-bar-l">' + left + (miles ? '<span class="tl-bar-miles">' + miles + '</span>' : '') + '</span>' +
    (opensInCrm(b) ? '<button type="button" class="tl-bar-dismiss" title="Dismiss this pending booking — it won\u2019t return unless the deal is won" aria-label="Dismiss pending booking">\u2715</button>' : '') +
    '<span class="tl-bar-lbl">' + escapeHtml(b.customer || "") + '</span>' +
    (b.isGroup ? '<span class="tl-bar-grp">' + b.memberCount + ' jobs</span>' : '') +
    (seg.noteOut ? '' : '<span class="tl-bar-dur">' + dur + '</span>') + // a short bar says its dates beside itself
    '<span class="tl-bar-cap tl-bar-r">' + right + '</span>';

  bar.title = (b.customer || "Unknown customer") +
    ((b.suburb || b.site) ? " — " + (b.suburb || b.site) : "") +
    " · " + fmtShort(bStart(b)) + " – " + fmtShort(bEnd(b)) + " · " + sm.label +
    (hasStaffConflict ? " ⚠ Staff conflict" : "");
  bar.setAttribute("role", "button");
  bar.setAttribute("tabindex", "0");
  bar.setAttribute("data-deal-id", b.pipedriveDealId);
  bar.setAttribute("aria-label",
    (b.customer || "Unknown customer") + ", " + (b.suburb || b.site || "") + ", " +
    (seg.when ? seg.when.replace(/\s*\u2192\s*/g, " to ").replace(/\s*\u00b7\s*/g, ", ") : fmtShort(bStart(b)) + " to " + fmtShort(bEnd(b))) + ", " + tm.label + ", " + sm.label +
    (standDownLines(b).length ? ", " + standDownLines(b).join(", ") : ""));
  // The colour now means readiness, so say which readiness on hover, and when it is on.
  bar.title = (b.customer || "") + " \u00b7 " + tm.label + " \u00b7 " + sm.label + (seg.when ? "\n" + seg.when : "");
  if (standDownLines(b).length) bar.title += "\n" + standDownLines(b).join("\n");
  /* The stood down days, hatched INSIDE the bar and under its words, so the
     customer and the dates stay sharp. Decoration only: the row label, the
     hover and the screen reader text carry the words. */
  (seg.standDown || []).forEach(function (part) {
    var mark = el("span", "tl-bar-sd" + (part.cutLeft ? " cut-left" : "") + (part.cutRight ? " cut-right" : ""));
    mark.style.setProperty("--sd-from", part.from.toFixed(5));
    mark.style.setProperty("--sd-span", part.span.toFixed(5));
    mark.setAttribute("aria-hidden", "true");
    bar.appendChild(mark);
  });

  var open = function () { if (b.isGroup) { openGroupModal(b); return; } if (opensInCrm(b)) { window.open(dealUrl(b), "_blank", "noopener"); return; } openModal(b); };
  bar.addEventListener("click", function (e) {
    if (e.target && e.target.closest && e.target.closest(".tl-bar-dismiss")) { e.stopPropagation(); dismissBooking(b); return; }
    open();
  });
  var _dbtn = bar.querySelector(".tl-bar-dismiss");
  if (_dbtn) _dbtn.addEventListener("mousedown", function (e) { e.stopPropagation(); });
  bar.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
  bar.addEventListener("mouseenter", function () { highlightDeal(b.pipedriveDealId, true); });
  bar.addEventListener("mouseleave", function () { highlightDeal(b.pipedriveDealId, false); });
  makeEventDraggable(bar, b);
  return bar;
}

// ---------- MULTI-WEEK SPAN VIEW: this week + the next SPAN_WEEKS-1 ----------
function renderFortnight(root, bookings) {
  root.innerHTML = "";
  renderTimeline(root, bookings, startOfWeek(STATE.cursor), SPAN_WEEKS * 7, { view: "fortnight" });
}

function appendDowHeader(grid) {
  var dowRow = el("div", "month-row-days month-dow-row");
  ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"].forEach(function (d) { dowRow.appendChild(el("div", "month-dow", d)); });
  grid.appendChild(dowRow);
}

// Shared week-row renderer. Each week row stacks three in-flow sections:
//   1. .month-row-dates    \u2014 7-column strip of date headers (day number + ops pills)
//   2. .month-row-spanband \u2014 a full-width reserved band holding ONLY multi-day
//                            hire ribbons. No day-column dividers cross it, and
//                            it collapses to zero height on weeks without one.
//   3. .month-row-cells    \u2014 7-column day cells holding the single-day tiles.
// Multi-day hires therefore sit in their own lane BELOW the dates and ABOVE
// the day cells, instead of floating over the day columns (old .month-row-spans
// absolute overlay \u2014 removed).
function renderSpanWeeks(grid, bookings, gridStart, weeks, opts) {
  opts = opts || {};
  var maxLanes = opts.maxLanes || 3;
  for (var w = 0; w < weeks; w++) {
    var rowWrap = el("div", "month-row");
    grid.appendChild(rowWrap);
    var dateRow = el("div", "month-row-dates");
    var bandRow = el("div", "month-row-spanband");
    var cellRow = el("div", "month-row-cells");
    rowWrap.appendChild(dateRow);
    rowWrap.appendChild(bandRow);
    rowWrap.appendChild(cellRow);
    var rowDates = [];
    var bodyCells = [];
    for (var d = 0; d < 7; d++) {
      var date = addDays(gridStart, w * 7 + d);
      rowDates.push(date);
      var mods = "";
      if (opts.month != null && date.getMonth() !== opts.month) mods += " other-month";
      if (sameDay(date, new Date())) mods += " today";
      var dow = date.toLocaleDateString("en-AU", { weekday: "short" });
      var label = dow + " " + date.getDate();
      if (opts.monthInLabel && (date.getDate() === 1 || (w === 0 && d === 0))) {
        label = dow + " " + date.toLocaleDateString("en-AU", { day: "numeric", month: "short" });
      }
      var dcell = el("div", "mc-date" + mods);
      var head = el("div", "mc-head");
      head.appendChild(el("span", "mc-num", label));
      var starts = 0, ends = 0;
      bookings.forEach(function (b) {
        if (b.status === "cancelled") return;
        var s = bStart(b);
        if (!s) return;
        if (sameDay(date, s)) starts++;
        var e2 = bEnd(b) || s;
        if (sameDay(date, e2)) ends++;
      });
      if (starts || ends) {
        var ops = el("span", "mc-ops");
        if (starts) {
          var oOut = el("span", "mc-op out", "\u2197 " + starts + " out");
          oOut.title = starts + " hire" + (starts > 1 ? "s" : "") + " start" + (starts > 1 ? "" : "s") + " this day (delivery / pickup out)";
          ops.appendChild(oOut);
        }
        if (ends) {
          var oBack = el("span", "mc-op back", "\u2198 " + ends + " back");
          oBack.title = ends + " hire" + (ends > 1 ? "s" : "") + " end" + (ends > 1 ? "" : "s") + " this day (equipment due back)";
          ops.appendChild(oBack);
        }
        head.appendChild(ops);
      }
      dcell.appendChild(head);
      dateRow.appendChild(dcell);
      var cell = el("div", "month-cell" + (opts.cellCls ? " " + opts.cellCls : "") + mods);
      cell.setAttribute("data-date", ymdStr(date));   // drop target for event drag-to-reschedule

      /*
       * Click an empty part of a day to add something on that day.
       *
       * Bound on the cell, not the tiles, and guarded on e.target === cell so
       * clicking a booking still opens the booking. Without that guard every
       * mis-aimed click on a card edge would open a blank new-event form over
       * the job the user was actually reaching for.
       *
       * Not offered on the office screen: it is a wall display nobody stands at
       * with a keyboard, and a modal opened by a passing sleeve would sit there
       * all afternoon covering the board.
       */
      if (window.NexusEvents && !STATE.tv) {
        cell.classList.add("is-addable");
        cell.title = "Click to add an event on this day";
        (function (dayDate, dayCell) {
          dayCell.addEventListener("click", function (e) {
            if (e.target !== dayCell) return;
            window.NexusEvents.openEditor({
              date: dayDate.toISOString().slice(0, 10),
              onDone: loadEvents
            });
          });
        })(date, cell);
      }
      bodyCells.push(cell);
      cellRow.appendChild(cell);
    }
    var rowStart = startOfDay(addDays(gridStart, w * 7));
    var rowEnd   = startOfDay(addDays(gridStart, w * 7 + 6));
    var segments = [];
    bookings.forEach(function (b) {
      var w0 = bookingWindow(b);                   // first unit out to last unit back
      var s0 = w0.s;
      if (!s0) return;
      var bs = startOfDay(s0);
      var be = startOfDay(w0.e || s0);             // inclusive last day
      if (be.getTime() < rowStart.getTime()) return;
      if (bs.getTime() > rowEnd.getTime()) return;
      var segStart = bs.getTime() < rowStart.getTime() ? rowStart : bs;
      var segEnd   = be.getTime() > rowEnd.getTime()   ? rowEnd   : be;
      var startCol = Math.round((segStart.getTime() - rowStart.getTime()) / 86400000);
      var endCol   = Math.round((segEnd.getTime()   - rowStart.getTime()) / 86400000);
      segments.push({
        b: b, startCol: startCol, endCol: endCol,
        isTrueStart: sameDay(segStart, bs),
        isTrueEnd:   sameDay(segEnd, be),
        continuesLeft:  bs.getTime() < rowStart.getTime(),
        continuesRight: be.getTime() > rowEnd.getTime()
      });
    });
    segments.sort(function (a, z) {
      return (a.startCol - z.startCol) ||
             ((z.endCol - z.startCol) - (a.endCol - a.startCol));
    });
    /* Split the week's segments: multi-day segments (including one-day
       continuation stubs of longer hires) go to the span band; true one-day
       bookings go straight into their day cell. */
    var multiSegs = [];
    var singlesByCol = {};
    segments.forEach(function (seg) {
      if (seg.endCol > seg.startCol || seg.continuesLeft || seg.continuesRight) multiSegs.push(seg);
      else (singlesByCol[seg.startCol] = singlesByCol[seg.startCol] || []).push(seg);
    });
    var overflowByCol = {};
    /* Multi-day ribbons lane-pack among themselves inside the band. */
    var lanes = [];
    multiSegs.forEach(function (seg) {
      var lane = 0;
      while (lane < lanes.length && lanes[lane] >= seg.startCol) lane++;
      lanes[lane] = seg.endCol;
      seg.lane = lane;
    });
    multiSegs.forEach(function (seg) {
      if (seg.lane >= maxLanes) {
        for (var c = seg.startCol; c <= seg.endCol; c++) {
          overflowByCol[c] = (overflowByCol[c] || 0) + 1;
        }
        return;
      }
      var bar = bookingSpan(seg);
      bar.style.gridColumn = (seg.startCol + 1) + " / " + (seg.endCol + 2);
      bar.style.gridRow = String(seg.lane + 1);
      bandRow.appendChild(bar);
    });
    if (bandRow.childNodes.length) rowWrap.classList.add("has-band");
    /* Single-day tiles stack in flow inside their own day cell, below the band. */
    Object.keys(singlesByCol).forEach(function (col) {
      singlesByCol[col].forEach(function (seg, i) {
        if (i >= maxLanes) { overflowByCol[col] = (overflowByCol[col] || 0) + 1; return; }
        bodyCells[Number(col)].appendChild(bookingSpan(seg));
      });
    });
    Object.keys(overflowByCol).forEach(function (col) {
      var n = overflowByCol[col];
      var more = el("div", "mc-more", "+" + n + " more");
      var date = rowDates[Number(col)];
      more.addEventListener("click", function () {
        STATE.view = "day";
        STATE.cursor = date;
        document.querySelectorAll("#viewTabs .tab").forEach(function (x) {
          x.classList.toggle("active", x.getAttribute("data-view") === "day");
        });
        render();
      });
      bodyCells[Number(col)].appendChild(more);
    });
  }
}

/* Milestone icons for the multi-day hire ribbon (stroke, inherit currentColor). */
var MS_SVG = {
  delivery: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h9v9H3z"/><path d="M12 9h4l4 3v3h-8z"/><circle cx="7" cy="18" r="1.5"/><circle cx="17" cy="18" r="1.5"/></svg>',
  connect: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M13 2 4 13h6l-1 9 9-12h-6l1-8z"/></svg>',
  refuel: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20V5a2 2 0 0 1 2-2h5a2 2 0 0 1 2 2v15"/><path d="M3 20h12"/><path d="M13 9h3l2 2v6a2 2 0 0 0 4 0v-8l-3-3"/></svg>',
  offhire: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 21V4"/><path d="M5 4h12l-2 4 2 4H5"/></svg>'
};
/* JOB TYPE, as a mark rather than a colour.
   The bar's colour says whether the job is READY; type is what the icon says.
   It used to be the other way round, and a planned outage — orange, because
   --outage is orange — read as a fault on a job that was fine. */
var JT_SVG = {
  "jt-outage": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v6"/><path d="M6.3 7.3a8 8 0 1 0 11.4 0"/></svg>',
  "jt-emergency": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2 20h20L12 3z"/><path d="M12 9v5"/><path d="M12 17.5v.01"/></svg>',
  "jt-general": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="18" height="11" rx="2"/><path d="M7 7V5h10v2"/><path d="M8 12h8"/></svg>'
};
function typeMark(tm) {
  var svg = JT_SVG[tm.cls] || JT_SVG["jt-general"];
  return '<span class="tl-bar-type" title="' + tm.label + '" aria-label="' + tm.label + '">' + svg + '</span>';
}

function milestoneDot(kind, title) {
  return '<span class="bs-ms bs-ms-' + kind + '" title="' + title + '" aria-label="' + title + '">' + (MS_SVG[kind] || "") + '</span>';
}

/* Multi-day hires render as a slim "hire ribbon": an anchored identity pill
   (customer + suburb, tinted by status) then the operational milestones plotted
   along the run (delivery + connect at the start, off-hire flag at the end),
   with the duration inline. The label repeats at the start of every week the
   hire crosses, so continuation segments never read as an orphaned fragment. */
function buildHireRibbon(bar, b, seg, sm, hasStaffConflict) {
  var suburb = b.suburb || b.site || "";
  var pill = el("div", "bs-idpill");
  var inner = seg.continuesLeft
    ? '<span class="bs-chev" aria-hidden="true">‹</span>'
    : '<span class="bs-dot" aria-hidden="true"></span>';
  inner += '<span class="bs-cust">' + escapeHtml(b.customer || "Unknown customer") + '</span>';
  if (suburb) inner += '<span class="bs-idsub">· ' + escapeHtml(suburb) + '</span>';
  pill.innerHTML = inner;
  bar.appendChild(pill);

  if (seg.isTrueStart && !seg.continuesLeft) {
    var miles = el("div", "bs-miles");
    var m = milestoneDot("delivery", "Delivery to site");
    if (b.electricalConnectionRequired) m += milestoneDot("connect", "Electrical connection");
    if (b.refuellingRequired) m += milestoneDot("refuel", "Ongoing refuelling");
    if (hasStaffConflict) m += '<span class="bs-staff-conflict-ico" title="Labour conflict — staff double-booked">' + STAFF_CONFLICT_SVG + '</span>';
    miles.innerHTML = m;
    bar.appendChild(miles);

    var days = b.durationDays;
    if (!days) { var s = bStart(b), e = bEnd(b); days = (s && e) ? Math.max(1, Math.round((e - s) / 86400000) + 1) : null; }
    var dur = el("div", "bs-dur");
    dur.textContent = fmtShort(bStart(b)) + " → " + fmtShort(bEnd(b)) + (days ? " · " + days + "d" : "");
    bar.appendChild(dur);
    /* Units on their own dates: say so on the bar; the detail is on hover and
       in the 3 Week view, where each unit gets its own lane. */
    var lanesM = unitLanes(b);
    if (lanesM.length) {
      var backM = lanesM.filter(function (p) { return p.state === "returned"; }).length;
      var chip = el("span", "bs-units");
      chip.textContent = backM ? backM + "/" + lanesM.length + " back" : lanesM.length + " units";
      chip.title = unitLinesText(lanesM);
      bar.appendChild(chip);
    }
  }

  var end = el("div", "bs-end");
  if (seg.isTrueEnd && !seg.continuesRight) end.innerHTML = milestoneDot("offhire", "Off-hire / pickup");
  else if (seg.continuesRight) end.innerHTML = '<span class="bs-chev" aria-hidden="true">›</span>';
  bar.appendChild(end);
}

function bookingSpan(seg) {
  var b = seg.b;
  var sm = statusMeta(b);
  var tm = typeMeta(b);
  var bar = el("div", "booking-span " + tm.cls + " " + sm.cls + (b.prospective ? " is-prospective" : ""));
  if (seg.isTrueStart && !seg.continuesLeft)  bar.classList.add("span-start");
  if (seg.isTrueEnd   && !seg.continuesRight) bar.classList.add("span-end");
  if (seg.continuesLeft)  bar.classList.add("span-cont-left");
  if (seg.continuesRight) bar.classList.add("span-cont-right");
  if (seg.endCol > seg.startCol || seg.continuesLeft || seg.continuesRight) bar.classList.add("span-multi");
  var hasStaffConflict = STATE.staffConflicts && STATE.staffConflicts[String(b.pipedriveDealId)];
  bar.title = (b.customer || "Unknown customer") +
    ((b.suburb || b.site) ? " \u2014 " + (b.suburb || b.site) : "") +
    " \u00b7 " + fmtShort(bStart(b)) + " \u2013 " + fmtShort(bEnd(b)) + " \u00b7 " + sm.label +
    (hasStaffConflict ? " \u26a0 Staff conflict" : "");
  var lanesT = unitLanes(b);
  if (lanesT.length) bar.title += "\n" + unitLinesText(lanesT);
  bar.setAttribute("role", "button");
  bar.setAttribute("tabindex", "0");
  bar.setAttribute("data-deal-id", b.pipedriveDealId);
  bar.setAttribute("aria-label",
    (b.customer || "Unknown customer") + ", " +
    (b.suburb || b.site || "") + ", " +
    fmtShort(bStart(b)) + " to " + fmtShort(bEnd(b)) +
    (lanesT.length ? ", " + unitLinesText(lanesT).replace(/\n/g, ", ") : ""));
  var isMulti = (seg.endCol > seg.startCol) || seg.continuesLeft || seg.continuesRight;
  if (isMulti) {
    /* multi-day hire → slim milestone ribbon (label repeats each week) */
    buildHireRibbon(bar, b, seg, sm, hasStaffConflict);
  } else if (seg.isTrueStart && !seg.continuesLeft) {
    var top = el("div", "bs-top");
    top.appendChild(el("span", "bs-cust", escapeHtml(b.customer || "Unknown customer")));
    if (b.refuellingRequired || hasStaffConflict) {
      var alerts = el("div", "bs-alerts");
      if (b.refuellingRequired) {
        var fp = el("span", "bs-fuel-warn");
        fp.setAttribute("title", "Ongoing refuelling scheduled for this hire");
        fp.innerHTML = "&#9981;";
        alerts.appendChild(fp);
      }
      if (hasStaffConflict) {
        var ico = el("span", "bs-staff-conflict-ico");
        ico.setAttribute("title", "Labour conflict \u2014 staff double-booked on this job");
        ico.innerHTML = STAFF_CONFLICT_SVG;
        alerts.appendChild(ico);
      }
      top.appendChild(alerts);
    }
    bar.appendChild(top);
    /* second row: location on the left, status badge on the right */
    var meta = el("div", "bs-meta");
    meta.appendChild(el("span", "bs-site", escapeHtml(b.suburb || b.site || "")));
    meta.appendChild(el("span", "bs-status", escapeHtml(sm.label)));
    bar.appendChild(meta);
  } else {
    var contRow = el("div", "bs-cont");
    contRow.innerHTML = "‹ " + escapeHtml(b.customer || "") + " continues" +
      (hasStaffConflict ? " " + STAFF_CONFLICT_SVG : "");
    bar.appendChild(contRow);
  }
  /* refuelling: start tiles render it in the alert cluster above; multi-day
     continuation segments keep the small corner pin */
  if (b.refuellingRequired && !isMulti && !(seg.isTrueStart && !seg.continuesLeft)) {
    var fuelPin = el("div", "bs-fuel-warn");
    fuelPin.setAttribute("title", "Ongoing refuelling scheduled for this hire");
    fuelPin.innerHTML = "&#9981;"; /* ⛽ fuel pump */
    bar.appendChild(fuelPin);
  }
  var open = function () { if (opensInCrm(b)) { window.open(dealUrl(b), "_blank", "noopener"); return; } openModal(b); };
  bar.addEventListener("click", open);
  bar.addEventListener("keydown", function (e) {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); }
  });
  bar.addEventListener("mouseenter", function () { highlightDeal(b.pipedriveDealId, true); });
  bar.addEventListener("mouseleave", function () { highlightDeal(b.pipedriveDealId, false); });
  makeEventDraggable(bar, b);
  return bar;
}

function highlightDeal(dealId, on) {
  var nodes = document.querySelectorAll('[data-deal-id="' + dealId + '"]');
  nodes.forEach(function (elm) { if (elm.classList.contains("booking-span") || elm.classList.contains("tl-bar") || elm.classList.contains("tl-row")) elm.classList.toggle("span-hover", on); });
}

// ---------- 2-WEEK (FORTNIGHT) VIEW: this week + next week ----------

function renderWeek(root, bookings) {
  root.innerHTML = "";
  renderTimeline(root, bookings, startOfWeek(STATE.cursor), 7, { view: "week" });
}

function renderDay(root, bookings) {
  var day = STATE.cursor;
  var wrap = el("div", "day-wrap");
  wrap.appendChild(el("h2", "day-title", day.toLocaleDateString("en-AU", {weekday:"long", day:"numeric", month:"long", year:"numeric"})));
  var dayBookings = bookings.filter(function (b) { return spansDay(b, day); });
  if (!dayBookings.length) wrap.appendChild(el("p", "empty", "No bookings on this day."));
  dayBookings.forEach(function (b) {
    var card = bookingCard(b, false);
    var moves = unitMovesOn(b, day);
    if (moves) card.appendChild(moves);
    /* On the day being looked at, not today: a stood down set is on site and not working. */
    var sdDay = window.NexusStandDown ? window.NexusStandDown.on(b, ymdStr(day)) : null;
    if (sdDay) {
      var sdNote = el("div", "bc-stand-down");
      sdNote.innerHTML = PAUSE_SVG + escapeHtml(window.NexusStandDown.line(sdDay));
      card.appendChild(sdNote);
    }
    wrap.appendChild(card);
  });
  root.appendChild(wrap);
}

// ---------- LIST VIEW (Jemena-style table) - current & future bookings only ----------
function renderList(root, bookings) {
  var today = startOfDay(new Date());
  var upcoming = bookings.filter(function (b) {
    if (b.prospective) return false;
    var e = bEnd(b);
    if (!e) return true;
    return e.getTime() >= today.getTime();
  });

  var rows = upcoming.slice().sort(function (a, b) {
    var sa = bStart(a) || new Date(8640000000000000), sb = bStart(b) || new Date(8640000000000000);
    return sa - sb;
  });

  function dash(v) { return (v == null || v === "") ? "&mdash;" : escapeHtml(v); }

  var wrap = el("div", "list-table-wrap");

  var head = el("div", "list-head");
  head.appendChild(el("h2", "list-title", "Generator hire bookings"));
  var count = el("div", "list-count", rows.length + (rows.length === 1 ? " current/upcoming booking" : " current/upcoming bookings"));
  head.appendChild(count);
  wrap.appendChild(head);

  if (!rows.length) {
    wrap.appendChild(el("p", "empty", "No current or incoming bookings match the current filters."));
    root.appendChild(wrap);
    return;
  }

  var table = el("table", "data-table");
  var thead = el("thead");
  var htr = el("tr");
  ["Status","Customer","Job type","Site","Suburb","When","Duration","Generator","Equipment","Deal owner","Actions"]
    .forEach(function (h) { htr.appendChild(el("th", null, h)); });
  thead.appendChild(htr);
  table.appendChild(thead);

  var tbody = el("tbody");
  rows.forEach(function (b) {
    var sm = statusMeta(b), tm = typeMeta(b);
    var d = durationDays(b);
    var durTxt = d ? (d + (d === 1 ? " day" : " days")) : "TBC";
    var when = bStart(b) ? (fmtWhen(bStart(b)) + (bEnd(b) && bEnd(b).getTime() !== bStart(b).getTime() ? " &ndash; " + fmtWhen(bEnd(b)) : "")) : "TBC";
    var sdTxt = standDownLabel(b);
    var tr = el("tr", "data-row");
    tr.setAttribute("data-id", b.id);
    tr.innerHTML =
      '<td><span class="pill ' + sm.cls + '">' + sm.label + '</span>' +
        (sdTxt ? '<span class="list-sd" title="' + escapeHtml(standDownLines(b).join("\n")) + '">' + PAUSE_SVG + escapeHtml(sdTxt) + '</span>' : '') + '</td>' +
      '<td class="cell-strong">' + escapeHtml(b.customer || "Unknown customer") + '</td>' +
      '<td><span class="chip ' + tm.cls + '">' + tm.label + '</span></td>' +
      '<td>' + dash(b.site) + '</td>' +
      '<td>' + dash(b.suburb) + '</td>' +
      '<td class="cell-nowrap">' + when + '</td>' +
      '<td>' + durTxt + '</td>' +
      '<td>' + escapeHtml(soldSizeText(b) || "TBC") + '</td>' +
      '<td>' + dash(b.equipmentId) + '</td>' +
      '<td>' + escapeHtml(b.dealOwner || "Unassigned") + '</td>' +
      '<td class="cell-actions"><a class="row-link" target="_blank" rel="noopener" href="' + dealUrl(b) + '" data-stop="1">Nexy CRM</a></td>';
    tr.addEventListener("click", function (e) {
      if (e.target.getAttribute("data-stop")) return;
      openModal(b);
    });
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);
  wrap.appendChild(table);
  root.appendChild(wrap);
}

function renderMissing(root, bookings) {
  var flagged = bookings.filter(function (b) {
    return !b.prospective && (["needs-duration","needs-equipment","needs-review"].indexOf(b.status) !== -1 || !bStart(b));
  });
  var wrap = el("div", "list-wrap");
  wrap.appendChild(el("h2", "day-title", "Jobs needing attention"));
  wrap.appendChild(el("p", "subtle", "Won hire deals from Nexy that are missing duration, equipment or critical detail."));
  if (!flagged.length) wrap.appendChild(el("p", "empty", "Nothing flagged - all bookings have the detail needed."));
  flagged.forEach(function (b) {
    var card = bookingCard(b, false);
    var reasons = [];
    if (!bStart(b)) reasons.push("missing start date");
    if (!b.durationDays && b.status === "needs-duration") reasons.push("duration needs confirmation");
    if (!b.equipmentId && !allocatedLine(b)) reasons.push("equipment not allocated");
    if (reasons.length) card.appendChild(el("div", "bc-flag", "&#9888; " + reasons.join(", ")));
    wrap.appendChild(card);
  });
  root.appendChild(wrap);
}

/* The status figures, refreshed in place. */
function syncFillStatusRows(table) {
  if (!table) return;
  var live = STATE.live;
  var rows = [
    ["Mode", live ? "Live (Nexy CRM feed connected)" : (CONFIG.apiBase ? "Sample data (live feed empty/unavailable)" : "Sample data mode")],
    ["API base", CONFIG.apiBase || "(not configured)"],
    ["Source of truth", "Won deals in the Nexy CRM hire pipeline (read-only)"],
    ["Total bookings loaded", String(STATE.bookings.length)],
    ["Last refreshed", STATE.lastUpdated ? STATE.lastUpdated.toLocaleString("en-AU") : "--"],
    ["Auto-refresh", "Every " + Math.round(REFRESH_MS / 1000) + "s (board re-polls the Nexy feed on its own)"]
  ];
  table.innerHTML = "";
  rows.forEach(function (r) {
    var tr = el("tr");
    tr.appendChild(el("td", "sk", r[0]));
    tr.appendChild(el("td", "sv", r[1]));
    table.appendChild(tr);
  });
}

/* Sync is the one view made of forms rather than data.

   render() empties the board and rebuilds it, and the board re-polls itself
   every 60 seconds for the office screen. On every other view that is exactly
   right. Here it threw away the migration output before anybody could read it
   - and, worse, wiped a token or a name half-typed into a field, mid-keystroke,
   for no reason the person could see. Which is the likeliest reason the name
   field kept ending up empty.

   So: build it once, and afterwards let the auto-refresh update only the
   figures. A person typing into this view is never interrupted by it. */
function renderSync(root) {
  var existing = document.getElementById("syncPanel");
  if (existing && existing.parentNode === root) { syncFillStatusRows(document.getElementById("syncStatusTable")); return; }

  var wrap = el("div", "list-wrap sync-wrap");
  wrap.id = "syncPanel";
  wrap.appendChild(el("h2", "day-title", "Nexy sync status"));

  /* Fleet admin token (this device) — enables job-sheet writes (allocations, notes) */
  var tokenCard = el("div", "sync-token-card");
  tokenCard.style.cssText = "margin:0 0 18px;padding:14px 16px;border:1px solid rgba(120,120,120,0.3);border-radius:10px;";
  tokenCard.appendChild(el("h3", null, "Fleet admin token (this device)"));
  tokenCard.appendChild(el("p", "subtle", "Required to save job-sheet changes (staff/inspector allocation and notes) from this device/browser. Paste the token (kept in the Hub admin) and click Save."));
  var tkRow = el("div");
  tkRow.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px;";
  var tkInput = el("input");
  tkInput.type = "password";
  tkInput.placeholder = "Paste the fleet admin token";
  tkInput.autocomplete = "off";
  try { tkInput.value = jsStaffToken(); } catch (e) { tkInput.value = ""; }
  tkInput.style.cssText = "flex:1;min-width:240px;padding:8px 10px;border:1px solid rgba(120,120,120,0.4);border-radius:8px;font:inherit;";
  var tkShow = el("button", null, "Show"); tkShow.type = "button";
  tkShow.style.cssText = "padding:8px 12px;border:1px solid rgba(120,120,120,0.4);border-radius:8px;background:transparent;font:inherit;cursor:pointer;";
  var tkSave = el("button", "btn-primary", "Save"); tkSave.type = "button";
  var tkStatus = el("span", "subtle");
  function tkSetStatus() {
    var has = false; try { has = !!jsStaffToken(); } catch (e) {}
    tkStatus.textContent = has ? "\u2713 Token set \u2014 saving enabled on this device" : "No token \u2014 saving is disabled until you set one";
    tkStatus.style.marginTop = "8px";
    tkStatus.style.display = "block";
  }
  tkSetStatus();
  tkShow.addEventListener("click", function () {
    tkInput.type = tkInput.type === "password" ? "text" : "password";
    tkShow.textContent = tkInput.type === "password" ? "Show" : "Hide";
  });
  tkSave.addEventListener("click", function () {
    try { localStorage.setItem("nexusFleetAdminToken", tkInput.value.trim()); } catch (e) {}
    tkSetStatus();
    tkSave.textContent = "Saved"; setTimeout(function () { tkSave.textContent = "Save"; }, 1500);
  });
  tkRow.appendChild(tkInput); tkRow.appendChild(tkShow); tkRow.appendChild(tkSave);
  tokenCard.appendChild(tkRow);
  tokenCard.appendChild(tkStatus);
  wrap.appendChild(tokenCard);

  /* Who this device records as. One place to say it, instead of retyping a
     name into every dialog and leaving most rows anonymous. */
  var whoCard = el("div", "sync-token-card");
  whoCard.style.cssText = "margin:0 0 18px;padding:14px 16px;border:1px solid rgba(120,120,120,0.3);border-radius:10px;";
  whoCard.appendChild(el("h3", null, "Your name (this device)"));
  whoCard.appendChild(el("p", "subtle", "Recorded against what you do here \u2014 engine hours, fuel, and any dispatch warning you accept. Accepting a warning will ask for this if it is not set."));
  var whRow = el("div");
  whRow.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px;";
  var whInput = el("input");
  whInput.type = "text";
  whInput.placeholder = "e.g. Justin Mace";
  whInput.autocomplete = "name";
  whInput.value = jsWho();
  whInput.style.cssText = "flex:1;min-width:240px;padding:8px 10px;border:1px solid rgba(120,120,120,0.4);border-radius:8px;font:inherit;";
  var whSave = el("button", "btn-primary", "Save"); whSave.type = "button";
  var whStatus = el("span", "subtle");
  function whSetStatus() {
    var n = jsWho();
    whStatus.textContent = n ? ("\u2713 Recording as " + n) : "Not set \u2014 anything you record here will be anonymous";
    whStatus.style.marginTop = "8px";
    whStatus.style.display = "block";
  }
  whSetStatus();
  whSave.addEventListener("click", function () {
    jsSetWho(whInput.value);
    whInput.value = jsWho();
    whSetStatus();
    whSave.textContent = "Saved"; setTimeout(function () { whSave.textContent = "Save"; }, 1500);
  });
  whRow.appendChild(whInput); whRow.appendChild(whSave);
  whoCard.appendChild(whRow);
  whoCard.appendChild(whStatus);
  wrap.appendChild(whoCard);

  /* Database migrations.

     Nothing runs these on deploy. They were applied by hand with a connection
     string pasted from Neon, which is how 006 shipped and sat unapplied until
     every write to the board failed. This runs them through the app's own
     runtime connection, so no connection string has to leave Vercel and nobody
     has to handle it. Every statement is idempotent; pressing it twice is
     nothing. */
  var migCard = el("div", "sync-token-card");
  migCard.style.cssText = "margin:0 0 18px;padding:14px 16px;border:1px solid rgba(120,120,120,0.3);border-radius:10px;";
  migCard.appendChild(el("h3", null, "Database migrations"));
  migCard.appendChild(el("p", "subtle", "Applies any schema changes shipped with the board. Safe to run more than once \u2014 every statement is written to be repeatable. Needs the admin token above."));
  var migBtn = el("button", "btn-primary", "Run migrations"); migBtn.type = "button";
  var migOut = el("pre", "subtle");
  migOut.style.cssText = "margin-top:10px;white-space:pre-wrap;word-break:break-word;font-size:12px;";
  migBtn.addEventListener("click", function () {
    if (!groupsAuthHeaders()["x-fleet-admin-token"]) { migOut.textContent = "Set the fleet admin token above first."; return; }
    migBtn.disabled = true; migBtn.textContent = "Running\u2026"; migOut.textContent = "";
    fetch(groupsApiBase() + "/migrate", { method: "POST", headers: groupsAuthHeaders() })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        migBtn.disabled = false; migBtn.textContent = "Run migrations";
        if (!d.ok) { migOut.textContent = "Failed" + (d.migration ? " in " + d.migration : "") + (d.failedAtStep ? " at step " + d.failedAtStep : "") + ":\n" + (d.error || "unknown"); return; }
        migOut.textContent = (d.ran || []).map(function (m) {
          return "\u2713 " + m.migration + " \u2014 " + m.statements + " statements" +
                 (m.verified ? "\n   " + JSON.stringify(m.verified) : "");
        }).join("\n");
      })
      .catch(function (e) { migBtn.disabled = false; migBtn.textContent = "Run migrations"; migOut.textContent = e.message; });
  });
  migCard.appendChild(migBtn);
  migCard.appendChild(migOut);
  wrap.appendChild(migCard);

  /* Fleet duplicates.

     Three leftover asset rows: "#1201" and "#2002" from an older import, and a
     retired FG Wilson "2002" from the June legacy load. Not a live sync bug —
     lib/fleet-sync.js already strips a leading "#" when it keys on fleetNumber,
     which is why it never created a second 1201; the ugly value just stayed.

     Here rather than in a script for the same reason migrations are: the admin
     token is a Vercel secret nobody can read, and the board already holds one.
     The endpoint refuses to touch anything with allocations, engine hours or
     service records, and re-checks at write time — the foreign keys do not
     protect it (allocations.asset_id is ON DELETE SET NULL, so a delete would
     silently orphan a booking rather than fail). */
  var fleetDupCard = el("div", "sync-token-card");
  fleetDupCard.style.cssText = "margin:0 0 18px;padding:14px 16px;border:1px solid rgba(120,120,120,0.3);border-radius:10px;";
  fleetDupCard.appendChild(el("h3", null, "Fleet duplicates"));
  fleetDupCard.appendChild(el("p", "subtle", "Clears the leftover <strong>#1201</strong>, <strong>#2002</strong> and retired <strong>2002</strong> rows. #1201 is renamed, not deleted \u2014 it carries a live allocation. Check first; nothing is written until you apply. Needs the admin token above."));

  var fdRetired = el("label", "subtle");
  fdRetired.style.cssText = "display:flex;align-items:center;gap:8px;margin:10px 0;cursor:pointer;";
  var fdRetiredBox = document.createElement("input");
  fdRetiredBox.type = "checkbox";
  fdRetired.appendChild(fdRetiredBox);
  fdRetired.appendChild(document.createTextNode("Also remove the retired FG Wilson 2002"));
  fleetDupCard.appendChild(fdRetired);

  var fdRow = el("div", null);
  fdRow.style.cssText = "display:flex;flex-wrap:wrap;gap:8px;";
  var fdCheck = el("button", "btn-primary", "Check"); fdCheck.type = "button";
  var fdApply = el("button", "btn-secondary", "Apply"); fdApply.type = "button";
  fdApply.disabled = true;
  fdRow.appendChild(fdCheck); fdRow.appendChild(fdApply);
  fleetDupCard.appendChild(fdRow);

  var fdOut = el("pre", "subtle");
  fdOut.style.cssText = "margin-top:10px;white-space:pre-wrap;word-break:break-word;font-size:12px;";
  fleetDupCard.appendChild(fdOut);

  /* Apply is only ever enabled by a Check that came back clean, and any change
     to the options turns it off again, so nobody can apply a plan they have
     not seen. */
  function fdLock() { fdApply.disabled = true; }
  fdRetiredBox.addEventListener("change", fdLock);

  function fdRun(apply) {
    if (!groupsAuthHeaders()["x-fleet-admin-token"]) { fdOut.textContent = "Set the fleet admin token above first."; return; }
    var q = "?" + (apply ? "apply=1&" : "") + "dropRetired=" + (fdRetiredBox.checked ? "1" : "0");
    var btn = apply ? fdApply : fdCheck;
    var label = btn.textContent;
    fdCheck.disabled = true; fdApply.disabled = true;
    btn.textContent = apply ? "Applying\u2026" : "Checking\u2026";
    fdOut.textContent = "";
    fetch(groupsApiBase() + "/fleet-cleanup" + q, { method: "POST", headers: groupsAuthHeaders() })
      .then(function (r) { return r.json().then(function (d) { return { status: r.status, body: d }; }); })
      .then(function (res) {
        var d = res.body || {};
        fdCheck.disabled = false; btn.textContent = label;
        if (!d.ok) {
          // A 409 is the plan refusing itself, which is a result, not a crash.
          fdOut.textContent = (d.error || ("HTTP " + res.status)) +
            (d.plan && d.plan.length ? "\n\n" + d.plan.join("\n") : "");
          return;
        }
        var lines = (d.plan || []).slice();
        if (!lines.length) lines = ["Nothing to do \u2014 no duplicate rows found."];
        if (d.dryRun) {
          var actionable = (d.steps || []).filter(function (x) { return x.act === "rename" || x.act === "delete"; });
          fdApply.disabled = actionable.length === 0;
          fdOut.textContent = lines.join("\n") + "\n\n" +
            (actionable.length ? "Nothing written. Press Apply to make these " + actionable.length + " change(s)."
                               : "Nothing written, and nothing to write.");
        } else {
          fdApply.disabled = true;
          fdOut.textContent = (d.applied || []).map(function (a) {
            return "\u2713 " + a.act + " " + a.fleet + (a.why ? " \u2014 " + a.why : "");
          }).join("\n") || "Nothing needed changing.";
        }
      })
      .catch(function (e) {
        fdCheck.disabled = false; btn.textContent = label;
        fdOut.textContent = "Could not reach the board: " + e.message;
      });
  }

  fdCheck.addEventListener("click", function () { fdRun(false); });
  fdApply.addEventListener("click", function () { fdRun(true); });
  wrap.appendChild(fleetDupCard);
  var table = el("table", "sync-table");
  table.id = "syncStatusTable";
  wrap.appendChild(table);
  syncFillStatusRows(table);
  if (CONFIG.apiBase) {
    wrap.appendChild(el("p", "subtle", "A deal marked won in Nexy appears here on the next refresh, within about a minute once the server cache (\u224860s) clears. Hit \u201CRefresh now\u201D to pull the latest immediately."));
  }
  root.appendChild(wrap);
}

function renderConflicts(conflicts) {
  var banner = document.getElementById("conflictBanner");
  if (!conflicts.length) { banner.hidden = true; banner.innerHTML = ""; return; }
  banner.hidden = false;
  var unique = {};
  conflicts.forEach(function (c) { unique[c.resource] = (unique[c.resource]||0)+1; });
  var parts = Object.keys(unique).map(function (k) { return k; });
  banner.innerHTML = "&#9888; Fleet conflict: " + parts.join(", ") + " appears double-booked on overlapping dates. Check allocation.";
}

// ---------- modal ----------
/*
 * A board event opens its own editor; a CRM booking opens the job sheet.
 *
 * The job sheet is built entirely around a deal - allocations, engine hours,
 * the deep link back to Nexy - and an ad-hoc refuel has none of that. Sending
 * one through it produced a sheet of empty rows and a dead "Open Nexy deal"
 * link, which reads like the board has lost the job rather than like the job
 * was never a deal.
 */
function openModal(b) {
  if (b && b.kind === "event" && window.NexusEvents) {
    window.NexusEvents.openEditor({ event: b, onDone: loadEvents });
    return;
  }
  renderJobSheet(b);
  return;
}
function openModal_legacy(b) {
  var sm = statusMeta(b), tm = typeMeta(b);
  var m = document.getElementById("bookingModal");
  m.innerHTML =
    '<button class="modal-close" id="modalClose">&times;</button>' +
    '<h2>' + escapeHtml(b.customer || "Unknown customer") + '</h2>' +
    '<div class="modal-badges"><span class="badge ' + tm.cls + '">' + tm.label + '</span>' +
    '<span class="badge ' + sm.cls + '">' + sm.label + '</span></div>' +
    detailRow("Contact", b.contact) +
    detailRow("Site", b.site) +
    detailRow("Suburb", b.suburb) +
    detailRow("Generator size", soldSizeText(b) || "Not allocated") +
    detailRow("Equipment ID", b.equipmentId || "Not allocated") +
    detailRow("Hire start", fmt(bStart(b))) +
    detailRow("Hire end", fmt(bEnd(b))) +
    detailRow("Duration", b.durationDays ? b.durationDays + " day(s)" : "Needs confirmation") +
    detailRow("Deal owner", b.dealOwner) +
    detailRow("Delivery required", b.deliveryRequired ? "Yes" : "No") +
    detailRow("Electrical connection", b.electricalConnectionRequired ? "Yes" : "No") +
    detailRow("Notes", b.notes) +
    '<a class="btn pipedrive-link" target="_blank" rel="noopener" href="' + dealUrl(b) + '">Open Nexy deal &rarr;</a>';
  document.getElementById("modalBackdrop").hidden = false;
  document.getElementById("modalClose").addEventListener("click", closeModal);
}
function detailRow(k, v) { return '<div class="detail-row"><span class="dk">' + k + '</span><span class="dv">' + (v == null || v === "" ? "&mdash;" : escapeHtml(v)) + '</span></div>'; }
var APP_TITLE = "Nexus Hire Operations";
function closeModal() {
  document.getElementById("modalBackdrop").hidden = true;
  document.title = APP_TITLE; /* restore after a jobsheet set a job-specific title */
}

/* Clean job reference, mirroring the CRM quote ref (NEX-XXXXXX) but with a
   JOB- prefix: the last 6 chars of the deal id, upper-cased. Turns the raw
   cuid (e.g. cmr4jnd9500038mrb2elus20m) into a readable "JOB-LUS20M". */
function jobRef(b) {
  // The real job number (NEX-1449) is the one people use everywhere; prefer it.
  // Fall back to a deal-id stub only for a booking that has no job number yet.
  if (b && b.jobNumber) return String(b.jobNumber);
  var id = String((b && (b.pipedriveDealId || b.crmDealId)) || "").replace(/[^A-Za-z0-9]/g, "");
  var short = id.slice(-6).toUpperCase();
  return "JOB-" + (short || "NEW");
}

/* Resolve a raw deal id to its clean job ref (the real NEX-#### from the loaded
   booking, else a JOB-XXXXXX stub). Exposed so other panels (off-hire) that only
   hold a deal id never show the raw cuid. */
window.NexusJobRef = function (dealId) {
  if (!dealId) return "";
  var list = (typeof STATE !== "undefined" && STATE && STATE.bookings) || [];
  for (var i = 0; i < list.length; i++) {
    if (String(list[i].pipedriveDealId) === String(dealId)) return jobRef(list[i]);
  }
  return jobRef({ pipedriveDealId: dealId });
};

/* Job-specific document title so a printed/saved PDF gets a meaningful
   filename, e.g. "JOB-LUS20M - ACE Contractors - 15 Jun 2026 - Nexus Jobsheet". */
function jsDocumentTitle(b) {
  var parts = [jobRef(b), b.customer || "Unknown customer"];
  if (bStart(b)) parts.push(fmtShort(bStart(b)) + " " + bStart(b).getFullYear());
  parts.push("Nexus Jobsheet");
  return parts.join(" - ").replace(/[\/\\:*?"<>|]/g, "");
}

// ---------- filter options ----------
function populateFilterOptions() {
  var sizes = {}, owners = {};
  STATE.bookings.forEach(function (b) {
    if (b.generatorSize) sizes[b.generatorSize] = true;
    if (b.dealOwner) owners[b.dealOwner] = true;
  });
  fillSelect("filterSize", Object.keys(sizes).sort(), STATE.filters.size);
  fillSelect("filterOwner", Object.keys(owners).sort(), STATE.filters.owner);
}
function fillSelect(id, values, current) {
  var sel = document.getElementById(id);
  var first = sel.querySelector("option");
  sel.innerHTML = "";
  sel.appendChild(first);
  values.forEach(function (v) {
    var o = document.createElement("option");
    o.value = v; o.textContent = v;
    if (v === current) o.selected = true;
    sel.appendChild(o);
  });
}

// ---------- period label ----------
function updatePeriodLabel() {
  var lbl = document.getElementById("periodLabel");
  if (STATE.view === "month") lbl.textContent = STATE.cursor.toLocaleDateString("en-AU", {month:"long", year:"numeric"});
  else if (STATE.view === "fortnight") {
    var fs = startOfWeek(STATE.cursor);
    var fe = addDays(fs, SPAN_WEEKS * 7 - 1);
    lbl.textContent = fmt(fs, {day:"numeric", month:"short"}) + " \u2013 " + fmt(fe, {day:"numeric", month:"short", year:"numeric"});
  }
  else if (STATE.view === "week") {
    var wk = startOfWeek(STATE.cursor);
    lbl.textContent = "Week of " + fmt(wk);
  } else if (STATE.view === "day") lbl.textContent = fmt(STATE.cursor, {weekday:"long", day:"numeric", month:"long"});
  else lbl.textContent = "";
}

// ---------- navigation ----------
function nav(dir) {
  if (STATE.view === "month") STATE.cursor = new Date(STATE.cursor.getFullYear(), STATE.cursor.getMonth() + dir, 1);
  else if (STATE.view === "fortnight") STATE.cursor = addDays(STATE.cursor, SPAN_WEEKS * 7 * dir);
  else if (STATE.view === "week") STATE.cursor = addDays(STATE.cursor, 7 * dir);
  else if (STATE.view === "day") STATE.cursor = addDays(STATE.cursor, dir);
  render();
}

function escapeHtml(s) {
  if (s == null) return "";
  return String(s).replace(/[&<>"']/g, function (c) {
    return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];
  });
}

// ---------- wire up ----------
function init() {
  document.getElementById("viewTabs").addEventListener("click", function (e) {
    var t = e.target.closest(".tab"); if (!t) return;
    if (!t.getAttribute("data-view")) return; /* external rail links (e.g. Survey) navigate natively */
    STATE.view = t.getAttribute("data-view");
    document.querySelectorAll(".tab").forEach(function (x) { x.classList.remove("active"); });
    t.classList.add("active");
    render();
  });
  document.getElementById("prevBtn").addEventListener("click", function () { nav(-1); });
  document.getElementById("nextBtn").addEventListener("click", function () { nav(1); });
  document.getElementById("todayBtn").addEventListener("click", function () { STATE.cursor = startOfDay(new Date()); render(); });
  document.getElementById("refreshBtn").addEventListener("click", function () { refresh(); });
  document.getElementById("searchInput").addEventListener("input", function (e) { STATE.filters.search = e.target.value; render(); });
  document.getElementById("filterType").addEventListener("change", function (e) { STATE.filters.type = e.target.value; render(); });
  document.getElementById("filterStatus").addEventListener("change", function (e) { STATE.filters.status = e.target.value; render(); });
  document.getElementById("filterSize").addEventListener("change", function (e) { STATE.filters.size = e.target.value; render(); });
  document.getElementById("filterOwner").addEventListener("change", function (e) { STATE.filters.owner = e.target.value; render(); });
  var _tp = document.getElementById("toggleProspective");
  if (_tp) _tp.addEventListener("change", function (e) { STATE.showProspective = e.target.checked; render(); });
  document.getElementById("modalBackdrop").addEventListener("click", function (e) { if (e.target.id === "modalBackdrop") closeModal(); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeModal(); });

  setupEventDrag();   // drag typed events between days (delegated, survives re-renders)
  /* The board has started: the watchdog in index.html stands down, and a
     reload it may have counted is forgotten. Set before the first read, which
     is allowed to be slow; what it guards against is never getting this far. */
  window.__hireBooted = true;
  try { sessionStorage.removeItem("nexusHireBootRetries"); } catch (e) {}
  refresh();
  Promise.all([loadGroups(), loadDismissals(), loadAcknowledgements()]).then(function () { if ((STATE.bookings || []).length) render(); });
  setInterval(refresh, REFRESH_MS); // auto-refresh for the office screen
  // Fetch the PDF library once the board is up, so Download PDF is instant.
  setTimeout(function () { loadHtml2pdf().catch(function () {}); }, 5000);
}

/*
 * html2pdf, fetched without holding the page up.
 *
 * It used to be a script tag in index.html, in front of this file. A script
 * tag stops the page until its file arrives, and this one comes from a CDN:
 * when that was slow, nothing after it ran, so the board never started and
 * people were left looking at the bare page. It is only needed for the
 * jobsheet's Download PDF, so it is loaded here, in the background, and
 * waited for only by the button that needs it.
 */
var HTML2PDF_URL = "https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js";
var _html2pdfLoading = null;
function loadHtml2pdf() {
  if (window.html2pdf) return Promise.resolve();
  if (_html2pdfLoading) return _html2pdfLoading;
  _html2pdfLoading = new Promise(function (resolve, reject) {
    var s = document.createElement("script");
    var done = false;
    function fail(msg) {
      if (done) return;
      done = true;
      _html2pdfLoading = null; // the next click tries again
      if (s.parentNode) s.parentNode.removeChild(s);
      reject(new Error(msg));
    }
    var timer = setTimeout(function () { fail("The PDF library took too long to load."); }, 15000);
    s.src = HTML2PDF_URL;
    s.async = true;
    s.onload = function () {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (window.html2pdf) resolve(); else { _html2pdfLoading = null; reject(new Error("The PDF library did not load.")); }
    };
    s.onerror = function () { clearTimeout(timer); fail("The PDF library could not be loaded."); };
    document.head.appendChild(s);
  });
  return _html2pdfLoading;
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();
/* ============================================================
   DISPATCH JOBSHEET (feature/dispatch-jobsheet)
   Upgrades the booking popup into a generator-hire dispatch jobsheet.
   Works as: on-screen modal, responsive field sheet, and A4 print.
   IMPORTANT: this app reads the Nexy CRM feed READ-ONLY and has no write backend,
   so pick/dispatch checkboxes are saved LOCALLY in this browser only
   (localStorage). They are NOT written back to the CRM. See README /
   "Persisting dispatch state" for the backend required to make this real.
   ============================================================ */

var JS_LOCAL_KEY = "nexusJobSheetLocal";

function jsLoadLocal(dealId) {
  try {
    var all = JSON.parse(localStorage.getItem(JS_LOCAL_KEY) || "{}");
    return all["d" + dealId] || {};
  } catch (e) { return {}; }
}
function jsSaveLocalField(dealId, key, value) {
  try {
    var all = JSON.parse(localStorage.getItem(JS_LOCAL_KEY) || "{}");
    var rec = all["d" + dealId] || {};
    rec[key] = value;
    rec._updatedAt = new Date().toISOString();
    all["d" + dealId] = rec;
    localStorage.setItem(JS_LOCAL_KEY, JSON.stringify(all));
  } catch (e) { /* storage unavailable: stays session-only in the DOM */ }
}

/* ---------- computed resourcing status (shared with calendar) ---------- */
/* Active operational alerts shown as pills on the jobsheet status line. */
/* Compact "Site warnings" callout for safety-critical site conditions from the survey. */
function jsSiteWarnings(b) {
  var items = [];
  if (b.solarPresent) items.push("Solar on site");
  if (b.medicalEquipment && b.medicalEquipment.length) items.push("Medical equipment: " + b.medicalEquipment.join(", "));
  else if (b.medicalFacility) items.push("Medical facility");
  if (b.standbyGenerator) items.push("Standby generator on site");
  if (!items.length) return "";
  return '<div class="js-sitewarn"><span class="js-sitewarn-title">Site warnings</span>' +
    items.map(function (x) { return '<span class="js-sitewarn-item">&#9888; ' + escapeHtml(x) + '</span>'; }).join("") +
    '</div>';
}
function jsActiveAlerts(b) {
  var out = [];
  /* First: whoever opens the sheet of a stood down job must not go and collect it. */
  if (standDownLabel(b)) {
    out.push({ cls: "al-standdown", icon: PAUSE_SVG, text: standDownLabel(b),
               title: standDownLines(b).join("; ") });
  }
  if (b.refuellingRequired) {
    out.push({ cls: "al-fuel", icon: "&#9981;", text: "Refuelling required",
               title: "Ongoing refuelling scheduled for this hire" });
  }
  if (b.electricalConnectionRequired) {
    out.push({ cls: "al-elec", icon: "&#9889;", text: "Electrical connection required",
               title: "Electrician booking and isolation plan required before dispatch" });
  }
  if (b.deliveryRequired) {
    out.push({ cls: "al-deliver", icon: "&#128666;", text: "Delivery required",
               title: "Delivery / transport required for this hire" });
  }
  if (STATE.staffConflicts && STATE.staffConflicts[String(b.pipedriveDealId)]) {
    var partners = (STATE.staffConflictPartners || {})[String(b.pipedriveDealId)] || [];
    var ctext = partners.length ? "Labour conflict with Job #" + partners.join(", #") : "Labour conflict";
    out.push({ cls: "al-conflict", icon: "&#9888;", text: ctext,
               title: "Staff double-booked over this hire period" });
  }
  if (b.solarPresent) {
    out.push({ cls: "js-chip-solar", icon: "&#9728;", text: "Solar on site",
               title: "Live solar generation present \u2014 isolate/verify before connection." });
  }
  if (b.medicalEquipment && b.medicalEquipment.length) {
    out.push({ cls: "js-chip-medical", icon: "&#9877;", text: "Medical equipment: " + b.medicalEquipment.join(", "),
               title: "Sensitive medical equipment on site \u2014 coordinate the outage carefully." });
  } else if (b.medicalFacility) {
    out.push({ cls: "js-chip-medical", icon: "&#9877;", text: "Medical facility",
               title: "Medical facility \u2014 confirm any sensitive equipment before the outage." });
  }
  if (b.standbyGenerator) {
    out.push({ cls: "js-chip-standby", icon: "&#128268;", text: "Standby generator on site",
               title: "Existing standby generator installed \u2014 confirm interface/isolation." });
  }
  return out;
}

function jsComputeStatus(b) {
  var allocs = (STATE.allocationsByDeal || {})[String(b.pipedriveDealId)] || [];
  var hours = (STATE.hoursByDeal || {})[String(b.pipedriveDealId)] || [];
  if (window.NexusResourcing) return window.NexusResourcing.computeJobStatus(b, allocs, hours, acksFor(b));
  var sm = statusMeta(b);
  return { key: b.status, label: sm.label, missing: [], requirements: [], allOk: false, genAlloc: null };
}

var JS_STATUS_CLS = {
  "needs-equipment": "st-equipment", "part-allocated": "st-duration",
  "cross-hire": "st-equipment", "conflict": "st-review",
  // on-hire was missing, so the one state the yard most needs to read at a
  // glance - the machine is live on site - rendered as an unstyled grey chip
  // while the calendar tile for the same job was blue.
  "on-hire": "st-onhire",
  "allocated": "st-confirmed", "ready": "st-confirmed", "completed": "st-completed",
  "cancelled": "st-cancelled", "prospective": "st-prospective"
};

function jsWarningInner(st) {
  return '<strong>Missing before dispatch:</strong><ul>' +
    st.missing.map(function (m) { return "<li>" + escapeHtml(m) + "</li>"; }).join("") + "</ul>";
}

/* Refresh everything status-driven inside an open jobsheet after the
   allocation state changes (called via NexusJobsheetSync).

   The hero is in this list because it used to be missing from it. It carries
   the "N items to sort" badge, the five tiles and the red Before dispatch
   chips, and it was built once when the modal opened and never touched again.
   So you ticked all three Picked boxes, saved hours and fuel, watched the
   table below redraw with your ticks in it - and the five warnings sat there
   accusing you of not having done the thing you had just done. A warning that
   cannot clear itself is one everybody learns to scroll past. */
function jsUpdateStatusUI(b) {
  var st = jsComputeStatus(b);
  var hero = document.getElementById("jsHeroHolder");
  if (hero) hero.innerHTML = jsHero(b, st);
  var pill = document.getElementById("jsStatusPill");
  if (pill) {
    pill.textContent = st.label;
    pill.className = "js-tag js-status-pill " + (JS_STATUS_CLS[st.key] || "");
  }
  var warn = document.getElementById("jsWarning");
  if (warn) {
    if (st.missing.length) { warn.hidden = false; warn.innerHTML = jsWarningInner(st); }
    else { warn.hidden = true; warn.innerHTML = ""; }
  }
  /* The allocated-size field is not part of the hero, and the hero was the
     only thing being repainted, so this line kept the size it was born with.
     See jsGenAllocField. */
  var genField = document.getElementById("jsGenAllocField");
  if (genField) genField.outerHTML = jsGenAllocField(st);
  /* Each unit's dates move with its allocation (a Change into the 35 slot
     takes the 35's dates), so the list is repainted with everything else. */
  var unitsField = document.getElementById("jsUnitsField");
  var unitsHtml = jsUnitsField(b, st);
  if (unitsField) unitsField.outerHTML = unitsHtml || '<div id="jsUnitsField" hidden></div>';
  var ready = document.getElementById("jsReadyBtn");
  if (ready) jsSetReadyState(ready, st);
  return st;
}

function jsSetReadyState(btn, st) {
  var dbMode = !!(STATE.allocationsByDeal && window.NexusFleet && CONFIG.apiBase);
  btn.setAttribute("data-mode", dbMode ? "db" : "local");
  btn.classList.remove("on", "blocked");
  if (st.key === "ready") {
    btn.disabled = false;
    btn.textContent = "✓ Ready for dispatch";
    btn.classList.add("on");
    btn.title = "Click to take this job out of ready state";
  } else if (st.dispatchReady && st.key !== "conflict") {
    btn.disabled = false;
    btn.textContent = "Mark ready for dispatch";
    btn.classList.remove("on");
    btn.title = "Equipment allocated + picked, hours and fuel recorded — mark ready";
  } else {
    /* Amber, not barred. It says what is still open and marks the job ready
       anyway if that is what the person wants. */
    btn.disabled = false;
    btn.textContent = "Mark ready for dispatch";
    btn.classList.remove("on");
    btn.classList.add("blocked");
    btn.title = (st.missing.join("; ") || "equipment requirements incomplete") + " \u2014 you can still mark it ready";
  }
  if (st.key === "conflict") btn.title = "The allocated generator clashes with another booking \u2014 change the fleet # or cross-hire; you can still mark it ready";
}

function jsYesNo(v) { return v ? "Yes" : "No"; }
function jsVal(v) { return (v == null || v === "") ? null : v; }

/* A compact field row. Empty optional values are NOT rendered at all
   (no blank printable lines); required-but-missing shows MISSING. */
function jsField(label, value, opts) {
  opts = opts || {};
  var has = jsVal(value) != null;
  if (!has && !opts.required) return "";
  var cls = "js-field" + (opts.full ? " full" : "");
  /* opts.id: a field repainted after the sheet is built needs a handle to be
     repainted by. opts.vcls: the value carries its own state, so the size
     going out reads amber when it is not the size that was sold. */
  var vcls = "v" + (opts.vcls ? " " + opts.vcls : "");
  var v = has ? '<span class="' + vcls + '">' + escapeHtml(String(value)) + "</span>"
              : '<span class="v missing">MISSING</span>';
  return '<div class="' + cls + '"' + (opts.id ? ' id="' + escapeHtml(opts.id) + '"' : "") +
    '><span class="k">' + escapeHtml(label) + "</span>" + v + "</div>";
}

/* Units on their own dates, in the Hire period card: one line per unit,
     "#602 · 60 kVA     Tue 10 Nov -> Sun 16 Nov · 7 days · On hire"
   Only when the units do not all share the job's dates (or some are back);
   otherwise Hire start / Hire end above already say it. */
function jsUnitsField(b, st) {
  var RS = window.NexusResourcing;
  if (!RS || !st || !st.staggered || !(st.units || []).length) return '<div id="jsUnitsField" hidden></div>';
  var items = st.units.map(function (p) {
    var kva = p.kva != null ? (String(Math.round(p.kva * 10) / 10) + " kVA") : "Size TBC";
    var tag = p.fleet ? "#" + p.fleet + " \u00b7 " + kva : kva + " (not allocated)";
    return '<li><span class="ul-tag">' + escapeHtml(tag) + '</span><span class="ul-range">' +
      escapeHtml(RS.unitRangeText(p) + " \u00b7 " + RS.unitStateText(p)) + '</span></li>';
  }).join("");
  var back = st.unitsBack ? " \u00b7 " + st.unitsBack + " of " + st.units.length + " back" : "";
  return '<div class="js-field full" id="jsUnitsField"><span class="k">Units on their own dates' + escapeHtml(back) + '</span>' +
    '<ul class="js-units-list">' + items + '</ul></div>';
}

/* The same unit dates, for the printed / offline picking list. */
function jsUnitStaticLine(p) {
  var RS = window.NexusResourcing;
  if (!p || !p.start || !RS || !RS.unitRangeText) return "";
  return '<div class="js-unit-dates st-' + escapeHtml(p.state) + '"><span class="ud-range">' + escapeHtml(RS.unitRangeText(p)) +
    '</span><span class="ud-state">' + escapeHtml(RS.unitStateText(p)) + '</span></div>';
}

/* The size actually going on the truck, as a field.

   Built in two places on purpose: once when the sheet is drawn, and again by
   jsUpdateStatusUI every time the allocation changes. Allocating #602 against
   a 100 kVA sale repainted the hero, the chips and the picking list and left
   this field reading the size SOLD, so the sheet showed "Generator size
   allocated 100 kVA" one line above a blocker reading "Allocated #602 60 kVA
   is smaller than the 100 kVA sold", and the printed copy carried the wrong
   one of the two. */
function jsGenAllocField(st) {
  var sub = ((st && (st.substitutions || st.undersize)) || []).length > 0;
  return jsField("Generator size allocated", (st && st.generatorSize) ? st.generatorSize : "\u2014",
    { id: "jsGenAllocField", vcls: sub ? "sub" : "" });
}

/* ---------- electrical-install helpers ---------- */
function jsParseTimeMins(s) {
  if (!s) return null;
  s = String(s).trim();
  var m = s.match(/(\d{1,2}):(\d{2})\s*(am|pm)?/i);
  if (m) { var h = parseInt(m[1], 10), mm = parseInt(m[2], 10); if (m[3]) { h = h % 12; if (/pm/i.test(m[3])) h += 12; } return h * 60 + mm; }
  var m2 = s.match(/(\d{1,2})\s*(am|pm)/i);
  if (m2) { var h2 = parseInt(m2[1], 10) % 12; if (/pm/i.test(m2[2])) h2 += 12; return h2 * 60; }
  return null;
}
function jsMinsToHHMM(mins) {
  if (mins == null) return "";
  mins = ((mins % 1440) + 1440) % 1440;
  var h = Math.floor(mins / 60), m = mins % 60;
  return (h < 10 ? "0" : "") + h + ":" + (m < 10 ? "0" : "") + m;
}
function jsFmtTime(s) {
  if (s == null || s === "") return s;
  var mins = jsParseTimeMins(s);
  return mins == null ? String(s) : jsMinsToHHMM(mins);
}
function jsDefaultInspectorTime(b) {
  var openMin = jsParseTimeMins(b.tradingHoursOpen);
  if (openMin == null) openMin = 7 * 60;
  return jsMinsToHHMM(openMin - 60);
}
function jsInspectorTimeField(dealId, b) {
  var local = jsLoadLocal(dealId);
  var def = jsDefaultInspectorTime(b);
  var val = (local.elec_inspector_time != null && local.elec_inspector_time !== "") ? local.elec_inspector_time : def;
  var hint = b.tradingHoursOpen ? ("1 hr before open (" + escapeHtml(jsFmtTime(b.tradingHoursOpen)) + "), editable") : "1 hr before store open, editable";
  return '<div class="js-field"><span class="k">Electrical inspector booking time</span>' +
    '<span class="v"><input type="time" class="js-install-input js-time" data-deal="' + dealId + '" data-key="elec_inspector_time" value="' + escapeHtml(val) + '" />' +
    ' <small class="js-hint">' + hint + '</small></span></div>';
}
/* Customer trading hours.

   These used to be two dashes. The CRM rarely has them, and the person who
   finds them out is whoever rings the site the day before - who then had
   nowhere to put the answer, so it went on a sticky note and the next person
   rang the site again. Editable now, like the inspector time beside it.

   A typed time overrides whatever the CRM sent; clearing the box hands it
   back to the CRM value. Held per browser, same as the rest of this section. */
function jsTradingHoursField(dealId, b) {
  var local = jsLoadLocal(dealId);
  var openVal = (local.trading_open != null && local.trading_open !== "") ? local.trading_open : (jsVal(b.tradingHoursOpen) ? jsFmtTime(String(b.tradingHoursOpen)) : "");
  var closeVal = (local.trading_close != null && local.trading_close !== "") ? local.trading_close : (jsVal(b.tradingHoursClose) ? jsFmtTime(String(b.tradingHoursClose)) : "");
  var is24 = (local.open_24h != null) ? !!local.open_24h : !!b.open24h;
  function timeBox(key, val, label) {
    return '<input type="time" class="js-install-input js-time js-trading-time" data-deal="' + dealId + '" data-key="' + key + '"' +
      ' value="' + escapeHtml(val || "") + '" aria-label="' + escapeHtml(label) + '" />';
  }
  return '<div class="js-field full js-trading"><span class="k">Customer trading hours</span>' +
    '<span class="v">' +
      '<span class="js-trading-normal"' + (is24 ? ' hidden' : '') + '>Open ' + timeBox("trading_open", openVal, "Store opening time") + ' / Close ' + timeBox("trading_close", closeVal, "Store closing time") + '</span>' +
      '<span class="js-trading-24"' + (is24 ? '' : ' hidden') + ' style="font-weight:700">Open 24 hours</span>' +
      ' <label class="js-24-label"><input type="checkbox" class="js-install-input js-24-toggle" data-deal="' + dealId + '" data-key="open_24h"' + (is24 ? ' checked' : '') + ' /> 24 hr</label>' +
    '</span></div>';
}

/* ---------- jobsheet formatting + component helpers ---------- */
function jsFmtDateAU(d) {
  var dt = (d instanceof Date) ? d : (d ? new Date(d) : null);
  if (!dt || isNaN(dt.getTime())) return "";
  return dt.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
}
function jsFmt12(mins) {
  if (mins == null) return "";
  mins = ((mins % 1440) + 1440) % 1440;
  var h = Math.floor(mins / 60), m = mins % 60, ap = h < 12 ? "am" : "pm";
  var h12 = h % 12; if (h12 === 0) h12 = 12;
  return h12 + ":" + (m < 10 ? "0" : "") + m + " " + ap;
}
function jsFmtTime12(s) { var mins = jsParseTimeMins(s); return mins == null ? (s || "") : jsFmt12(mins); }
function jsFmtTimeRange(s) {
  if (!s) return "";
  var parts = String(s).split(/\s*(?:-|–|—|to)\s*/i);
  if (parts.length === 2) {
    var a = jsFmtTime12(parts[0]), b2 = jsFmtTime12(parts[1]);
    return (a && b2) ? (a + " to " + b2) : String(s);
  }
  return jsFmtTime12(s) || String(s);
}
function jsFmtDuration(days) {
  if (days == null || days === "") return "";
  var n = parseInt(days, 10);
  return isNaN(n) ? String(days) : (n + " day" + (n === 1 ? "" : "s"));
}
/* ---------- PDF export: colours html2canvas can actually read ----------

   html2pdf 0.10.1 bundles a html2canvas that predates color-mix(). The board
   uses color-mix() in 45 places; Chrome computes those to color(srgb r g b/a),
   and html2canvas throws

       Attempting to parse an unsupported color function "color"

   on the first one it meets. That killed the export at the canvas step, inside
   a .catch that only removed a loading class - so Download PDF did nothing,
   said nothing, and looked like a dead button. 31 elements in the jobsheet
   container carried one.

   Two things had to be right, and both were learnt the hard way against the
   live page:

   - Kebab-case, through getPropertyValue/setProperty. The camelCase DOM
     aliases silently do nothing for several of these.
   - !important. The rules that produce these colours are themselves
     !important, so a plain inline style loses to them and the computed value
     never changes - which looks exactly like the fix not working.

   Applied to html2pdf's own container, which is a clone it renders from, so
   nothing on screen is touched. */
var JS_PDF_COLOUR_PROPS = ["color", "background-color", "border-top-color", "border-right-color",
  "border-bottom-color", "border-left-color", "outline-color", "text-decoration-color",
  "column-rule-color", "fill", "stroke", "box-shadow", "background-image"];

function jsSrgbToRgba(v) {
  return String(v).replace(/color\(srgb\s+([\d.eE+-]+)\s+([\d.eE+-]+)\s+([\d.eE+-]+)(?:\s*\/\s*([\d.eE+-]+%?))?\s*\)/gi,
    function (_m, r, g, b, a) {
      function ch(x) { var n = Math.round(parseFloat(x) * 255); return Math.max(0, Math.min(255, isFinite(n) ? n : 0)); }
      var alpha = 1;
      if (a != null) alpha = /%$/.test(a) ? parseFloat(a) / 100 : parseFloat(a);
      if (!isFinite(alpha)) alpha = 1;
      return "rgba(" + ch(r) + ", " + ch(g) + ", " + ch(b) + ", " + alpha + ")";
    });
}

/* Rewrite every colour html2canvas cannot read, in place, on the tree it is
   about to render. Returns how many it fixed, so a caller can tell the
   difference between "nothing to do" and "did not run". */
function jsPdfSanitiseColours(root) {
  if (!root) return 0;
  var els = [root].concat([].slice.call(root.querySelectorAll("*")));
  var fixed = 0;
  for (var i = 0; i < els.length; i++) {
    var cs = window.getComputedStyle(els[i]);
    for (var j = 0; j < JS_PDF_COLOUR_PROPS.length; j++) {
      var prop = JS_PDF_COLOUR_PROPS[j];
      var val = cs.getPropertyValue(prop);
      if (!val || val.indexOf("color(") === -1) continue;
      try { els[i].style.setProperty(prop, jsSrgbToRgba(val), "important"); fixed++; } catch (e) {}
    }
  }
  return fixed;
}

function jsFmtAckDate(v) {
  var d = new Date(v);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-AU", { day: "numeric", month: "short" });
}
/* When a confirmation was given, to the minute: "7 Oct, 12:54 pm". In
   Melbourne time whatever clock the device is on. It is a record of when the
   business did something, not of where somebody happened to be reading it. */
function jsFmtAckWhen(v) {
  var d = new Date(v);
  if (isNaN(d.getTime())) return "";
  function fmt(zone) {
    var day = { day: "numeric", month: "short" }, time = { hour: "numeric", minute: "2-digit" };
    if (zone) { day.timeZone = zone; time.timeZone = zone; }
    return d.toLocaleDateString("en-AU", day) + ", " + d.toLocaleTimeString("en-AU", time);
  }
  /* A browser with no time zone data throws on a named zone, and this runs
     while the sheet is being built: a throw here is a jobsheet that will not
     open. The device's own clock is better than that. */
  try { return fmt("Australia/Melbourne"); } catch (e) { return fmt(null); }
}
function jsFmtKva(s) { return s ? String(s).replace(/(\d)\s*kva/ig, "$1 kVA") : s; }
function jsFmtCable(s) {
  if (!s) return s;
  return String(s).replace(/(\d)\s*mm/ig, "$1 mm").replace(/(\d)\s*mt\b/ig, "$1 m").replace(/\s*[xX]\s*/g, " x ");
}
function jsFmtPhone(s) {
  if (!s) return s;
  var d = String(s).replace(/\D/g, "");
  if (d.length === 10 && d.charAt(0) === "0") return d.slice(0,4) + " " + d.slice(4,7) + " " + d.slice(7);
  if (d.length === 8) return d.slice(0,4) + " " + d.slice(4);
  return String(s);
}
function jsInspectorVal(b) {
  var local = jsLoadLocal(b.pipedriveDealId);
  if (local.elec_inspector_time != null && local.elec_inspector_time !== "") return local.elec_inspector_time;
  var open = jsParseTimeMins(b.tradingHoursOpen);
  return jsMinsToHHMM((open == null ? 7 * 60 : open) - 60);
}
function jsInspectorSentence(b) {
  var open = jsParseTimeMins(b.tradingHoursOpen);
  var insMin = jsParseTimeMins(jsInspectorVal(b));
  var ins12 = insMin != null ? jsFmt12(insMin) : "";
  if (open == null || insMin == null) return "Inspector booked for " + ins12 + " (1 hour before store opening).";
  var diff = open - insMin;
  if (diff === 60) return "Inspector booked for " + ins12 + ", 1 hour before store opening at " + jsFmt12(open) + ".";
  if (diff > 0) {
    var hrs = Math.round((diff / 60) * 10) / 10;
    return "Inspector booked for " + ins12 + ", " + hrs + (hrs === 1 ? " hour" : " hours") + " before store opening at " + jsFmt12(open) + ".";
  }
  return "Inspector booked for " + ins12 + ". Store opens at " + jsFmt12(open) + ".";
}
function jsFmtDTAU(iso) {
  if (!iso) return "To be set";
  var d = new Date(iso);
  if (isNaN(d.getTime())) return "To be set";
  return d.toLocaleDateString("en-AU", { day: "numeric", month: "short" }) + ", " + jsFmt12(d.getHours() * 60 + d.getMinutes());
}
function jsYesLabel(v) { return v == null ? null : (v ? "Yes" : "No"); }
function jsReqLabel(v) { return v == null ? null : (v ? "Required" : "Not required"); }
function jsDeliveryShort(b) {
  if (jsVal(b.deliveryFreight)) return b.deliveryFreight;
  return b.deliveryRequired == null ? null : (b.deliveryRequired ? "Required" : "Not required");
}
function jsRefuelShort(b) {
  if (jsVal(b.refuellingDetail)) return b.refuellingDetail;
  return b.refuellingRequired == null ? null : (b.refuellingRequired ? "Required" : "Not required");
}
function jsMapsUrl(b) {
  if (jsVal(b.mapLink)) return b.mapLink;
  var addr = b.site || [b.suburb, b.state].filter(Boolean).join(" ");
  if (!addr) return "";
  return "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(addr);
}
function jsSiteAddressField(b, opts) {
  opts = opts || {};
  var cls = "js-field" + (opts.full ? " full" : "");
  var label = opts.label || "Site address";
  if (!jsVal(b.site)) {
    return '<div class="' + cls + '"><span class="k">' + escapeHtml(label) + '</span><span class="v missing">MISSING</span></div>';
  }
  var url = jsMapsUrl(b);
  var pin = '<svg class="js-maps-ico" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path><circle cx="12" cy="10" r="3"></circle></svg>';
  var inner = url
    ? '<a class="js-maps-link" href="' + escapeHtml(url) + '" target="_blank" rel="noopener">' + escapeHtml(b.site) + pin + '</a>'
    : escapeHtml(b.site);
  return '<div class="' + cls + '"><span class="k">' + escapeHtml(label) + '</span><span class="v">' + inner + '</span></div>';
}
function jsCard(title, cls, bodyHtml) {
  return '<section class="js-card ' + (cls || "") + '"><h3 class="js-card-head">' + escapeHtml(title) + '</h3>' +
         '<div class="js-card-body">' + bodyHtml + '</div></section>';
}
/* What was confirmed, not merely which job. A deal that later gains an
   inspection requirement is a different thing to have checked, so the old
   confirmation does not carry over to it. */
function elecKey(b) {
  return "elec:" + (b.electricalConnectionRequired ? 1 : 0) + ":" + (b.electricalInspectionRequired ? 1 : 0);
}

/* The notice at the top of the electrical card: required, confirmed, or the
   plain "not required" line.

   It used to be a notice nothing could ever clear. It rendered the same the
   day the sparky was booked as the day the deal was won, so the only way to
   work with it was to stop reading it, which is the worst thing a safety
   notice can teach. It was then made confirmable, through the same
   server-side acknowledgements the size warnings use, so it holds across
   devices with a name and a time against it. The key carries what was
   confirmed (see elecKey), so adding an inspection requirement to the deal
   brings the notice back rather than inheriting a tick given for a simpler job.

   And then it still never cleared: see ackRowFor for why the card could not
   read what it had saved. It is its own function now so it can also be
   repainted in place. Built once inside renderJobSheet, even a confirmation
   the card could read would not have shown until the sheet was closed and
   opened again. */
function jsElecNotice(b) {
  if (b.electricalConnectionRequired) {
    var key = elecKey(b);
    var ack = ackRowFor(b, key);
    if (ack) {
      var by = ack.acknowledged_by ? " by " + ack.acknowledged_by : "";
      var when = ack.acknowledged_at ? jsFmtAckWhen(ack.acknowledged_at) : "";
      return jsAlertBox("ok", '<div class="js-elec-row"><div class="js-elec-msg">' +
        '<strong>Electrical connection confirmed.</strong> Electrician booking, isolation plan and inspection requirements checked' +
        escapeHtml(by + (when ? (by ? ", " : " ") + when : "")) + '.' +
        (ack.note ? '<span class="js-elec-note">' + escapeHtml(ack.note) + '</span>' : '') + '</div>' +
        '<button type="button" class="js-elec-unack" data-unack-key="' + escapeHtml(key) + '" title="Put this notice back">\u21ba Undo</button></div>');
    }
    return jsAlertBox("warn", '<div class="js-elec-row"><div class="js-elec-msg">' +
      '<strong>Electrical connection required.</strong> Confirm electrician booking, isolation plan and inspection requirements before dispatch.</div>' +
      '<button type="button" class="js-elec-ack" data-ack-key="' + escapeHtml(key) + '">Confirm</button></div>');
  }
  if (b.electricalConnectionRequired === false) return '<p class="js-elec-none">Electrical connection not required.</p>';
  return "";
}

/* Repaint that notice in an open jobsheet from what is saved now.

   Only into a sheet still showing THIS job: a save that lands after somebody
   has moved on to the next job must not paint its answer onto that one. And
   not while a save is on its way: a read landing in that moment would put
   "Confirm" back under the thumb that had just pressed it, and the save
   repaints when it is done anyway. */
function jsPaintElecNotice(b) {
  var holder = document.getElementById("jsElecHolder");
  if (!holder || holder.getAttribute("data-deal") !== String(b.pipedriveDealId)) return;
  if (holder.getAttribute("data-saving")) return;
  holder.innerHTML = jsElecNotice(b);
}

function jsAlertBox(kind, inner) { return '<div class="js-alertbox js-alertbox-' + kind + '">' + inner + '</div>'; }
function jsChecklist(dealId, items) {
  var local = jsLoadLocal(dealId);
  return '<div class="js-checklist">' + items.map(function (it) {
    var on = local[it.key] ? " checked" : "";
    return '<label class="js-check-item"><input type="checkbox" class="js-install-input" data-deal="' + dealId +
           '" data-key="' + escapeHtml(it.key) + '"' + on + '><span>' + escapeHtml(it.label) + '</span></label>';
  }).join("") + '</div>';
}
function jsSignBlock(b) {
  var fields = [ {lbl:"Dispatch checked by"}, {lbl:"Date / time"}, {lbl:"Site contact name"}, {lbl:"Site contact signature"} ];
  if (b.electricalConnectionRequired) { fields.push({lbl:"Electrician name"}, {lbl:"Electrician signature"}); }
  return '<div class="js-signgrid">' + fields.map(function (f) {
    return '<div class="js-sign"><div class="rule"></div><span class="lbl">' + escapeHtml(f.lbl) + '</span></div>';
  }).join("") + '</div>';
}

/* ---------- dispatch intelligence: hire lifecycle ---------- */
/* Where this hire sits in its life today: counting down to delivery, live on
   hire (which day of how many), or already back. Drives the hero's timing strip
   so the yard reads urgency at a glance instead of doing date arithmetic. */
function jsLifecycle(b) {
  var s = bStart(b);
  if (!s) return { label: "No hire dates set", sub: "Add a start date in the CRM", tone: "warn", ico: "clock" };
  var e = bEnd(b) || s;
  var today = startOfDay(new Date());
  var s0 = startOfDay(s), e0 = startOfDay(e);
  var total = b.durationDays || (Math.round((e0 - s0) / 86400000) + 1);
  var toStart = Math.round((s0 - today) / 86400000);
  var toEnd = Math.round((e0 - today) / 86400000);
  if (toStart > 0) return {
    label: toStart === 1 ? "Starts tomorrow" : "Starts in " + toStart + " days",
    sub: jsFmtDateAU(s), tone: toStart <= 2 ? "soon" : "future", ico: "truck"
  };
  if (toEnd < 0) return {
    label: (-toEnd === 1) ? "Returned yesterday" : "Returned " + (-toEnd) + " days ago",
    sub: jsFmtDateAU(e), tone: "done", ico: "check"
  };
  var dayNum = Math.round((today - s0) / 86400000) + 1;
  var offSub = toEnd === 0 ? "Off-hire today" : (toEnd === 1 ? "Off-hire tomorrow" : "Off-hire in " + toEnd + " days");
  /* Still on hire while stood down, and still on site: say both, so nobody reads "on hire" as "running". */
  return { label: (standDownNow(b) ? "On hire, stood down" : "On hire") + " · day " + dayNum + " of " + total, sub: offSub, tone: toEnd <= 2 ? "soon" : "active", ico: "power" };
}

var JS_HERO_SVG = {
  power: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.8 0"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  truck: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h11v9H3z"/><path d="M14 9h4l3 3v3h-7z"/><circle cx="7" cy="18" r="1.6"/><circle cx="17.5" cy="18" r="1.6"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
  gen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="18" height="12" rx="2"/><path d="M7 7V5h10v2"/><path d="M11 11l-2 3h4l-2 3"/></svg>',
  bolt: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M13 2 4 13h6l-1 9 9-12h-6l1-8z"/></svg>',
  fuel: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20V5a2 2 0 0 1 2-2h5a2 2 0 0 1 2 2v15"/><path d="M3 20h12"/><path d="M13 9h3l2 2v6a2 2 0 0 0 4 0V9l-3-3"/></svg>',
  phone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2 4.2 2 2 0 0 1 4 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.6a16 16 0 0 0 6 6l1.1-1.1a2 2 0 0 1 2.1-.5c.9.3 1.8.6 2.7.7A2 2 0 0 1 22 16.9z"/></svg>',
  pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>'
};

/* ---------- the dispatch hero (screen only; sits above the printable sheet) --- */
/* Job Control's reading of the job (job-brain.js), from the same status the
   rest of the sheet uses. Staff counts are null until the staff list has
   loaded, so "No staff allocated" is never said on a guess. */
function jsBrain(b, st) {
  if (!window.NexusJobBrain) return null;
  var id = String(b.pipedriveDealId);
  var sc = (STATE.staffCountByDeal || {})[id] || null;
  try {
    return window.NexusJobBrain.analyse(b, (STATE.allocationsByDeal || {})[id] || [], (STATE.hoursByDeal || {})[id] || [],
      { status: st, staffCount: sc ? sc.labour : null, inspectorCount: sc ? sc.inspector : null });
  } catch (e) {
    console.warn("[job control] " + ((e && e.message) || e));
    return null;
  }
}
/* The one list of what is outstanding, worst first, each with the button that
   deals with it. Items the status engine raised keep the jh-missing-i class
   the browser tests read. */
function jcChecksHtml(jb) {
  if (!jb) return "";
  /* The first item is already the Next card above; saying it twice makes the
     list look longer than the job is. */
  var rest = jb.checks.filter(function (c) { return !(jb.next && jb.next.checkId === c.id); });
  if (!rest.length) return "";
  return '<ul class="jc-checks" aria-label="Also outstanding on this job">' + rest.map(function (c) {
    var fromStatus = c.id.indexOf("missing:") === 0;
    return '<li class="jc-check is-' + c.level + '">' +
      '<span class="jc-check-dot" aria-hidden="true"></span>' +
      '<span class="jc-check-tx"><span class="jc-check-t' + (fromStatus ? ' jh-missing-i' : '') + '">' + escapeHtml(c.title) + '</span>' +
        (c.detail ? '<span class="jc-check-d">' + escapeHtml(c.detail) + '</span>' : '') + '</span>' +
      (c.fix ? '<button type="button" class="jc-fix" data-jc-fix="' + escapeHtml(c.fix.type) + '">' + escapeHtml(c.fix.label) + '</button>' : '') +
    '</li>';
  }).join("") + '</ul>';
}
function jcNextHtml(jb) {
  if (!jb || !jb.next) return "";
  var n = jb.next;
  return '<div class="jc-next is-' + jb.tone + '">' +
    '<span class="jc-next-k">Next</span>' +
    '<span class="jc-next-tx"><span class="jc-next-t' + (String(n.checkId || "").indexOf("missing:") === 0 ? ' jh-missing-i' : '') + '">' + escapeHtml(n.title) + '</span>' +
      (n.detail ? '<span class="jc-next-d">' + escapeHtml(n.detail) + '</span>' : '') + '</span>' +
    (n.fix ? '<button type="button" class="jc-fix jc-fix-main" data-jc-fix="' + escapeHtml(n.fix.type) + '">' + escapeHtml(n.fix.label) + '</button>' : '') +
  '</div>';
}

function jsHero(b, st) {
  var tm = typeMeta(b);
  var lc = jsLifecycle(b);
  var jb = jsBrain(b, st);

  /* "Ready" is somebody asserting they have done the checks. It is not a
     reason to stop showing what is still outstanding: a job can be marked
     ready and then have its generator swapped for a smaller one, and the
     screen used to go on saying CLEARED TO GO over the top of it. Say both. */
  var readyTone, readyLabel, readySub;
  var nOut = st.missing.length;
  if (st.key === "ready" && !nOut) { readyTone = "ready"; readyLabel = "Ready for dispatch"; readySub = "Cleared to go"; }
  else if (st.key === "ready") { readyTone = "warn"; readyLabel = "Marked ready — " + nOut + (nOut === 1 ? " item outstanding" : " items outstanding"); readySub = "Check before it leaves"; }
  /* dispatchReady is about the equipment: allocated, picked, hours, fuel. The
     site contact phone is outstanding without touching it, and this line read
     "Nothing outstanding" with that chip sitting underneath it. Count what is
     on the sheet, not what the flag is about. */
  else if (st.dispatchReady) {
    readyTone = nOut ? "warn" : "ok";
    readyLabel = "Cleared — mark ready";
    readySub = nOut ? (nOut + (nOut === 1 ? " item outstanding" : " items outstanding")) : "Nothing outstanding";
  }
  else { readyTone = "warn"; readyLabel = (nOut || "Checks") + (nOut ? (nOut === 1 ? " item to sort" : " items to sort") : " pending"); readySub = "Before dispatch"; }
  /* Job Control has the last word. The badge used to count only what the
     dispatch gate counts, so NEX-1622 read "Cleared, nothing outstanding"
     with no staff on it, a 45 kVA in a 60 slot and hours that could not be
     right. It now reads the same list the checks below are drawn from. */
  if (jb) {
    readyLabel = jb.status;
    readyTone = jb.tone === "block" ? "block" : jb.tone === "warn" ? "warn" : (st.key === "ready" || st.key === "on-hire") ? "ready" : "ok";
    readySub = jb.tone === "block" ? "Fix before dispatch" : jb.tone === "warn" ? (st.key === "ready" ? "Marked ready" : "Check before it leaves")
      : jb.counts.slots > 1 ? jb.counts.slots + " generators" : "Job control";
  }

  function tile(ico, k, v, tone) {
    return '<div class="jh-stat' + (tone ? " is-" + tone : "") + '"><span class="jh-stat-ic">' + (JS_HERO_SVG[ico] || "") + '</span>' +
      '<span class="jh-stat-tx"><span class="jh-stat-k">' + escapeHtml(k) + '</span>' +
      '<span class="jh-stat-v">' + escapeHtml(v) + '</span></span></div>';
  }
  var need = function (v) { return v === true ? "Required" : (v === false ? "Not needed" : "—"); };
  /* The size on the truck, not the size on the field that nobody filled in.
     st.generatorSize resolves the allocated unit first (see resourcing-status
     .js) so an allocated #602 stops reading "Size TBC" in red. Amber when the
     unit going is not the size sold, and amber when nothing anywhere knows
     the size. */
  var genSize = st.generatorSize || jsFmtKva(b.generatorSize) || "";
  /* More than one generator: the tile counts them ("8 x 60 kVA"). */
  if (jb && jb.counts.slots > 1) genSize = jb.headline;
  var genTone = genSize ? ((st.substitutions || st.undersize || []).length ? "warn" : "") : "warn";
  var tiles =
    tile("gen", "Generator", genSize || "Size TBC", genTone) +
    tile("clock", "Duration", jsFmtDuration(b.durationDays) || "TBC") +
    tile("truck", "Delivery", need(b.deliveryRequired), b.deliveryRequired ? "hot" : "") +
    tile("bolt", "Electrical", need(b.electricalConnectionRequired), b.electricalConnectionRequired ? "hot" : "") +
    tile("fuel", "Refuel", need(b.refuellingRequired), b.refuellingRequired ? "hot" : "");

  var alerts = jsActiveAlerts(b).map(function (al) {
    return '<span class="jh-alert ' + al.cls + '">' + al.icon + " " + escapeHtml(al.text) + "</span>";
  }).join("");

  /* Chips. These are the things still outstanding on the job. None of them
     stops anybody marking it ready: the button asks, it does not refuse. An
     item only carries an X if the status says it is a judgement call, and
     since a size difference stopped being one, nothing does. */
  var ackable = {};
  (st.acknowledgeable || []).forEach(function (w) { ackable[w.text] = w.key; });
  var missing = st.missing.length
    ? '<div class="jh-missing"><span class="jh-missing-k">Before dispatch</span>' +
      st.missing.map(function (mm) {
        var k = ackable[mm];
        return '<span class="jh-missing-i' + (k ? ' is-ackable' : '') + '">' + escapeHtml(mm) +
          (k ? '<button type="button" class="jh-ack" data-ack-key="' + escapeHtml(k) + '" title="Accept this warning \u2014 it returns if the unit or the sold size changes" aria-label="Accept this warning">\u2715</button>' : '') +
          '</span>';
      }).join("") + '</div>'
    : "";
  /* Job Control draws these in its own list (jcChecksHtml), every one of them,
     ready or not. The chip row stays as the fallback if job-brain.js did not
     load, so an outstanding item can never go unshown. */
  if (jb) missing = "";

  /* Accepted ones are not deleted. They sit quietly with a name against them,
     and one click puts them back. A warning somebody waved away without trace
     is how the next person repeats the mistake. */
  /* A substitution, either way. Stated plainly, never as a fault: sending a
     different size is what the yard does when the exact unit is out, or when
     the job needs less than the deal line says. The sheet says which unit is
     going; it does not argue about it. */
  var subs = (st.substitutions || st.oversize || []);
  var oversizeRow = subs.length
    ? '<div class="jh-accepted jh-note"><span class="jh-accepted-k">Substitution</span>' +
      subs.map(function (w) { return '<span class="jh-accepted-i">' + escapeHtml(w.text) + '</span>'; }).join("") +
      /* Still a fact, not a fault. Claude can look for the size sold if
         somebody wants it; nothing asks them to. */
      (jb && (st.undersize || []).length ? '<button type="button" class="jc-fix jc-fix-quiet" data-jc-fix="propose">Find a swap</button>' : '') + '</div>'
    : "";

  var acceptedRow = (st.accepted || []).length
    ? '<div class="jh-accepted"><span class="jh-accepted-k">Accepted</span>' +
      st.accepted.map(function (w) {
        var whoWhen = [w.by || null, w.at ? jsFmtAckDate(w.at) : null].filter(Boolean).join(", ");
        return '<span class="jh-accepted-i" title="' + escapeHtml(w.note || "No reason recorded") + '">' +
          escapeHtml(w.text) + (whoWhen ? ' <span class="jh-accepted-by">\u2014 ' + escapeHtml(whoWhen) + '</span>' : '') +
          '<button type="button" class="jh-unack" data-unack-key="' + escapeHtml(w.key) + '" title="Put this warning back" aria-label="Put this warning back">\u21ba</button>' +
          '</span>';
      }).join("") + '</div>'
    : "";

  // quick contact actions
  var phone = jsFmtPhone(b.contactPhone || b.sitePhone);
  var mapU = jsMapsUrl(b);
  var contact = '<div class="jh-contact">' +
    (b.contact ? '<span class="jh-contact-name">' + escapeHtml(b.contact) + '</span>' : '') +
    (phone ? '<a class="jh-act" href="tel:' + escapeHtml(String(phone).replace(/\s+/g, "")) + '">' + JS_HERO_SVG.phone + '<span>' + escapeHtml(phone) + '</span></a>' : '') +
    (mapU ? '<a class="jh-act" href="' + escapeHtml(mapU) + '" target="_blank" rel="noopener">' + JS_HERO_SVG.pin + '<span>' + escapeHtml(b.suburb || b.site || "Map") + '</span></a>' : '') +
    '</div>';

  return '<div class="js-hero jh-tone-' + lc.tone + '">' +
    '<div class="jh-top">' +
      '<div class="jh-id">' +
        '<div class="jh-job">' + jobRef(b) + '</div>' +
        '<div class="jh-cust">' + escapeHtml(b.customer || "Unknown customer") +
          (jsVal(b.suburb) ? ' <span class="jh-sub">· ' + escapeHtml(b.suburb) + '</span>' : '') + '</div>' +
        '<span class="jh-type ' + tm.cls + '">' + tm.label + '</span>' +
        (jb && jb.parts.length ? '<span class="jc-units">' + escapeHtml(jb.title) + '</span>' : '') +
      '</div>' +
      '<div class="jh-ready is-' + readyTone + '">' +
        '<div class="jh-ready-lbl">' + escapeHtml(readyLabel) + '</div>' +
        '<div class="jh-ready-sub">' + escapeHtml(readySub) + '</div>' +
      '</div>' +
    '</div>' +
    '<div class="jh-life is-' + lc.tone + '">' +
      '<span class="jh-life-ic">' + (JS_HERO_SVG[lc.ico] || "") + '</span>' +
      '<span class="jh-life-lbl">' + escapeHtml(lc.label) + '</span>' +
      (lc.sub ? '<span class="jh-life-sub">' + escapeHtml(lc.sub) + '</span>' : '') +
    '</div>' +
    '<div class="jh-stats">' + tiles + '</div>' +
    (alerts ? '<div class="jh-alerts">' + alerts + '</div>' : '') +
    jcNextHtml(jb) +
    jcChecksHtml(jb) +
    missing +
    oversizeRow +
    acceptedRow +
    contact +
  '</div>';
}

/* ---------- main jobsheet renderer (interactive dispatch sheet) ---------- */
function renderJobSheet(b) {
  var tm = typeMeta(b);
  var dealId = b.pipedriveDealId;
  var st = jsComputeStatus(b);
  var m = document.getElementById("bookingModal");
  m.classList.add("jobsheet-modal");
  var now = new Date();
  var printStamp = now.toLocaleDateString("en-AU", {day:"numeric", month:"short", year:"numeric"}) + " " +
                   now.toLocaleTimeString("en-AU", {hour:"2-digit", minute:"2-digit"});

  var custLine = escapeHtml(b.customer || "Unknown customer") + (jsVal(b.suburb) ? ' &middot; ' + escapeHtml(b.suburb) : '');
  var html = '<div class="jobsheet">';

  /* toolbar (screen only - excluded from print/PDF) */
  html += '<div class="js-toolbar">';
  html += '<span class="js-title-min">Job control &middot; ' + escapeHtml(b.customer || "Unknown customer") + '</span>';
  html += '<button class="js-btn primary" id="jsPdfBtn" type="button">Download PDF</button>';
  html += '<a class="js-btn pd" id="jsPdBtn" target="_blank" rel="noopener" href="' + dealUrl(b) + '">Nexy deal &rarr;</a>';
  html += '<a class="js-btn survey" id="jsSurveyBtn" target="_blank" rel="noopener" href="https://nexus-site-survey.vercel.app/survey?dealId=' + encodeURIComponent(dealId) + '">Site Survey &rarr;</a>';
  html += '<button class="js-btn ready" id="jsReadyBtn" type="button">Mark ready for dispatch</button>';
  html += '<button class="modal-close" id="modalClose" type="button">&times;</button>';
  html += '</div>';

  /* screen-only intelligence hero (sits above the printable A4 sheet; the PDF
     export captures #jsSheetBody only, so the hero never lands in the PDF) */
  html += '<div id="jsHeroHolder">' + jsHero(b, st) + '</div>';
  /* Claude's panel and the section links. Outside the hero, which is redrawn
     on every sync and would take a half-read proposal with it. Screen only. */
  html += '<div id="jcHolder" class="jc-holder" data-deal="' + escapeHtml(String(dealId)) + '"></div>';

  html += '<div class="js-body" id="jsSheetBody">';

  /* document header */
  html += '<header class="js-doc-head">';
  html += '<div class="js-doc-brand"><img src="nexus-logo.png" alt="Nexus Generator Hire &amp; Electrical" class="js-logo-img"></div>';
  html += '<div class="js-doc-title"><div class="job-no">' + jobRef(b) + '</div>';
  html += '<div class="js-doc-cust">' + custLine + '</div>';
  html += '<div class="js-print-date">Printed ' + printStamp + '</div></div>';
  html += '</header>';

  /* status chips */
  html += '<div class="js-chips">';
  html += '<span class="js-chip ' + tm.cls + '">' + tm.label + '</span>';
  html += '<span class="js-chip js-status-pill ' + (JS_STATUS_CLS[st.key] || "") + '" id="jsStatusPill">' + escapeHtml(st.label) + '</span>';
  jsActiveAlerts(b).forEach(function (al) {
    html += '<span class="js-chip js-alert ' + al.cls + '">' + al.icon + ' ' + escapeHtml(al.text) + '</span>';
  });
  html += '</div>';

  /* missing-item warning */
  html += '<div class="js-warning" id="jsWarning"' + (st.missing.length ? "" : " hidden") + '>' +
          (st.missing.length ? jsWarningInner(st) : "") + '</div>';

  html += jsSiteWarnings(b);

  html += '<div class="js-cards">';

  /* 1. SITE DETAILS */
  html += jsCard("Site details", "", '<div class="js-grid js-grid-2">' +
    jsField("Customer", b.customer, {required:true}) +
    jsField("Deal owner", b.dealOwner) +
    jsField("Site contact", b.contact, {required:true}) +
    jsField("Contact phone", jsFmtPhone(b.contactPhone || b.sitePhone), {required:true}) +
    jsField("Contact email", b.contactEmail, {full:true}) +
    jsSiteAddressField(b, {label:"Site address", full:true}) +
    jsField("Suburb / state", [b.suburb, b.state].filter(Boolean).join(" ")) +
  '</div>');

  /* 2. HIRE PERIOD & OUTAGE */
  html += jsCard("Hire period & outage", "", '<div class="js-grid js-grid-2">' +
    jsField("Hire start", bStart(b) ? jsFmtDateAU(bStart(b)) : null, {required:true}) +
    jsField("Hire end", bEnd(b) ? jsFmtDateAU(bEnd(b)) : null) +
    jsField("Duration", jsFmtDuration(b.durationDays)) +
    jsField("Outage window", jsFmtTimeRange(b.outageWindow)) +
    jsTradingHoursField(dealId, b) +
    jsUnitsField(b, st) +
  '</div>');

  /* 3. EQUIPMENT REQUIRED & PICKING LIST */
  html += jsCard("Equipment required & picking list", "js-card-alloc",
    '<div class="js-grid js-grid-2">' +
      /* A job sold as a 60 and a 35 reads "60 kVA + 35 kVA" here, not just its
         lead unit (NEX-1651). One size sold reads exactly as it always did. */
      jsField("Generator size sold", (window.NexusResourcing && window.NexusResourcing.soldSizeLabel && window.NexusResourcing.soldSizeLabel(b)) || jsFmtKva(b.generatorSize)) +
      /* The size that is actually going on the truck. The hero carries this on
         screen, and the hero is hidden in print and in the PDF - so the paper
         the driver was handed showed only the size SOLD. Allocate a 60 against
         a 100 kVA sale and the screen said 60 while the printout said 100. */
      jsGenAllocField(st) +
      jsField("Cable set required", jsFmtCable(b.cableSet)) +
      jsField("Additional equipment required", b.additionalEquipment, {full:true}) +
      jsField("Safety items required", b.safetyItems, {full:true}) +
    '</div>' +
    jsCrmAllocatedBlock(b) +
    '<div id="jsEquipmentHolder" class="js-picking">' + jsStaticEquipmentTable(b, st) + '</div>');

  /* 4. ELECTRICAL CONNECT / DISCONNECT
     The notice sits in a holder of its own (see jsElecNotice) so a confirmation
     can repaint it in place, and so its buttons have something to be delegated
     from that is rebuilt with the sheet - see jsWire. data-deal says whose
     sheet this is, for jsPaintElecNotice. */
  var elecBody = '<div id="jsElecHolder" data-deal="' + escapeHtml(String(dealId)) + '" aria-live="polite">' +
    jsElecNotice(b) + '</div>';
  elecBody += '<div class="js-grid js-grid-2">' +
    jsField("Connect / disconnect required", jsYesLabel(b.electricalConnectionRequired)) +
    jsField("Electrical inspection required", jsYesLabel(b.electricalInspectionRequired)) +
    '<div class="js-field"><span class="k">Inspector booking time</span><span class="v"><input type="time" class="js-install-input js-time" data-deal="' + dealId + '" data-key="elec_inspector_time" value="' + escapeHtml(jsInspectorVal(b)) + '"></span></div>' +
    jsField("Store opening time", (function () {
      /* what somebody typed on the jobsheet, else what the CRM sent */
      var lo = jsLoadLocal(b.pipedriveDealId).trading_open;
      var v = (lo != null && lo !== "") ? lo : b.tradingHoursOpen;
      return v ? jsFmtTime12(v) : null;
    })()) +
  '</div>';
  if (b.electricalInspectionRequired || b.electricalConnectionRequired) {
    elecBody += '<p class="js-elec-sentence">' + escapeHtml(jsInspectorSentence(b)) + '</p>';
  }
  elecBody += jsNoteField(dealId, "Connection / isolation notes", "connection_isolation_notes");
  html += jsCard("Electrical connect / disconnect", "js-card-elec", elecBody);

  /* 5. STAFF ALLOCATION */
  html += jsCard("Staff allocation", "js-card-staff",
    '<div id="jsStaffHolder"><div class="js-staff-placeholder">Loading staff&hellip;</div></div>');

  /* 6. DELIVERY & LOGISTICS */
  html += jsCard("Delivery & logistics", "", '<div class="js-grid js-grid-2">' +
    jsField("Delivery / freight", jsDeliveryShort(b)) +
    jsField("Refuelling required", jsRefuelShort(b)) +
    jsNoteField(dealId, "Transport / collection notes", "transport_collection_notes") +
  '</div>');

  /* 7. NOTES */
  if (jsVal(b.notes)) {
    html += jsCard("Notes", "js-card-notes", '<div class="js-notes-body">' + escapeHtml(b.notes) + '</div>' +
      jsNoteField(dealId, "Internal dispatch notes", "internal_dispatch_notes"));
  } else {
    html += jsCard("Notes", "js-card-notes",
      '<div class="js-write-line"><span class="lbl">Job notes</span><div class="rule"></div></div>' +
      jsNoteField(dealId, "Internal dispatch notes", "internal_dispatch_notes"));
  }

  /* 8. SIGN-OFF.
     jsSignBlock has existed since the sheet was written and was never once
     called - the PDF config even lists .js-card-signoff and .js-signgrid in
     pagebreak.avoid, and .js-signgrid has its own CSS, so it was always meant
     to be here. The printed dispatch sheet had nowhere to sign. */
  html += jsCard("Sign-off", "js-card-signoff", jsSignBlock(b));

  html += '</div>'; /* js-cards */

  html += '</div></div>'; /* js-body, jobsheet */

  m.innerHTML = html;
  document.getElementById("modalBackdrop").hidden = false;
  document.title = jsDocumentTitle(b);
  jsWire(m, b);
  if (window.NexusJobControl) window.NexusJobControl.mount(m, b);
  jsUpdateStatusUI(b);
  /* Ask again as the sheet opens. Acknowledgements were only ever read at
     start-up and after a save made on THIS screen, so a job confirmed in the
     office still said "required" on a tablet that had been open in the yard
     since the morning. */
  if (b.electricalConnectionRequired) loadAcknowledgements().then(function () { jsPaintElecNotice(b); });
  if (window.NexusFleet && CONFIG.apiBase) {
    var holder = document.getElementById("jsEquipmentHolder");
    if (holder) window.NexusFleet.renderResourcing(holder, b);
  }
  /* load staff allocations for this deal */
  if (CONFIG.apiBase && b.pipedriveDealId) {
    var staffHolder = document.getElementById("jsStaffHolder");
    if (staffHolder) jsRenderStaffAllocations(staffHolder, b);
  }
}

/* The units allocated to this job IN THE NEXY CRM — the authoritative allocation.
   The CRM is now the source of truth for which physical machine goes out; the
   board reads it here from the feed (b.allocatedUnits) rather than deciding for
   itself. Empty until units are allocated on the deal in the CRM. */
function jsCrmAllocatedBlock(b) {
  var units = (b && b.allocatedUnits) || [];
  if (!units.length) return "";
  var rows = units.map(function (u) {
    var fn = u.fleetNumber ? "#" + String(u.fleetNumber).replace(/^#+/, "") : "\u2014";
    var stt = (u.status === "OUT") ? "On hire" : "Booked";
    var stc = (u.status === "OUT") ? "is-out" : "is-booked";
    return '<li class="js-crm-alloc-row">' +
             '<span class="js-crm-alloc-fn">' + escapeHtml(fn) + '</span>' +
             '<span class="js-crm-alloc-lbl">' + escapeHtml(u.label || "Unit") + '</span>' +
             '<span class="js-crm-alloc-st ' + stc + '">' + escapeHtml(stt) + '</span>' +
           '</li>';
  }).join("");
  return '<div class="js-crm-alloc">' +
           '<div class="js-crm-alloc-head">Allocated in Nexy CRM' +
             '<span class="js-crm-alloc-count">' + units.length + '</span>' +
             '<span class="js-crm-alloc-tag">source of truth</span>' +
           '</div>' +
           '<ul class="js-crm-alloc-list">' + rows + '</ul>' +
         '</div>';
}

/* Static (print-safe) equipment table used before/without the live fleet data.
   Shows CRM-derived requirements with manual tick boxes so the sheet is
   still usable on paper if the database is unreachable. */
function jsStaticEquipmentTable(b, st) {
  var rows = "";
  (st.requirements && st.requirements.length ? st.requirements : [
    { kind: "generator", label: "Generator " + (b.generatorSize || "(size TBC)"), qtyRequired: 1, alloc: null }
  ].concat(b.cableSet ? [{ kind: "stock", label: b.cableSet, qtyRequired: 1, alloc: null }] : []))
  .forEach(function (r) {
    var a = r.alloc;
    var allocated = a ? (r.kind === "generator"
        ? (a.asset && a.asset.fleet_number ? "#" + String(a.asset.fleet_number).replace(/^#+/, "")
          /* "Cross-hire: Kennards Hire · 60 kVA generator", never the cost */
          : (a.allocation_status === "cross_hire_required"
              ? "Cross-hire" + (window.NexusResourcing && window.NexusResourcing.crossHireLabel && window.NexusResourcing.crossHireLabel(a) ? ": " + window.NexusResourcing.crossHireLabel(a) : "")
              : "—"))
        : String(a.quantity_allocated || 0))
      : "—";
    /* data-label on every cell: the mobile stylesheet hides the header row and
       renders each stacked cell's label from attr(data-label). Without them
       this table - the one that shows when the database is unreachable, i.e.
       exactly when somebody is on a phone on a bad connection - stacked into
       an unlabelled column of numbers. The live table in fleet.js has them. */
    var back = r.kind === "generator" && a && window.NexusResourcing && window.NexusResourcing.isReturned && window.NexusResourcing.isReturned(a);
    rows += '<tr' + (back ? ' class="is-returned"' : '') + '><td data-label="Item" class="js-td-rich"><div class="js-cell">' + escapeHtml(r.label) + (r.kind === "generator" ? jsUnitStaticLine(r.period) : "") +
            '</div></td><td class="num" data-label="Req">' + r.qtyRequired +
            '</td><td data-label="Allocated">' + escapeHtml(allocated) + '</td><td data-label="Status">' + escapeHtml(back ? "returned" : (a ? (a.allocation_status === "cross_hire_required" ? "cross-hire" : (a.allocation_status || "")) : "not allocated")) +
            '</td><td class="chk" data-label="Picked"><span class="js-box"></span></td></tr>';
  });
  /* Other gear hired in for the job in Nexy: on paper too, never the cost. */
  var RSg = window.NexusResourcing || {};
  var gear = RSg.crossHiredGear ? RSg.crossHiredGear(b) : [];
  var gearHtml = gear.length
    ? '<div class="xh-gear"><div class="xh-gear-head">Cross-hired gear</div><ul>' + gear.map(function (g) {
        return '<li' + (g.returned ? ' class="is-back"' : '') + '><span>' + escapeHtml(RSg.crossHiredGearText(g)) + '</span>' +
          (g.refs.length ? '<small>Ref ' + escapeHtml(g.refs.join(", ")) + '</small>' : '') + (g.returned ? '<small>Gone back</small>' : '') + '</li>';
      }).join("") + '</ul></div>'
    : "";
  return '<table class="js-table js-equip stackable"><thead><tr>' +
         '<th>Item</th><th class="num">Req</th><th>Allocated</th><th>Status</th><th class="chk">Picked</th>' +
         "</tr></thead><tbody>" + rows + "</tbody></table>" + gearHtml +
         (CONFIG.apiBase ? "" : '<div class="js-line-note">Fleet resourcing not connected — allocation is manual on this sheet.</div>');
}

/* Fetch and render staff allocations inside the jobsheet staff section. */
function jsStaffApiBase() {
  return (CONFIG.apiBase || "/api").replace(/\/$/, "");
}
function jsStaffToken() {
  try { return localStorage.getItem("nexusFleetAdminToken") || ""; } catch(e) { return ""; }
}
function jsStaffAuthHeaders() {
  var h = { "Content-Type": "application/json" };
  var t = jsStaffToken();
  if (t) h["x-fleet-admin-token"] = t;
  return h;
}

/* Format a Date to "YYYY-MM-DDTHH:MM" for datetime-local input */
function toDateTimeLocal(d) {
  if (!d) return "";
  var dt = new Date(d);
  var pad = function(n){ return String(n).padStart(2,"0"); };
  return dt.getFullYear() + "-" + pad(dt.getMonth()+1) + "-" + pad(dt.getDate()) +
         "T" + pad(dt.getHours()) + ":" + pad(dt.getMinutes());
}

/* ---------- editable shared job-sheet notes (saved to DB) ---------- */
function jsNoteField(dealId, label, key) {
  return '<div class="js-field full js-note-field"><span class="k">' + escapeHtml(label) + '</span>' +
    '<textarea class="js-note-input" data-deal="' + dealId + '" data-key="' + key + '" rows="2" placeholder="Add notes\u2026" ' +
    'style="width:100%;min-height:40px;resize:vertical;font:inherit;padding:6px 8px;border:1px solid rgba(120,120,120,0.4);border-radius:6px;box-sizing:border-box;margin-top:4px;background:transparent;color:inherit;"></textarea>' +
    '</div>';
}
function jsSaveNote(deal, key, value) {
  return fetch(jsStaffApiBase() + "/notes", {
    method: "POST",
    headers: jsStaffAuthHeaders(),
    body: JSON.stringify({ dealId: String(deal), field_key: key, value: value })
  });
}
function jsLoadNotes(deal) {
  if (deal == null) return;
  fetch(jsStaffApiBase() + "/notes?dealId=" + encodeURIComponent(deal), { headers: { "Accept": "application/json" } })
    .then(function(r){ return r.json(); })
    .then(function(d){
      var notes = (d && d.notes) || {};
      document.querySelectorAll('.js-note-input[data-deal="' + deal + '"]').forEach(function(t){
        var k = t.getAttribute("data-key");
        if (notes[k] != null) t.value = notes[k];
      });
    })
    .catch(function(){ /* notes feed unavailable */ });
}
function jsWireNotes(deal) {
  if (deal == null) return;
  var timers = {};
  document.querySelectorAll('.js-note-input[data-deal="' + deal + '"]').forEach(function(t){
    var k = t.getAttribute("data-key");
    /* SAY SOMETHING when the save fails.
       This was `.catch(function(){})`, and fetch only rejects on a network
       error - a 500 resolves. So for as long as the jobsheet_notes table did
       not exist, every note was accepted by the textarea, discarded by the
       server, and reported as fine. A note the crew relies on ("isolate at
       MSB, sparky booked 0600") must never fail quietly. */
    function save(){
      return jsSaveNote(deal, k, t.value)
        .then(function (r) {
          if (r && r.ok) { t.classList.remove("js-note-failed"); return; }
          return r.json().catch(function () { return {}; }).then(function (j) {
            throw new Error((j && j.error) || ("HTTP " + (r && r.status)));
          });
        })
        .catch(function (err) {
          t.classList.add("js-note-failed");
          t.title = "This note is NOT saved: " + (err && err.message ? err.message : "the server rejected it");
          evToast("Note not saved \u2014 " + (err && err.message ? err.message : "server error"), false);
        });
    }
    t.addEventListener("input", function(){ clearTimeout(timers[k]); timers[k] = setTimeout(save, 800); });
    t.addEventListener("blur", function(){ clearTimeout(timers[k]); save(); });
  });
}

function jsRenderStaffAllocations(holder, booking, opts) {
  if (!holder) return;
  opts = opts || {};

  function reload(o) { jsRenderStaffAllocations(holder, booking, o || {}); }
  function isInspectorRole(role) { return !!(role && /inspector/i.test(role)); }
  /* The dropdown value that means "this person is not on the list yet". Not a
     real staff_id, so every code path that would send it to the server has to
     branch on it deliberately. */
  var NEW_PERSON = "__new__";

  holder.innerHTML = '<div class="js-staff-placeholder">Loading staff…</div>';

  Promise.all([
    fetch(jsStaffApiBase() + "/staff?action=allocations&dealId=" + encodeURIComponent(booking.pipedriveDealId),
      { headers: { "Accept": "application/json" } }).then(function(r){ return r.json(); }),
    fetch(jsStaffApiBase() + "/staff", { headers: { "Accept": "application/json" } }).then(function(r){ return r.json(); })
  ]).then(function(results) {
    var allocData = results[0] || {};
    var staffData = results[1] || {};
    /* A database outage answers HTTP 200 with {ok:false, dbConfigured:false}
       and no `allocations` key (lib/http.dbNotConfigured). Neither flag was
       checked, so `allocData.allocations || []` became [] and the sheet
       rendered the POSITIVE statement "No staff allocated." - which on a
       dispatch sheet is the opposite instruction to "could not load", and sent
       somebody off to allocate a crew that was already allocated. */
    if (allocData.dbConfigured === false || staffData.dbConfigured === false ||
        allocData.ok === false || staffData.ok === false) {
      holder.innerHTML = '<div class="js-alertbox js-alertbox-warn">' +
        '<strong>Staff allocations could not be loaded.</strong> ' +
        escapeHtml(allocData.error || staffData.error || "The fleet database is unreachable.") +
        ' This is not the same as nobody being allocated \u2014 check before dispatch.</div>';
      return;
    }
    var staffList = staffData.staff || [];
    var staffById = {};
    staffList.forEach(function(s){ staffById[String(s.staff_id)] = s; });

    var allocs = (allocData.allocations || []).filter(function(a) { return a.status !== "cancelled"; });
    var labourAllocs    = allocs.filter(function(a){ return !isInspectorRole(a.staff_role); });
    var inspectorAllocs = allocs.filter(function(a){ return  isInspectorRole(a.staff_role); });
    /* Job Control reads these: only now, with the list really loaded, can it
       say "No staff allocated". */
    STATE.staffCountByDeal = STATE.staffCountByDeal || {};
    var jcPrev = STATE.staffCountByDeal[String(booking.pipedriveDealId)];
    STATE.staffCountByDeal[String(booking.pipedriveDealId)] = { labour: labourAllocs.length, inspector: inspectorAllocs.length };
    if ((!jcPrev || jcPrev.labour !== labourAllocs.length || jcPrev.inspector !== inspectorAllocs.length) &&
        document.getElementById("jsHeroHolder")) {
      /* Only if the sheet on screen is still this job's. */
      var jcOpen = document.getElementById("jcHolder");
      if (jcOpen && jcOpen.getAttribute("data-deal") === String(booking.pipedriveDealId)) {
        document.getElementById("jsHeroHolder").innerHTML = jsHero(booking, jsComputeStatus(booking));
      }
    }

    var sumEl = document.getElementById("jsStaffSummary");
    if (sumEl) sumEl.textContent = allocs.length
      ? (allocs.length + " (" + allocs.map(function(a){return a.staff_name;}).filter(Boolean).join(", ") + ")")
      : "None allocated";

    var wrap = document.createElement("div");
    wrap.appendChild(buildAllocSection({ mode: "labour",    title: "Labour allocation", allocs: labourAllocs,    conflictMsg: opts.conflictMsg }));
    wrap.appendChild(buildAllocSection({ mode: "inspector", title: "Inspector",         allocs: inspectorAllocs, conflictMsg: null }));

    holder.innerHTML = "";
    holder.appendChild(wrap);

    function buildAllocSection(cfg) {
      var isInspector = cfg.mode === "inspector";
      var sec = document.createElement("div");
      sec.className = "js-alloc-section js-alloc-" + cfg.mode;
      sec.style.marginTop = "14px";

      var title = document.createElement("div");
      title.className = "js-alloc-section-title";
      title.style.cssText = "font-weight:600;margin:0 0 6px;";
      title.textContent = cfg.title;
      sec.appendChild(title);

      if (cfg.conflictMsg) {
        var alertBanner = document.createElement("div");
        alertBanner.className = "js-conflict-alert";
        alertBanner.innerHTML = "&#9888; Staff conflict: <strong>" + escapeHtml(cfg.conflictMsg) + "</strong> overlaps this period. Saved anyway — please check scheduling.";
        sec.appendChild(alertBanner);
      }

      if (cfg.allocs.length) {
        var tbl = document.createElement("table");
        tbl.className = "js-staff-table";
        tbl.innerHTML = '<thead><tr>' + (isInspector
          ? '<th>Name</th><th>Licence</th><th>Location</th><th>Time Booked</th><th>Hours</th><th></th>'
          : '<th>Name</th><th>Role</th><th>Start</th><th>End</th><th>Hours</th><th>Billable</th><th></th>')
          + '</tr></thead><tbody></tbody>';
        var tbody = tbl.querySelector("tbody");
        cfg.allocs.forEach(function(a) {
          var startStr = jsFmtDTAU(a.allocation_start);
          var endStr   = jsFmtDTAU(a.allocation_end);
          var hoursStr = (a.duration_hours != null ? (parseFloat(a.duration_hours) + " h") : "—");
          var delCell  = '<td class="js-staff-del-cell"><button class="js-staff-del" title="Remove allocation" data-id="' + escapeHtml(a.staff_allocation_id) + '">✕</button></td>';
          var member   = staffById[String(a.staff_id)] || {};
          var tr = document.createElement("tr");
          if (isInspector) {
            var lic = member.license_number || a.staff_license || "—";
            var loc = member.location || "—";
            tr.innerHTML =
              '<td class="js-staff-name">' + escapeHtml(a.staff_name || "—") + '</td>' +
              '<td>' + escapeHtml(lic) + '</td>' +
              '<td>' + escapeHtml(loc) + '</td>' +
              '<td>' + escapeHtml(startStr) + '</td>' +
              '<td class="js-staff-num">' + hoursStr + '</td>' + delCell;
          } else {
            var billCls = a.billable ? "js-bill-yes" : "js-bill-no";
            tr.innerHTML =
              '<td class="js-staff-name">' + escapeHtml(a.staff_name || "—") + '</td>' +
              '<td>' + escapeHtml(a.staff_role || "—") + '</td>' +
              '<td>' + escapeHtml(startStr) + '</td>' +
              '<td>' + escapeHtml(endStr) + '</td>' +
              '<td class="js-staff-num">' + hoursStr + '</td>' +
              '<td class="' + billCls + '">' + (a.billable ? "Yes" : "No") + '</td>' + delCell;
          }
          tbody.appendChild(tr);
        });
        tbl.querySelectorAll(".js-staff-del").forEach(function(btn) {
          btn.addEventListener("click", function() {
            if (!confirm("Remove this allocation?")) return;
            btn.disabled = true;
            fetch(jsStaffApiBase() + "/staff?action=update-allocation", {
              method: "POST", headers: jsStaffAuthHeaders(),
              body: JSON.stringify({ staff_allocation_id: btn.dataset.id, status: "cancelled" })
            }).then(function() { reload(); })
              .catch(function() { alert("Could not remove allocation."); btn.disabled = false; });
          });
        });
        sec.appendChild(tbl);
      } else {
        var ph = document.createElement("div");
        ph.className = "js-alertbox js-alertbox-warn";
        ph.textContent = isInspector ? "No inspector allocated." : "No staff allocated.";
        sec.appendChild(ph);
      }

      var addBtn = document.createElement("button");
      addBtn.className = "js-staff-add-btn";
      addBtn.textContent = isInspector ? "+ Add inspector" : "+ Add staff";
      sec.appendChild(addBtn);

      var form = document.createElement("div");
      form.className = "js-alloc-form";
      form.hidden = true;
      var billableField = isInspector ? "" :
        '<label class="js-alloc-lbl js-alloc-check-lbl"><input type="checkbox" class="jsAllocBillable" checked> Billable</label>';
      var startLabel = isInspector ? "Time Booked" : "Start";
      var endField = isInspector ? "" :
        '<label class="js-alloc-lbl">End<input type="datetime-local" class="js-alloc-input jsAllocEnd"></label>';
      /* Somebody who is not on the resourcing list yet. The board files people
         into the Labour and Inspector tables by whether their role matches
         /inspector/i, so the role default is not cosmetic - it is what decides
         which of these two sections they come back in. */
      var licenceFields = isInspector
        ? '<label class="js-alloc-lbl">Licence number' +
            '<input type="text" class="js-alloc-input jsNewLicence" inputmode="text" autocapitalize="characters" placeholder="e.g. LEI-12345"></label>' +
          '<label class="js-alloc-lbl">Location' +
            '<input type="text" class="js-alloc-input jsNewLocation" placeholder="e.g. Dandenong"></label>'
        : "";
      var newPersonFields =
        '<div class="js-alloc-new" hidden>' +
          '<div class="js-alloc-new-title">New ' + (isInspector ? "inspector" : "staff member") +
            ' \u2014 saved to the resourcing list</div>' +
          '<div class="js-alloc-row">' +
            '<label class="js-alloc-lbl">Name' +
              '<input type="text" class="js-alloc-input jsNewName" autocomplete="name" placeholder="Full name"></label>' +
            '<label class="js-alloc-lbl">Role' +
              '<input type="text" class="js-alloc-input jsNewRole" value="' +
                (isInspector ? "Electrical Inspector" : "") + '" placeholder="' +
                (isInspector ? "must contain \u201cinspector\u201d" : "e.g. Technician") + '"></label>' +
          '</div>' +
          '<div class="js-alloc-row">' +
            '<label class="js-alloc-lbl">Type' +
              '<select class="js-alloc-select jsNewType">' +
                '<option value="employee">Employee</option>' +
                '<option value="contractor"' + (isInspector ? " selected" : "") + '>Contractor</option>' +
              '</select></label>' +
            '<label class="js-alloc-lbl">Email (optional)' +
              '<input type="email" class="js-alloc-input jsNewEmail" autocomplete="email" placeholder="name@example.com"></label>' +
            licenceFields +
          '</div>' +
        '</div>';
      form.innerHTML =
        '<div class="js-alloc-row">' +
          '<label class="js-alloc-lbl">' + (isInspector ? "Inspector" : "Staff member") +
            '<select class="js-alloc-select jsAllocStaff"><option value="">Loading…</option></select>' +
          '</label>' +
          '<label class="js-alloc-lbl">Hours' +
            '<input type="number" class="js-alloc-input jsAllocHours" min="0.5" max="999" step="0.5" value="8" style="width:80px">' +
          '</label>' + billableField +
        '</div>' +
        '<div class="js-alloc-row">' +
          '<label class="js-alloc-lbl">' + startLabel + '<input type="datetime-local" class="js-alloc-input jsAllocStart"></label>' +
          endField +
          '<label class="js-alloc-lbl" style="flex:2">Notes (optional)<input type="text" class="js-alloc-input jsAllocNotes" placeholder="' + (isInspector ? "e.g. compliance inspection" : "e.g. site supervisor") + '"></label>' +
        '</div>' +
        newPersonFields +
        '<div class="js-alloc-actions">' +
          '<button class="js-alloc-save btn-primary">Save</button>' +
          '<button class="js-alloc-cancel">Cancel</button>' +
          '<span class="js-alloc-err"></span>' +
        '</div>';
      sec.appendChild(form);

      form.querySelector(".jsAllocStart").value = booking.startDate ? toDateTimeLocal(booking.startDate) : "";
      var endElInit = form.querySelector(".jsAllocEnd");
      if (endElInit) endElInit.value = booking.endDate ? toDateTimeLocal(booking.endDate) : "";

      function recalcHours() {
        var endEl2 = form.querySelector(".jsAllocEnd");
        if (!endEl2) return; // inspectors enter hours manually
        var s = form.querySelector(".jsAllocStart").value;
        var e = endEl2.value;
        if (s && e) { var diff = (new Date(e) - new Date(s)) / 3600000; if (diff > 0) form.querySelector(".jsAllocHours").value = Math.round(diff * 2) / 2; }
      }
      form.querySelector(".jsAllocStart").addEventListener("change", recalcHours);
      if (endElInit) endElInit.addEventListener("change", recalcHours);
      recalcHours();

      var sel = form.querySelector(".jsAllocStaff");
      var pickable = staffList.filter(function(s){ return isInspector ? isInspectorRole(s.role) : !isInspectorRole(s.role); });
      sel.innerHTML = "";
      var firstOpt = document.createElement("option");
      firstOpt.value = "";
      firstOpt.textContent = pickable.length
        ? ("— select " + (isInspector ? "inspector" : "staff member") + " —")
        : (isInspector ? "No inspectors on the resourcing list yet" : "No staff on the resourcing list yet");
      sel.appendChild(firstOpt);
      pickable.forEach(function(s) {
        var opt = document.createElement("option");
        opt.value = s.staff_id;
        var licTxt = (isInspector && s.license_number) ? " — " + s.license_number : "";
        var locTxt = (isInspector && s.location) ? " · " + s.location : "";
        opt.textContent = s.name + (s.role ? " (" + s.role + ")" : "") + (s.staff_type === "contractor" ? " [C]" : "") + licTxt + locTxt;
        sel.appendChild(opt);
      });
      /* Always offered, including when the list is empty. Before this, an empty
         resourcing list meant the Inspector panel was a dropdown with nothing
         in it and a Save button that answered "Select an inspector." - a dead
         end on a phone, in the field, with the job waiting. */
      var newOpt = document.createElement("option");
      newOpt.value = NEW_PERSON;
      newOpt.textContent = isInspector ? "+ Add a new inspector…" : "+ Add a new staff member…";
      sel.appendChild(newOpt);
      // Nothing to pick: open on the form that can actually be completed.
      if (!pickable.length) sel.value = NEW_PERSON;

      var newBlock = form.querySelector(".js-alloc-new");
      function syncNewBlock(focusIt) {
        var on = sel.value === NEW_PERSON;
        newBlock.hidden = !on;
        if (on && focusIt) {
          var n = newBlock.querySelector(".jsNewName");
          if (n) n.focus();
        }
      }
      sel.addEventListener("change", function(){ syncNewBlock(true); });
      syncNewBlock(false);

      addBtn.addEventListener("click", function() {
        form.hidden = !form.hidden;
        addBtn.textContent = form.hidden ? (isInspector ? "+ Add inspector" : "+ Add staff") : "− Cancel";
        // The block's visibility is decided by the dropdown, which may have
        // been defaulted to NEW_PERSON before the form was ever shown.
        if (!form.hidden) syncNewBlock(false);
      });
      form.querySelector(".js-alloc-cancel").addEventListener("click", function() {
        form.hidden = true;
        addBtn.textContent = isInspector ? "+ Add inspector" : "+ Add staff";
        form.querySelector(".js-alloc-err").textContent = "";
      });

      form.querySelector(".js-alloc-save").addEventListener("click", function() {
        var staffId  = form.querySelector(".jsAllocStaff").value;
        var hours    = parseFloat(form.querySelector(".jsAllocHours").value);
        var start    = form.querySelector(".jsAllocStart").value;
        var endEl    = form.querySelector(".jsAllocEnd");
        var end      = endEl ? endEl.value : "";
        var billEl   = form.querySelector(".jsAllocBillable");
        var billable = billEl ? billEl.checked : true;
        var notes    = form.querySelector(".jsAllocNotes").value.trim();
        var errEl    = form.querySelector(".js-alloc-err");
        errEl.textContent = "";
        if (!staffId) { errEl.textContent = "Select " + (isInspector ? "an inspector, or add a new one." : "a staff member, or add a new one."); return; }
        if (!start)   { errEl.textContent = isInspector ? "Time booked is required." : "Start and end are required."; return; }
        if (!hours || hours <= 0) { errEl.textContent = "Enter hours > 0."; return; }
        var startISO = new Date(start).toISOString();
        var endISO;
        if (isInspector) {
          endISO = new Date(new Date(start).getTime() + hours * 3600000).toISOString();
        } else {
          if (!end) { errEl.textContent = "Start and end are required."; return; }
          if (new Date(end) <= new Date(start)) { errEl.textContent = "End must be after start."; return; }
          endISO = new Date(end).toISOString();
        }
        /* A person who is not on the list yet. Validated before anything is
           sent, so a bad role never results in a staff record created and an
           allocation refused. */
        var newPerson = null;
        if (staffId === NEW_PERSON) {
          var nv = function(cls) {
            var e2 = form.querySelector(cls);
            return e2 ? e2.value.trim() : "";
          };
          var nName = nv(".jsNewName");
          var nRole = nv(".jsNewRole");
          if (!nName) {
            errEl.textContent = "Enter a name for the new " + (isInspector ? "inspector." : "staff member.");
            return;
          }
          /* The two tables on this sheet are split by role, not by a type
             column - store-staff.js also excludes inspectors from labour
             conflict detection the same way. Saving the wrong one files the
             person under the other heading and quietly changes whether they
             are checked for double-booking, so it is refused rather than
             corrected behind their back. */
          if (isInspector && !isInspectorRole(nRole)) {
            errEl.textContent = "An inspector's role must contain the word \u201cinspector\u201d — that is how the board files them into this table.";
            return;
          }
          if (!isInspector && isInspectorRole(nRole)) {
            errEl.textContent = "That role contains \u201cinspector\u201d, which would file them under Inspector instead of Labour allocation.";
            return;
          }
          newPerson = {
            name: nName,
            role: nRole || null,
            staff_type: nv(".jsNewType") || "employee",
            email: nv(".jsNewEmail") || null
          };
          if (isInspector) {
            newPerson.license_number = nv(".jsNewLicence") || null;
            newPerson.location       = nv(".jsNewLocation") || null;
          }
        }

        var saveBtn = form.querySelector(".js-alloc-save");
        saveBtn.disabled = true; saveBtn.textContent = newPerson ? "Adding…" : "Saving…";

        /* Create first, then allocate. If the create succeeds and the
           allocation does not, the person IS on the list - say so, because
           "it failed" would send somebody to add them a second time. */
        var createdName = null;
        var resolveStaffId = newPerson
          ? fetch(jsStaffApiBase() + "/staff?action=create-staff", {
              method: "POST", headers: jsStaffAuthHeaders(), body: JSON.stringify(newPerson)
            })
              .then(function(r) { return r.json().then(function(j){ return {s:r.status,b:j}; }); })
              .then(function(res) {
                if (res.s >= 400 || res.b.ok === false) throw new Error(res.b.error || "Could not add them to the resourcing list (" + res.s + ").");
                var m = res.b.staff;
                if (!m || !m.staff_id) throw new Error("The server did not return the new record.");
                createdName = m.name || newPerson.name;
                if (res.b.existing) {
                  evToast(createdName + " was already on the resourcing list — using that record.", true);
                } else {
                  evToast(createdName + " added to the resourcing list.", true);
                }
                return String(m.staff_id);
              })
          : Promise.resolve(staffId);

        resolveStaffId.then(function(realStaffId) {
        var payload = {
          staff_id: realStaffId,
          pipedrive_deal_id: String(booking.pipedriveDealId),
          booking_title: booking.title || booking.customerName || "",
          allocation_start: startISO,
          allocation_end:   endISO,
          duration_hours: hours,
          billable: billable,
          billable_hours: billable ? hours : 0,
          status: "allocated",
          notes: notes || null
        };
        return fetch(jsStaffApiBase() + "/staff?action=create-allocation", {
          method: "POST", headers: jsStaffAuthHeaders(), body: JSON.stringify(payload)
        }).then(function(r) { return r.json().then(function(j){ return {s:r.status,b:j}; }); })
          .then(function(res) {
            if (res.s >= 400) throw new Error(res.b.error || "Server error " + res.s);
            var conflictMsg = (!isInspector && res.b.conflict && res.b.conflict_with && res.b.conflict_with.length)
              ? res.b.conflict_with.join(", ") : null;
            reload({ conflictMsg: conflictMsg });
          });
        })
          .catch(function(e) {
            errEl.textContent = (e.message || "Failed to save.") +
              (createdName ? "  " + createdName + " IS on the resourcing list — pick them from the dropdown and try the allocation again." : "");
            saveBtn.disabled = false; saveBtn.textContent = "Save";
          });
      });

      return sec;
    }
  })
  .catch(function() {
    holder.innerHTML = '<div class="js-staff-placeholder">Staff data unavailable.</div>';
  });
}


/* Wire up jobsheet interactions. */
function jsWire(m, b) {
  /* Delegated from the holder, not the buttons: the hero is redrawn on every
     sync, so anything bound to a chip would be dead the first time somebody
     ticked a box. */
  var heroHolder = document.getElementById("jsHeroHolder");
  if (heroHolder) heroHolder.addEventListener("click", function (e) {
    var ack = e.target.closest && e.target.closest(".jh-ack");
    if (ack) { e.stopPropagation(); ackWarning(b, ack.getAttribute("data-ack-key"), (ack.parentNode.textContent || "").replace(/\u2715\s*$/, "").trim()); return; }
    var un = e.target.closest && e.target.closest(".jh-unack");
    if (un) { e.stopPropagation(); unackWarning(b, un.getAttribute("data-unack-key")); return; }
  });

  /* Delegated from the electrical notice's holder, not the buttons: the notice
     is repainted in place whenever a confirmation is given or taken back.

     Not from `m`, which is where this was bound twice before. First as
     `if (m && m.body)`: `m` is the #bookingModal DIV itself, a div has no
     .body, so the buttons were dead from the day they shipped. Then on the
     div directly, which made them work and hid a worse fault. That div
     outlives every jobsheet, and jsWire runs for each one opened, so every
     sheet opened added another listener to it, each still holding the job it
     was opened for. Open three jobs, press Confirm on the third, and the
     question was asked three times, once for each job. Answer them all and
     the first two were saved as confirmed too: a name and a time against
     electrical checks on jobs nobody was looking at.

     The holder is rebuilt with the sheet, the same as the hero's above, so
     there is only ever the one listener and it only ever knows this job. */
  var elecHolder = document.getElementById("jsElecHolder");
  if (elecHolder) elecHolder.addEventListener("click", function (e) {
    var btn = e.target && e.target.closest && e.target.closest(".js-elec-ack, .js-elec-unack");
    if (!btn || btn.disabled) return;
    e.stopPropagation();
    setElectricalConfirmed(b, btn, btn.classList.contains("js-elec-ack"));
  });

  jsLoadNotes(b.pipedriveDealId);
  jsWireNotes(b.pipedriveDealId);
  var closeBtn = document.getElementById("modalClose");
  if (closeBtn) closeBtn.addEventListener("click", function () { m.classList.remove("jobsheet-modal"); closeModal(); });

  var printBtn = document.getElementById("jsPrintBtn");
  if (printBtn) printBtn.addEventListener("click", function () { window.print(); });

  var pdfBtn = document.getElementById("jsPdfBtn");
  if (pdfBtn) pdfBtn.addEventListener("click", function () {
    var node = document.getElementById("jsSheetBody");
    if (!node) { window.print(); return; }
    if (pdfBtn.disabled) return;
    var label = pdfBtn.textContent;
    pdfBtn.disabled = true;
    pdfBtn.textContent = "Building PDF\u2026";
    function restore() { pdfBtn.disabled = false; pdfBtn.textContent = label; }
    loadHtml2pdf().then(exportPdf, function (e) {
      // No library, no PDF of our own: the browser's Save as PDF still works.
      restore();
      console.warn("[jobsheet] " + ((e && e.message) || e));
      alert("The PDF builder could not be loaded just now.\n\nPrinting instead: choose \u201cSave as PDF\u201d.");
      window.print();
    });
    function exportPdf() {
    document.body.classList.add("js-exporting");
    var fname = (jsDocumentTitle(b) || jobRef(b)).replace(/[^\w\- ]+/g, "").trim() + ".pdf";
    window.html2pdf().set({
      margin: [10, 10, 12, 10],
      filename: fname,
      image: { type: "jpeg", quality: 0.98 },
      html2canvas: { scale: 2, useCORS: true, backgroundColor: "#ffffff" },
      pagebreak: { mode: ["css", "legacy"], avoid: [".js-field", ".js-card-head", ".js-staff-table tr", ".js-card-signoff", ".js-signgrid"] },
      jsPDF: { unit: "mm", format: "a4", orientation: "portrait" }
    }).from(node).toContainer().then(function () {
      /* between the clone and the canvas: the only moment the tree html2canvas
         will read exists and can still be changed. */
      jsPdfSanitiseColours(this.prop.container);
      /* A cross-hire's cost price is for the office, not the truck or the
         client: it never reaches the PDF. (Print hides it in styles.css.) */
      Array.prototype.forEach.call(this.prop.container.querySelectorAll(".js-xhire-cost"), function (n) { n.parentNode.removeChild(n); });
    }).save().then(function () { document.body.classList.remove("js-exporting"); restore(); })
      .catch(function (e) {
        document.body.classList.remove("js-exporting");
        restore();
        console.error("[jobsheet] PDF export failed:", e);
        alert("Could not build the PDF: " + ((e && e.message) || e) + "\n\nPrinting instead: choose \u201cSave as PDF\u201d.");
        window.print();
      });
    }
  });

  var readyBtn = document.getElementById("jsReadyBtn");
  if (readyBtn) readyBtn.addEventListener("click", function () {
    var st = jsComputeStatus(b);
    var dbMode = readyBtn.getAttribute("data-mode") === "db" && window.NexusFleet && window.NexusFleet.setDispatchReady;
    /* Nothing here refuses, and nothing here asks.

       The yard is standing at the truck and knows things this board does not:
       a 60 on a 100 kVA sale because that is what the site needs, hours the
       driver will read on the way out, a phone number the customer has not
       given us. Refusing only moved the job somewhere this sheet never sees.

       It does not ask either, and that is not laziness: window.confirm is
       silently blocked inside the CRM iframe (see the in-page confirm in
       events.js), so a dialog here would answer "no" on its own and the
       button would appear dead. What is outstanding stays where it can be
       read - the chips on the hero, and the badge, which says "Marked ready,
       2 items outstanding" for as long as they are. */
    if (dbMode) {
      window.NexusFleet.setDispatchReady(b, st.key !== "ready", function () { jsUpdateStatusUI(b); });
    } else {
      /* no database: keep a local-only fallback, clearly labelled */
      var local = jsLoadLocal(b.pipedriveDealId);
      jsSaveLocalField(b.pipedriveDealId, "readyForDispatch", !local.readyForDispatch);
      readyBtn.textContent = !local.readyForDispatch ? "✓ Ready for dispatch (local)" : "Mark ready for dispatch";
    }
  });

  /* electrical-install editable fields: save locally + live 24hr toggle */
  m.addEventListener("change", function (e) {
    var t = e.target;
    if (!t || !t.classList || !t.classList.contains("js-install-input")) return;
    var key = t.getAttribute("data-key"); if (!key) return;
    var d = t.getAttribute("data-deal");
    if (t.type === "checkbox") jsSaveLocalField(d, key, t.checked);
    else jsSaveLocalField(d, key, t.value);
    if (t.classList.contains("js-24-toggle")) {
      var fld = t.closest ? t.closest(".js-trading") : null;
      if (fld) {
        var norm = fld.querySelector(".js-trading-normal");
        var o24 = fld.querySelector(".js-trading-24");
        if (norm) norm.hidden = t.checked;
        if (o24) o24.hidden = !t.checked;
      }
    }
  });
  m.addEventListener("input", function (e) {
    var t = e.target;
    if (!t || !t.classList || !t.classList.contains("js-install-input") || t.type === "checkbox") return;
    jsSaveLocalField(t.getAttribute("data-deal"), t.getAttribute("data-key"), t.value);
  });
}


/* ---------- /jobsheet/:dealId direct route (fast follow) ----------
   Supports a print/share deep link. Uses the hash so it works on the static
   host without server rewrites: e.g. .../#/jobsheet/458 . On load (and on hash
   change) it finds the loaded booking by deal id and opens its jobsheet. */
var _jsOpenPoll = null;
function jsOpenByDealId(dealId) {
  var want = String(dealId);
  function tryOpen() {
    var list = (STATE && STATE.bookings) || [];
    var hit = null;
    for (var i = 0; i < list.length; i++) {
      var b = list[i];
      // Either id. dealUrl() addresses the CRM by crmDealId while the board
      // keys on pipedriveDealId, so a link built from either must resolve.
      if (String(b.pipedriveDealId) === want || String(b.crmDealId || "") === want) { hit = b; break; }
    }
    if (hit) { renderJobSheet(hit); return true; }
    return false;
  }
  // Only one poller at a time. Two overlapping ones could each fire
  // renderJobSheet and replace a sheet the user had since opened by hand.
  if (_jsOpenPoll) { clearInterval(_jsOpenPoll); _jsOpenPoll = null; }
  if (tryOpen()) return;
  var tries = 0;
  _jsOpenPoll = setInterval(function () {
    tries++;
    if (tryOpen()) { clearInterval(_jsOpenPoll); _jsOpenPoll = null; return; }
    if (tries > 30) {
      clearInterval(_jsOpenPoll); _jsOpenPoll = null;
      // Giving up silently left the board sitting on the calendar with no
      // explanation for a link somebody had been sent.
      evToast("Job " + want + " is not on the board for this date range.", false);
    }
  }, 300);
}
function jsRouteFromHash() {
  var h = window.location.hash || "";
  /* `tabs` was declared with `var` inside the SECOND branch, so it hoisted to
     the top of the function as undefined and the staff branch threw
     "Cannot read properties of undefined (reading 'forEach')" on every load
     and every hashchange. One list, declared once, used by both. */
  var tabs = document.querySelectorAll(".tab");
  function markTab(view) {
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].classList.toggle("active", tabs[i].getAttribute("data-view") === view);
    }
  }
  if (/#\/(staff)/.test(h)) {
    STATE.view = "staff";
    markTab("staff");
    render();                 // the staff branch never repainted either
    return;
  }
  if (/#\/(fleet|rental-stock)/.test(h)) {
    STATE.view = "fleet";
    markTab("fleet");
    render();
    return;
  }
  /* A deal id is NOT always an integer. Deals created natively in Nexy carry
     a cuid (cmr4jnd9500038mrb2elus20m) and merged bookings are "grp:<id>", so
     \d+ matched neither and the documented share link was dead for every
     deal that did not come from the Pipedrive import. */
  var match = h.match(/#\/jobsheet\/(.+)$/);
  if (match) jsOpenByDealId(decodeURIComponent(match[1]));
}
window.addEventListener("hashchange", jsRouteFromHash);
window.addEventListener("load", function () { setTimeout(jsRouteFromHash, 400); });

})();


/* ============================================================
   PIPEDRIVE-UI SHELL ENHANCEMENTS (feature/pipedrive-ui)
   Decoupled, DOM-only helpers for the new app shell:
   - per-view header subtitle
   - live/sample/read-only database indicator in the header
   - jobsheet top summary strip
   No app state is touched; everything is defensive (try/catch).
   ============================================================ */
(function () {
  "use strict";
  var SUBTITLES = {
    month: "Generator hire bookings", fortnight: "Three-week dispatch view",
    week: "Weekly hire schedule", day: "Daily run sheet",
    list: "All current & upcoming hires", fleet: "Fleet control centre \u2014 assets, stock & service",
    missing: "Alerts & jobs needing attention", sync: "Nexy sync status", staff: "Staff resourcing & utilisation"
  };
  function setSubtitle(view) {
    try {
      var el = document.getElementById("appSubtitle");
      if (el && SUBTITLES[view]) el.textContent = SUBTITLES[view];
    } catch(e) {}
  }
  function setDbMode() {
    try {
      var badge = document.getElementById("appDbBadge");
      if (!badge) return;
      var isSample = window.CONFIG && CONFIG.sampleData;
      badge.textContent = isSample ? "⚠ Sample data" : "";
      badge.style.display = isSample ? "" : "none";
    } catch(e) {}
  }
  function initShell() {
    try { setSubtitle((window.STATE && STATE.view) || "month"); } catch(e) {}
    try { setDbMode(); } catch(e) {}
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initShell);
  } else { setTimeout(initShell, 0); }
  document.addEventListener("nexus:render", function() {
    try { setSubtitle(window.STATE && STATE.view); } catch(e) {}
  });
})();

/* ============================================================
   TABLET / iPad / ANDROID ORIENTATION ENHANCEMENTS  (nexus-tablet)
   Touch tablets & phones: default PORTRAIT to the List view and
   LANDSCAPE to the 2 Week (fortnight) view, until the user taps a
   view tab (then their choice is respected). Drives the app's own
   view tabs via their data-view buttons, so it needs NO access to
   the app's internal STATE (which is not exposed on window).
   Office-screen (data-mode="tv") is left alone. No-op on desktop.
   ============================================================ */
(function () {
  var PORTRAIT_DEFAULT_VIEW  = "list";
  var LANDSCAPE_DEFAULT_VIEW = "fortnight";

  function isTouchTablet() {
    var coarse = window.matchMedia && window.matchMedia("(any-pointer: coarse)").matches;
    var touch  = (navigator.maxTouchPoints || 0) > 0 || "ontouchstart" in window;
    return !!(coarse || touch);
  }
  function isPortrait() {
    if (window.matchMedia) {
      if (window.matchMedia("(orientation: portrait)").matches) return true;
      if (window.matchMedia("(orientation: landscape)").matches) return false;
    }
    return window.innerHeight >= window.innerWidth;
  }
  function isTv() {
    return !!(document.body && document.body.getAttribute("data-mode") === "tv");
  }
  function tabFor(view) { return document.querySelector('.tab[data-view="' + view + '"]'); }
  function currentView() {
    var a = document.querySelector('.tab.active[data-view]');
    return a ? a.getAttribute("data-view") : null;
  }

  var programmatic = false;
  function setView(view) {
    var el = tabFor(view);
    if (!el) return;
    programmatic = true;
    try { el.click(); } finally { programmatic = false; }
  }

  // Respect a deliberate choice: once the user really taps a view tab, stop auto-switching.
  var userPicked = false;
  document.addEventListener("click", function (e) {
    if (programmatic) return;
    var t = e.target && e.target.closest && e.target.closest('.tab[data-view]');
    if (t) userPicked = true;
  }, true);

  function applyOrientationDefault() {
    if (userPicked || isTv() || !isTouchTablet()) return;
    if (!currentView()) return;            // app hasn't rendered its tabs yet
    var want = isPortrait() ? PORTRAIT_DEFAULT_VIEW : LANDSCAPE_DEFAULT_VIEW;
    if (currentView() !== want) setView(want);
  }

  var timer = null;
  function onOrientationChange() {
    clearTimeout(timer);
    timer = setTimeout(applyOrientationDefault, 180);
  }
  window.addEventListener("resize", onOrientationChange);
  window.addEventListener("orientationchange", onOrientationChange);
  if (window.matchMedia) {
    try { window.matchMedia("(orientation: portrait)").addEventListener("change", onOrientationChange); } catch (e) {}
  }

  // Apply once the app has rendered its view tabs (poll briefly after load).
  function boot(tries) {
    if (currentView()) { applyOrientationDefault(); return; }
    if ((tries || 0) < 40) setTimeout(function () { boot((tries || 0) + 1); }, 120);
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () { boot(0); });
  } else { boot(0); }
})();
