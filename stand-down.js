/*
 * stand-down.js
 * A hire that is on site and not working.
 *
 * Nexy records a stand down against the job (the "Stand down" card on the deal
 * page) and sends it in the bookings feed as plain dates:
 *
 *     standDowns: [{ start: "2026-12-24", end: "2027-01-10", restart: "2027-01-11" }]
 *
 * start to end are the stood down days, both inclusive; restart is the day hire
 * recommences. The rate, the reason and the invoice stay in Nexy: this board
 * passes its bookings on without a sign-in (/api/bookings), and the yard only
 * needs to know the set is still on site, is not to be collected, and when it
 * goes back on hire.
 *
 * A stood down set is NOT free. It stays allocated to its job and never shows
 * as available, so nothing here touches availability or allocation.
 *
 * Everything in this file is pure (dates in, words and spans out), so the same
 * code runs in the browser (a plain <script>) and in the tests (require()).
 * Days are civil days as "YYYY-MM-DD" and are worked in UTC so a device's own
 * clock or daylight saving can never move a day.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.NexusStandDown = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var DAY_MS = 86400000;
  var WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  var MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  function utc(ymd) { return Date.parse(ymd + "T00:00:00Z"); }

  /** A real civil day written YYYY-MM-DD ("2026-02-30" is not one). */
  function isDay(v) {
    if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    var t = utc(v);
    return !isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
  }

  function addDays(ymd, n) { return new Date(utc(ymd) + n * DAY_MS).toISOString().slice(0, 10); }
  function daysFrom(a, b) { return Math.round((utc(b) - utc(a)) / DAY_MS); }

  /** "Mon 11 Jan": the same on every device, whatever its locale. */
  function shortDay(ymd) {
    if (!isDay(ymd)) return "";
    var d = new Date(utc(ymd));
    return WD[d.getUTCDay()] + " " + d.getUTCDate() + " " + MON[d.getUTCMonth()];
  }

  /** One booking's own windows, checked and oldest first. Anything that is not a real window is dropped. */
  function own(b) {
    var out = [];
    ((b && b.standDowns) || []).forEach(function (w) {
      if (!w || !isDay(w.start) || !isDay(w.end) || w.end < w.start) return;
      out.push({ start: w.start, end: w.end, restart: isDay(w.restart) && w.restart > w.end ? w.restart : addDays(w.end, 1) });
    });
    return out.sort(function (a, z) { return a.start < z.start ? -1 : a.start > z.start ? 1 : 0; });
  }

  /**
   * Every window on a row of the board. A row that is several jobs drawn as one
   * (a merge group) carries its members' windows; the same window on two
   * members is drawn once.
   */
  function windowsOf(b) {
    if (!b) return [];
    if (!b.isGroup || !Array.isArray(b.members)) return own(b);
    var seen = {}, out = [];
    b.members.forEach(function (m) {
      own(m).forEach(function (w) {
        var k = w.start + "|" + w.end;
        if (seen[k]) return;
        seen[k] = true;
        out.push(w);
      });
    });
    return out.sort(function (a, z) { return a.start < z.start ? -1 : a.start > z.start ? 1 : 0; });
  }

  /** The window a day falls in, or null. */
  function on(b, day) {
    if (!isDay(day)) return null;
    var ws = windowsOf(b);
    for (var i = 0; i < ws.length; i++) if (ws[i].start <= day && day <= ws[i].end) return ws[i];
    return null;
  }

  /** The next window that has not started yet, or null. */
  function next(b, day) {
    if (!isDay(day)) return null;
    var ws = windowsOf(b);
    for (var i = 0; i < ws.length; i++) if (ws[i].start > day) return ws[i];
    return null;
  }

  /** On a merged row: is every job in it stood down that day, or only some? */
  function partOnly(b, day) {
    if (!b || !b.isGroup || !Array.isArray(b.members) || !b.members.length) return false;
    var n = b.members.filter(function (m) { return !!on(m, day); }).length;
    return n > 0 && n < b.members.length;
  }

  /**
   * The few words a row, a card or a chip carries.
   *   stood down today  -> "Stood down until Mon 11 Jan"   (the day hire restarts)
   *   one coming up     -> "Stand down from Thu 24 Dec"
   *   neither           -> ""
   */
  function label(b, today) {
    var now = on(b, today);
    if (now) return (partOnly(b, today) ? "Part stood down until " : "Stood down until ") + shortDay(now.restart);
    var nx = next(b, today);
    return nx ? "Stand down from " + shortDay(nx.start) : "";
  }

  /** A window in full: "Stood down Thu 24 Dec to Sun 10 Jan, back on hire Mon 11 Jan". */
  function line(w) {
    if (!w) return "";
    var days = w.start === w.end ? shortDay(w.start) : shortDay(w.start) + " to " + shortDay(w.end);
    return "Stood down " + days + ", back on hire " + shortDay(w.restart);
  }

  /** Every window that is running or still to come, one a line, for a hover and a screen reader. */
  function linesFrom(b, today) {
    return windowsOf(b)
      .filter(function (w) { return !isDay(today) || w.end >= today; })
      .map(line);
  }

  /**
   * The parts of a row's windows that fall inside a run of days on screen
   * (both ends inclusive). col is the day's place in the run, counted from 0;
   * days is how many day columns it covers; cutLeft and cutRight say the
   * window carries on past that edge.
   */
  function spansIn(b, from, to) {
    if (!isDay(from) || !isDay(to) || to < from) return [];
    var out = [];
    windowsOf(b).forEach(function (w) {
      if (w.end < from || w.start > to) return;
      var s = w.start < from ? from : w.start;
      var e = w.end > to ? to : w.end;
      out.push({
        start: s, end: e, col: daysFrom(from, s), days: daysFrom(s, e) + 1,
        cutLeft: w.start < from, cutRight: w.end > to, window: w
      });
    });
    return out;
  }

  return {
    isDay: isDay, addDays: addDays, daysFrom: daysFrom, shortDay: shortDay,
    windowsOf: windowsOf, on: on, next: next, partOnly: partOnly,
    label: label, line: line, linesFrom: linesFrom, spansIn: spansIn
  };
});
