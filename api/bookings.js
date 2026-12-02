/*
 * api/bookings.js (Vercel Serverless Function, repo-root /api)
 * READ-ONLY live booking feed for the front-end.
 *
 * Source of truth: the Nexy CRM "Hire Operations" calendar feed
 * (GET {HIRE_FEED_URL}) which returns WON hire-pipeline deals already shaped as
 * bookings. This app fetches that feed server-side and passes the bookings
 * through - Pipedrive has been retired as the data source.
 *
 * No database for bookings: fetched per request with a short in-memory cache per
 * warm lambda. On error, responds 200 with an empty list + error note so the
 * board falls back to sample data instead of hard-failing.
 */
const HIRE_FEED_URL = (process.env.HIRE_FEED_URL || 'https://nexus-crm-gilt.vercel.app/api/hire/calendar').replace(/\/+$/, '');
const HIRE_FEED_TOKEN = process.env.HIRE_FEED_TOKEN || '';
const CACHE_MS = (parseInt(process.env.BOOKINGS_CACHE_SECONDS, 10) || 60) * 1000;
let CACHE = { at: 0, bookings: null };

async function fetchBookings() {
  const url = HIRE_FEED_URL + (HIRE_FEED_TOKEN ? ('?token=' + encodeURIComponent(HIRE_FEED_TOKEN)) : '');
  const res = await fetch(url, {
    headers: HIRE_FEED_TOKEN ? { Authorization: 'Bearer ' + HIRE_FEED_TOKEN } : {},
  });
  if (!res.ok) throw new Error('Hire feed ' + res.status + ' ' + res.statusText);
  const json = await res.json();
  if (!json || json.ok === false) throw new Error((json && json.error) || 'Hire feed returned an error');
  return Array.isArray(json.bookings) ? json.bookings : [];
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); res.status(405).json({ ok: false, error: 'Method not allowed' }); return; }

  const force = req.query && (req.query.refresh === '1' || req.query.refresh === 'true');
  const now = Date.now();
  if (!force && CACHE.bookings && (now - CACHE.at) < CACHE_MS) {
    res.setHeader('X-Cache', 'HIT');
    res.status(200).json({ ok: true, cached: true, count: CACHE.bookings.length, bookings: CACHE.bookings });
    return;
  }

  try {
    const full = await fetchBookings();
    /* Lines deleted on a jobsheet come off the booking before anything reads
       it: what the board draws, and the date sync below that seats each
       allocation in a line. Read-only, and never fails the feed (see
       lib/removed-lines.js). */
    try { await require('../lib/removed-lines').applyTo(full); }
    catch (e0) { console.warn('[api/bookings] deleted lines not applied:', e0.message); }
    /* Each deal's cross-hires come with their cost (the mend below compares
       it with the board's); this feed is public, so the cost stops here. */
    const bookings = require('../lib/cross-hire-sync').publicBookings(full);
    CACHE = { at: now, bookings: bookings };
    /* AWAITED, not fire-and-forget.
       These are two bulk WRITES - one rewrites hire_start/hire_end on every
       live allocation, one flips allocations to 'released' - kicked off from a
       public unauthenticated GET and then abandoned. On Vercel the lambda can
       be frozen or reclaimed the moment res.json() returns, so the work could
       be killed part-way through; and with no transaction support in lib/db,
       part-way means half the rows moved and half not. Awaiting costs one
       cache miss a minute and makes the writes either happen or not. */
    try {
      const db = require('../lib/db');
      if (db.isConfigured()) {
        const store = require('../lib/store-fleet');
        /* Cross-hires made in Nexy that a push missed: put right first, so
           the date sync below sees them. Its own try: a mend that fails
           must not stop the date sync. */
        try {
          const mend = await require('../lib/cross-hire-sync').mendFromFeed(full);
          const d = mend && mend.done;
          if (d && (d.unlinked + d.released + d.updated + d.linked + d.created + d.pushed + d.failed)) console.log('[api/bookings] cross-hire mend ' + JSON.stringify(d));
        } catch (e3) {
          console.warn('[api/bookings] cross-hire mend skipped:', e3.message);
        }
        const moved = await store.syncAllocationDates(full);
        if (moved) console.log('[api/bookings] re-synced hire dates on ' + moved + ' allocation(s)');
        const released = await store.releaseOrphanAllocations(full);
        if (released) console.log('[api/bookings] auto-released ' + released + ' orphaned allocation(s)');
        /* A job told its unit clashed with a hire in Nexy keeps that flag
           until someone looks again. Look again here, so a return made in
           Nexy (the deal page, the QR sticker) clears it as well as one made
           on the Off Hire page. Its own try, and only ever a handful of rows. */
        try {
          const re = await require('../lib/nexy-returns').recheckNexyConflicts();
          if (re.cleared) console.log('[api/bookings] cleared ' + re.cleared + ' Nexy conflict(s) that no longer apply');
        } catch (e4) {
          console.warn('[api/bookings] Nexy conflict re-check skipped:', e4.message);
        }
      }
    } catch (e2) {
      // Never fail the read because the reconciliation failed - the board
      // showing today's jobs matters more than the tidy-up.
      console.warn('[api/bookings] allocation reconciliation skipped:', e2.message);
    }
    res.setHeader('X-Cache', 'MISS');
    res.status(200).json({ ok: true, cached: false, count: bookings.length, bookings: bookings });
  } catch (e) {
    console.error('[api/bookings] failed:', e.message);
    if (CACHE.bookings) {
      res.status(200).json({ ok: true, cached: true, stale: true, error: e.message, count: CACHE.bookings.length, bookings: CACHE.bookings });
    } else {
      res.status(200).json({ ok: false, error: e.message, bookings: [] });
    }
  }
};
