/*
 * lib/removed-lines.js: lines deleted on a jobsheet, applied on the server.
 *
 * Justin, 3 Dec 2026: "Enable a line item to be deleted, ie: Generator
 * 20 kVA #2, Tue 1 Dec to Mon 7 Dec, 7 days".
 *
 * A deletion is one signed row in acknowledged_warnings (who, when, the words
 * on the line) whose key starts "line-removed:". The rule for what a deletion
 * does to a booking is pure and shared with the screens: resourcing-status.js
 * applyRemovedLines(). This file only fetches the rows and hands them over,
 * so that everything the SERVER works out from a booking counts the same
 * lines the jobsheet shows:
 *
 *   - /api/bookings: the feed the board draws, and the hire-date sync that
 *     seats each allocation in a line;
 *   - lib/feed.js getBookings: Claude's review of a job (Job Control), which
 *     must not propose a machine for a line somebody deleted.
 *
 * Nothing is written here and nothing in Nexy is touched. If the rows cannot
 * be read (no database, the table not made yet, a slow query) the bookings
 * are left exactly as they arrived: a deleted line showing again for a
 * minute is a smaller fault than the board not loading.
 */
"use strict";

const db = require("./db");
const RS = require("../resourcing-status");

/* Every deletion on record, by deal id. Null when they could not be read. */
async function load() {
  if (!db || typeof db.isConfigured !== "function" || !db.isConfigured() || typeof db.query !== "function") return null;
  try {
    const rows = await db.query(
      "SELECT deal_id, warning_key, warning_text, acknowledged_by, acknowledged_at " +
      "FROM acknowledged_warnings WHERE warning_key LIKE $1", [RS.REMOVED_PREFIX + "%"]);
    const by = {};
    (rows || []).forEach(function (r) {
      const k = String(r.deal_id);
      (by[k] = by[k] || []).push(r);
    });
    return by;
  } catch (e) {
    /* 42P01: the table is made by /api/acknowledgements on its first use, so
       a database nobody has signed anything on has none. That is "no
       deletions", not a fault worth a log line every minute. */
    if (!(e && (e.code === "42P01" || /acknowledged_warnings.*does not exist/i.test(e.message || "")))) {
      console.warn("[lib/removed-lines] deletions not read:", e && e.message);
      return null;
    }
    return {};
  }
}

/* Apply the deletions on record to every booking, in place. Returns the same
   list. `by` is load()'s answer, for a caller that has already read it. */
async function applyTo(bookings, by) {
  if (!Array.isArray(bookings) || !bookings.length) return bookings;
  if (by === undefined) by = await load();
  if (!by) return bookings;                 /* could not be read: leave them be */
  bookings.forEach(function (b) {
    if (!b || b.kind === "event") return;
    const rows = (by[String(b.pipedriveDealId)] || []).concat(
      b.crmDealId != null && String(b.crmDealId) !== String(b.pipedriveDealId) ? (by[String(b.crmDealId)] || []) : []);
    try { RS.applyRemovedLines(b, rows); }
    catch (e) { console.warn("[lib/removed-lines] not applied to " + (b.jobNumber || b.pipedriveDealId) + ":", e && e.message); }
  });
  return bookings;
}

module.exports = { load, applyTo };
