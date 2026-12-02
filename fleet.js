/*
 * fleet.js - Nexus Fleet control centre + jobsheet resourcing.
 *
 * The #/fleet route is the operational source of truth for hire fleet: staff
 * add / edit / retire / delete assets and stock directly from the screen
 * (CRUD-first; CSV import is a secondary bulk tool, not the main workflow).
 *
 * Provides:
 *   - Fleet control centre page (dashboard cards, category tabs, search +
 *     filters, date-range availability, table/card lists, detail drawer,
 *     add/edit/retire/delete forms, engine-hours + service records)
 *   - the resourcing section used by the dispatch jobsheet, exposed on
 *     window.NexusFleet for app.js
 *
 * Reads are public; writes send the admin token the user pastes once (kept in
 * sessionStorage, never committed, never logged). If the API reports
 * dbConfigured:false the UI shows a clear "database not configured" panel
 * instead of any fake saved state.
 */
(function () {
  "use strict";

  var CFG = window.NEXUS_CONFIG || {};
  var API = (CFG.apiBase || "/api").replace(/\/$/, "");
  var TOKEN_KEY = "nexusFleetAdminToken";
  /* Who Nexy's Auto On-Hire records its assumed departures as (hours out from
     the unit's last return, fuel out full). Must match AUTO_ONHIRE_BY in the
     CRM's src/lib/hire/auto-onhire-rules.ts. */
  var AUTO_ONHIRE_BY = "Auto On-Hire";

  /* ---------- admin token (write auth) ---------- */
  function getToken() { try { return localStorage.getItem(TOKEN_KEY) || ""; } catch (e) { return ""; } }
  function setToken(t) { try { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); } catch (e) {} }
  function hasToken() { return !!getToken(); }
  function ensureToken() {
    if (hasToken()) return true;
    var t = window.prompt("Enter the Fleet admin token to make changes.\n(Stored only in this browser; never committed.)");
    if (t && t.trim()) { setToken(t.trim()); return true; }
    return false;
  }

  /* ---------- fetch helpers ---------- */
  function authHeaders() {
    var h = { "Content-Type": "application/json" };
    var t = getToken();
    if (t) h["x-fleet-admin-token"] = t;
    return h;
  }
  function apiGet(path) {
    return fetch(API + path, { headers: { "Accept": "application/json" } })
      .then(function (r) { return r.json().then(function (j) { return { status: r.status, body: j }; }); });
  }
  /* A read that carries the admin token when this browser has one. Used for
     the jobsheet: a cross-hire's cost price is only sent to a staff browser
     (lib/store-fleet.js withoutCost), never to the public read. */
  function apiGetAuthed(path) {
    var h = { "Accept": "application/json" };
    var t = getToken();
    if (t) h["x-fleet-admin-token"] = t;
    return fetch(API + path, { headers: h })
      .then(function (r) { return r.json().then(function (j) { return { status: r.status, body: j }; }); });
  }
  function apiSend(method, path, body) {
    return fetch(API + path, { method: method, headers: authHeaders(), body: body != null ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().then(function (j) { return { status: r.status, body: j }; }); });
  }

  /* ---------- helpers ---------- */
  function esc(s) {
    if (s == null) return "";
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function num(v) { return (v == null || v === "") ? null : Number(v); }
  function dash(v) { return (v == null || v === "") ? "&mdash;" : esc(v); }
  /* display-only: "200kVA" -> "200 kVA", "95mm x 25Mt" -> "95 mm x 25 m" (does NOT change the
     requirement label used for stock matching) */
/* The LOCAL calendar date, as YYYY-MM-DD.
 *
 * `new Date().toISOString().slice(0,10)` is the UTC date. Melbourne is
 * UTC+10/+11, so local midnight is 14:00 (13:00 in daylight saving) of the
 * PREVIOUS day in UTC - and every "today" built that way was a day early until
 * 10 or 11am local. Deterministic, not flaky, and the cutover moves with
 * daylight saving, which is what made it look random. */
  function ymdLocal(d) {
    var x = d ? new Date(d) : new Date();
    if (isNaN(x.getTime())) return "";
    var p = function (n) { return String(n).padStart(2, "0"); };
    return x.getFullYear() + "-" + p(x.getMonth() + 1) + "-" + p(x.getDate());
  }

  function fmtItem(s) {
    return s ? String(s).replace(/(\d)\s*kva/ig, "$1 kVA").replace(/(\d)\s*mm/ig, "$1 mm").replace(/(\d)\s*mt\b/ig, "$1 m") : s;
  }
function fmtDate(v) { if (v == null || v === "") return "\u2014"; var d = new Date(v); if (isNaN(d.getTime())) return esc(String(v).slice(0, 10)); var mo = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"]; return d.getUTCDate() + " " + mo[d.getUTCMonth()] + " " + d.getUTCFullYear(); }

  var STATUS_LABELS = {
    available: "Available", allocated: "Allocated", on_hire: "On hire",
    service_due: "Service due", in_service: "In service", unavailable: "Unavailable", retired: "Retired"
  };
  function statusPill(status) {
    var key = (status || "").toLowerCase();
    var label = STATUS_LABELS[key] || status || "Unknown";
    return '<span class="fleet-pill fp-' + esc(key) + '">' + esc(label) + "</span>";
  }
  function svcPill(service) {
    if (!service) return "";
    if (service.state === "overdue") {
      var over = Math.abs(Number(service.hoursUntilDue) || 0);
      return '<span class="fleet-pill fp-overdue" title="Overdue for service' + (over ? " by " + esc(over) + " h" : "") + '. A warning only: it can still go out.">Service overdue' + (over ? " " + esc(over) + "h" : "") + "</span>";
    }
    if (service.state === "due_soon") return '<span class="fleet-pill fp-service_due">Service in ' + esc(service.hoursUntilDue) + "h</span>";
    return "";
  }
  /* "#351 is overdue for service by 235 h." The same words the server sends
     back from an allocation (lib/resourcing.js serviceWarning) and Job Control
     uses for its check, so one fact reads one way wherever it is said. */
  function svcWarnText(fleet, service) {
    if (!service || service.state !== "overdue") return "";
    var f = String(fleet == null ? "" : fleet).replace(/^#+/, "").trim();
    var over = Math.abs(Number(service.hoursUntilDue) || 0);
    return (f ? "#" + f : "This generator") + " is overdue for service" + (over ? " by " + over + " h" : "") + ".";
  }

  /* ---------- category tabs ---------- */
  /* Each tab maps to one or more category values; "generators" + "retired" +
   * "alerts" are special. Non-serialised categories share the stock list. */
  var TABS = [
    { key: "generators", label: "Generators", kind: "asset" },
        { key: "cable", label: "Cable & leads", kind: "stock", cats: ["Cable", "Leads", "Cable & leads"] },
    { key: "protection", label: "Cable protection", kind: "stock", cats: ["Cable protection", "Cable Ramp", "Ramp"] },
    { key: "distribution", label: "Distribution / ATS / switchgear", kind: "stock", cats: ["Distribution", "ATS", "Switchgear"] },
    { key: "fuel", label: "Fuel tanks", kind: "stock", cats: ["Fuel tank", "Fuel"] },
    { key: "accessories", label: "Accessories", kind: "stock", cats: ["Accessory", "Accessories"], other: true },
    { key: "retired", label: "Retired assets", kind: "retired" },
    { key: "alerts", label: "Alerts", kind: "alerts" }
  ];

  /* ---------- shared state ---------- */
  var STATE = { assets: [], stock: [], alerts: [], dbConfigured: null, writesEnabled: false,
    filters: {}, tab: "generators", range: { start: "", end: "" }, loading: false };

  /* ---------- data loading ---------- */
  function loadAll() {
    STATE.loading = true;
    return Promise.all([apiGet("/assets?status="), apiGet("/stock"), apiGet("/alerts")]).then(function (res) {
      var a = res[0].body, s = res[1].body, al = res[2].body;
      STATE.dbConfigured = a.dbConfigured !== false;
      STATE.writesEnabled = !!a.writesEnabled;
      STATE.assets = (a.assets || []).map(function (x) {
        if (x && x.fleet_number != null) x.fleet_number = String(x.fleet_number).replace(/^#+\s*/, "").trim();
        return x;
      });
      STATE.stock = s.stock || [];
      STATE.alerts = al.alerts || [];
      STATE.loading = false;
      return STATE;
    }).catch(function (e) {
      STATE.loading = false; STATE.dbConfigured = false; STATE.loadError = e.message;
      return STATE;
    });
  }

  function activeAssets() { return STATE.assets.filter(function (a) { return (a.status || "").toLowerCase() !== "retired"; }); }
  function retiredAssets() { return STATE.assets.filter(function (a) { return (a.status || "").toLowerCase() === "retired"; }); }
  function activeStock() { return STATE.stock.filter(function (s) { return (s.status || "").toLowerCase() !== "retired"; }); }

  /* ---------- dashboard summary cards ---------- */
  function summarise() {
    var gens = activeAssets();
    var available = 0, onHire = 0, dueSoon = 0, overdue = 0;
    gens.forEach(function (a) {
      var st = (a.status || "").toLowerCase();
      if (st === "available") available++;
      if (st === "allocated" || st === "on_hire") onHire++;
      var svc = a.service || {};
      if (svc.state === "due_soon") dueSoon++;
      if (svc.state === "overdue") overdue++;
    });
    var shortages = STATE.alerts.filter(function (x) { return x.alert_type === "stock_shortage"; }).length;
    var crossHire = STATE.alerts.filter(function (x) { return x.alert_type === "cross_hire_required"; }).length;
    var conflicts = STATE.alerts.filter(function (x) { return x.alert_type === "conflict"; }).length;
    return { total: gens.length, available: available, onHire: onHire, dueSoon: dueSoon, overdue: overdue,
      shortages: shortages, crossHire: crossHire, conflicts: conflicts };
  }
  function cardsHtml() {
    var s = summarise();
    function card(label, value, cls) {
      return '<div class="fleet-stat ' + (cls || "") + '"><div class="fs-num">' + value + '</div><div class="fs-lbl">' + esc(label) + "</div></div>";
    }
    return '<div class="fleet-stats">' +
      card("Total generators", s.total) +
      card("Available", s.available, "ok") +
      card("Allocated / on hire", s.onHire) +
      card("Service due soon", s.dueSoon, s.dueSoon ? "warn" : "") +
      card("Service overdue", s.overdue, s.overdue ? "crit" : "") +
      card("Stock shortages", s.shortages, s.shortages ? "warn" : "") +
      card("Cross-hire required", s.crossHire, s.crossHire ? "warn" : "") +
      card("Conflicts", s.conflicts, s.conflicts ? "crit" : "") +
      "</div>";
  }

  /* ---------- filters (generators) ---------- */
  function applyAssetFilters(list) {
    var f = STATE.filters;
    return list.filter(function (a) {
      if (f.size && String(a.generator_size_kva) !== String(f.size)) return false;
      if (f.status && (a.status || "").toLowerCase() !== f.status) return false;
      if (f.serviceDue && !(a.service && (a.service.state === "due_soon" || a.service.state === "overdue"))) return false;
      if (f.availableOnly && (a.status || "").toLowerCase() !== "available") return false;
      if (f.search) {
        var hay = [a.fleet_number, a.asset_name, a.make, a.model, a.serial_number, a.generator_size_kva, a.location, a.notes].join(" ").toLowerCase();
        if (hay.indexOf(f.search.toLowerCase()) === -1) return false;
      }
      return true;
    });
  }
  function applyStockFilters(list) {
    var f = STATE.filters;
    return list.filter(function (s) {
      if (f.search) {
        var hay = [s.item_name, s.category, s.description, s.location, s.notes].join(" ").toLowerCase();
        if (hay.indexOf(f.search.toLowerCase()) === -1) return false;
      }
      return true;
    });
  }

  /* ---------- generator table ---------- */
  function assetRow(a) {
    var svc = a.service || {};
    var until = svc.hoursUntilDue != null ? svc.hoursUntilDue : "";
    return '<tr class="fleet-row" data-asset="' + esc(a.asset_id) + '">' +
      '<td data-label="Fleet #" class="cell-strong">#' + esc(a.fleet_number) + "</td>" +
      '<td data-label="Asset">' + esc(a.asset_name) + "</td>" +
      '<td data-label="kVA">' + (a.generator_size_kva != null ? esc(a.generator_size_kva) + " kVA" : "&mdash;") + "</td>" +
      '<td data-label="Make/Model">' + dash(a.make) + (a.model ? " " + esc(a.model) : "") + "</td>" +
      '<td data-label="Status">' + statusPill(a.status) + " " + svcPill(svc) + "</td>" +
      '<td data-label="Engine hrs">' + dash(a.current_engine_hours) + "</td>" +
      '<td data-label="Last service">' + dash(a.last_service_hours) + "</td>" +
      '<td data-label="Next due">' + dash(svc.nextServiceDueHours) + "</td>" +
      '<td data-label="Hrs to service">' + (until !== "" ? esc(until) : "&mdash;") + "</td>" +
      '<td data-label="Location">' + dash(a.location) + "</td>" +
      '<td data-label="Actions" class="fleet-actions">' +
        '<button class="fleet-btn xs" data-act="view" data-asset="' + esc(a.asset_id) + '">View</button>' +
        '<button class="fleet-btn xs" data-act="edit-asset" data-asset="' + esc(a.asset_id) + '">Edit</button>' +
        '<button class="fleet-btn xs" data-act="hours" data-asset="' + esc(a.asset_id) + '">Hours</button>' +
        '<button class="fleet-btn xs" data-act="service" data-asset="' + esc(a.asset_id) + '">Service</button>' +
        '<button class="fleet-btn xs warn" data-act="retire-asset" data-asset="' + esc(a.asset_id) + '">Retire</button>' +
      "</td></tr>";
  }
  function assetsTableHtml(list) {
    if (!list.length) return '<p class="fleet-empty">No generators match the current filters.</p>';
    var head = "<thead><tr>" +
      ["Fleet #", "Asset", "kVA", "Make/Model", "Status", "Engine hrs", "Last service", "Next due", "Hrs to service", "Location", "Actions"]
        .map(function (h) { return "<th>" + h + "</th>"; }).join("") + "</tr></thead>";
    return '<table class="fleet-table stackable">' + head + "<tbody>" + list.map(assetRow).join("") + "</tbody></table>";
  }

  /* ---------- stock table ---------- */
  function stockRow(s) {
    /* Real figures from the server now (store.listStockWithAllocated).
       _allocated was assigned NOWHERE in this repo, so this read `|| 0` every
       time: every item showed "Allocated 0, Available = total", the
       fleet-short warning could never fire, and the number a yard person reads
       to answer "how many 95mm sets are free this week" was always just the
       number we own. If the server ever omits them, show an em dash rather
       than a confident zero. */
    var hasFigures = s._allocated != null;
    var allocated = hasFigures ? Number(s._allocated) : null;
    var available = hasFigures
      ? (s._available != null ? Number(s._available) : (Number(s.total_quantity) || 0) - allocated)
      : null;
    var shortCls = (available != null && available < 0) ? ' class="fleet-short"' : "";
    return '<tr class="fleet-row" data-stock="' + esc(s.stock_item_id) + '">' +
      '<td data-label="Item" class="cell-strong">' + esc(s.item_name) + "</td>" +
      '<td data-label="Category">' + dash(s.category) + "</td>" +
      '<td data-label="Total">' + esc(s.total_quantity) + " " + esc(s.unit || "") + "</td>" +
      '<td data-label="Allocated">' + (allocated == null ? "&mdash;" : esc(allocated)) + "</td>" +
      '<td data-label="Available"' + shortCls + ">" + (available == null ? "&mdash;" : esc(available)) + "</td>" +
      '<td data-label="Status">' + statusPill(s.status) + "</td>" +
      '<td data-label="Location">' + dash(s.location) + "</td>" +
      '<td data-label="Actions" class="fleet-actions">' +
        '<button class="fleet-btn xs" data-act="view-stock" data-stock="' + esc(s.stock_item_id) + '">View</button>' +
        '<button class="fleet-btn xs" data-act="edit-stock" data-stock="' + esc(s.stock_item_id) + '">Edit</button>' +
        '<button class="fleet-btn xs warn" data-act="retire-stock" data-stock="' + esc(s.stock_item_id) + '">Retire</button>' +
      "</td></tr>";
  }
  function stockTableHtml(list) {
    if (!list.length) return '<p class="fleet-empty">No stock items in this category yet.</p>';
    var head = "<thead><tr>" +
      ["Item", "Category", "Total", "Allocated", "Available", "Status", "Location", "Actions"].map(function (h) { return "<th>" + h + "</th>"; }).join("") + "</tr></thead>";
    return '<table class="fleet-table stackable">' + head + "<tbody>" + list.map(stockRow).join("") + "</tbody></table>";
  }

  /* Which stock items belong to the active tab. "other" tab catches anything
   * not claimed by a named tab. */
  function stockForTab(tab) {
    var named = {};
    TABS.forEach(function (t) { if (t.cats) t.cats.forEach(function (c) { named[c.toLowerCase()] = true; }); });
    return activeStock().filter(function (s) {
      var cat = (s.category || "").toLowerCase();
      if (tab.other) return !named[cat];
      return (tab.cats || []).some(function (c) { return c.toLowerCase() === cat; });
    });
  }

  /* ---------- retired + alerts tab content ---------- */
  function retiredHtml() {
    var list = retiredAssets();
    if (!list.length) return '<p class="fleet-empty">No retired assets.</p>';
    var rows = list.map(function (a) {
      return '<tr class="fleet-row"><td data-label="Fleet #" class="cell-strong">#' + esc(a.fleet_number) + "</td>" +
        '<td data-label="Asset">' + esc(a.asset_name) + "</td>" +
        '<td data-label="kVA">' + (a.generator_size_kva != null ? esc(a.generator_size_kva) + " kVA" : "&mdash;") + "</td>" +
        '<td data-label="Engine hrs">' + dash(a.current_engine_hours) + "</td>" +
        '<td data-label="Actions" class="fleet-actions">' +
          '<button class="fleet-btn xs" data-act="view" data-asset="' + esc(a.asset_id) + '">View</button>' +
          '<button class="fleet-btn xs" data-act="reactivate-asset" data-asset="' + esc(a.asset_id) + '">Reactivate</button>' +
          '<button class="fleet-btn xs warn" data-act="delete-asset" data-asset="' + esc(a.asset_id) + '">Delete</button>' +
        "</td></tr>";
    }).join("");
    var head = "<thead><tr>" + ["Fleet #", "Asset", "kVA", "Engine hrs", "Actions"].map(function (h) { return "<th>" + h + "</th>"; }).join("") + "</tr></thead>";
    return '<table class="fleet-table stackable">' + head + "<tbody>" + rows + "</tbody></table>";
  }
  function alertsHtml() {
    if (!STATE.alerts.length) return '<p class="fleet-empty">No open alerts. Fleet is clear.</p>';
    var rows = STATE.alerts.map(function (al) {
      var cls = al.severity === "critical" ? "fleet-alert-crit" : "fleet-alert-warn";
      return '<li class="' + cls + '"><span class="al-type">' + esc((al.alert_type || "").replace(/_/g, " ")) + "</span> " + esc(al.message || "") + "</li>";
    }).join("");
    return '<ul class="fleet-alert-list">' + rows + "</ul>";
  }

  /* ---------- db-not-configured panel ---------- */
  function notConfiguredHtml() {
    return '<div class="fleet-warning-panel">' +
      "<h3>Fleet database not configured</h3>" +
      "<p>The Fleet control centre needs a Neon Postgres database. Set <code>DATABASE_URL</code> " +
      "(and <code>FLEET_ADMIN_TOKEN</code> for write actions) in the Vercel project, then run the migration. " +
      "See the README &ldquo;Database setup&rdquo; section.</p>" +
      "<p class=\"subtle\">The calendar and dispatch jobsheet keep working without it. No fleet data is shown until the database is connected &mdash; nothing here is faked.</p>" +
      "</div>";
  }

  /* ---------- tabs + filters bars ---------- */
  function tabsHtml() {
    return '<div class="fleet-tabs" role="tablist">' + TABS.map(function (t) {
      var count = "";
      if (t.kind === "asset") count = " (" + activeAssets().length + ")";
      else if (t.kind === "retired") count = " (" + retiredAssets().length + ")";
      else if (t.kind === "alerts") count = STATE.alerts.length ? " (" + STATE.alerts.length + ")" : "";
      else if (t.kind === "stock") count = " (" + stockForTab(t).length + ")";
      return '<button class="fleet-tab' + (STATE.tab === t.key ? " active" : "") + '" data-tab="' + t.key + '">' + esc(t.label) + count + "</button>";
    }).join("") + "</div>";
  }
  function generatorFiltersHtml() {
    var sizes = {};
    activeAssets().forEach(function (a) { if (a.generator_size_kva != null) sizes[a.generator_size_kva] = true; });
    var sizeOpts = Object.keys(sizes).sort(function (x, y) { return x - y; })
      .map(function (s) { return '<option value="' + esc(s) + '">' + esc(s) + " kVA</option>"; }).join("");
    return '<div class="fleet-filters">' +
      '<input type="search" id="fleetSearch" placeholder="Search fleet #, name, make, serial&hellip;" value="' + esc(STATE.filters.search || "") + '" />' +
      '<select id="fleetSize"><option value="">All sizes</option>' + sizeOpts + "</select>" +
      '<select id="fleetStatus"><option value="">All statuses</option>' +
        '<option value="available">Available</option><option value="allocated">Allocated</option>' +
        '<option value="on_hire">On hire</option><option value="service_due">Service due</option>' +
        '<option value="in_service">In service</option><option value="unavailable">Unavailable</option></select>' +
      '<label class="fleet-check"><input type="checkbox" id="fleetServiceDue" /> Service due</label>' +
      '<label class="fleet-check"><input type="checkbox" id="fleetAvailableOnly" /> Available only</label>' +
      "</div>";
  }
  function stockFiltersHtml() {
    return '<div class="fleet-filters">' +
      '<input type="search" id="fleetSearch" placeholder="Search item, description, location&hellip;" value="' + esc(STATE.filters.search || "") + '" />' +
      "</div>";
  }

  /* ---------- tab content ---------- */
  function tabContentHtml() {
    var tab = TABS.filter(function (t) { return t.key === STATE.tab; })[0] || TABS[0];
    if (tab.kind === "asset") {
      return generatorFiltersHtml() + '<div class="fleet-table-wrap" id="fleetList">' + assetsTableHtml(applyAssetFilters(activeAssets())) + "</div>";
    }
    if (tab.kind === "stock") {
      return stockFiltersHtml() + '<div class="fleet-table-wrap" id="fleetList">' + stockTableHtml(applyStockFilters(stockForTab(tab))) + "</div>";
    }
    if (tab.kind === "retired") return '<div class="fleet-table-wrap">' + retiredHtml() + "</div>";
    if (tab.kind === "alerts") return '<div class="fleet-table-wrap">' + alertsHtml() + "</div>";
    return "";
  }

  /* ---------- main page render ---------- */
  function renderFleetPage(root) {
    root.innerHTML = '<div class="fleet-page"><div class="fleet-loading">Loading Fleet control centre&hellip;</div></div>';
    loadAll().then(function () {
      var wrap = root.querySelector(".fleet-page");
      if (!wrap) return;
      if (STATE.dbConfigured === false) { wrap.innerHTML = notConfiguredHtml(); return; }

      var writeNote = STATE.writesEnabled
        ? '<span class="fleet-write-ok">Write actions enabled</span>'
        : '<span class="fleet-write-off">Read-only (server has no admin token set)</span>';

      wrap.innerHTML =
        '<div class="fleet-head">' +
          "<h2>Fleet control centre</h2>" +
          '<div class="fleet-head-actions">' + writeNote +
            '<button class="fleet-btn primary" id="addGenBtn">+ Add generator</button>' +
            '<button class="fleet-btn" id="addStockBtn">+ Add stock item</button>' +
            '<button class="fleet-btn ghost" id="fleetImportBtn" title="Optional bulk import">Bulk import (CSV)</button>' +
            '<button class="fleet-btn ghost" id="fleetRefreshBtn">Refresh</button>' +
          "</div>" +
        "</div>" +
        cardsHtml() +
        '<div class="fleet-range">' +
          '<span class="fr-label">Check availability for dates:</span>' +
          '<input type="date" id="fleetRangeStart" value="' + esc(STATE.range.start) + '" />' +
          '<span>&rarr;</span>' +
          '<input type="date" id="fleetRangeEnd" value="' + esc(STATE.range.end) + '" />' +
          '<button class="fleet-btn sm" id="fleetRangeBtn">Check</button>' +
          (STATE.range.start || STATE.range.end ? '<button class="fleet-btn sm ghost" id="fleetRangeClear">Clear</button>' : "") +
          '<span class="fr-result" id="fleetRangeResult"></span>' +
        "</div>" +
        tabsHtml() +
        '<div class="fleet-tab-content" id="fleetTabContent">' + tabContentHtml() + "</div>";

      wireFleetPage(wrap, root);
    });
  }

  function refreshTabContent(wrap) {
    var c = wrap.querySelector("#fleetTabContent");
    if (c) c.innerHTML = tabContentHtml();
    var tabsEl = wrap.querySelector(".fleet-tabs");
    if (tabsEl) tabsEl.outerHTML = tabsHtml();
  }
  function refreshList(wrap) {
    var l = wrap.querySelector("#fleetList");
    var tab = TABS.filter(function (t) { return t.key === STATE.tab; })[0] || TABS[0];
    if (!l) return;
    if (tab.kind === "asset") l.innerHTML = assetsTableHtml(applyAssetFilters(activeAssets()));
    else if (tab.kind === "stock") l.innerHTML = stockTableHtml(applyStockFilters(stockForTab(tab)));
  }

  function wireFleetPage(wrap, root) {
    var addGen = wrap.querySelector("#addGenBtn");
    if (addGen) addGen.addEventListener("click", function () { openAssetForm(root, null); });
    var addStock = wrap.querySelector("#addStockBtn");
    if (addStock) addStock.addEventListener("click", function () { openStockForm(root, null); });
    var imp = wrap.querySelector("#fleetImportBtn");
    if (imp) imp.addEventListener("click", function () { openImportModal(root); });
    var ref = wrap.querySelector("#fleetRefreshBtn");
    if (ref) ref.addEventListener("click", function () { renderFleetPage(root); });

    // date-range availability
    var rb = wrap.querySelector("#fleetRangeBtn");
    if (rb) rb.addEventListener("click", function () {
      STATE.range.start = (wrap.querySelector("#fleetRangeStart") || {}).value || "";
      STATE.range.end = (wrap.querySelector("#fleetRangeEnd") || {}).value || "";
      checkRangeAvailability(wrap);
    });
    var rc = wrap.querySelector("#fleetRangeClear");
    if (rc) rc.addEventListener("click", function () { STATE.range = { start: "", end: "" }; renderFleetPage(root); });

    // tabs (event-delegated so they survive re-render)
    wrap.addEventListener("click", function (e) {
      var t = e.target.closest && e.target.closest("[data-tab]");
      if (t) { STATE.tab = t.getAttribute("data-tab"); refreshTabContent(wrap); rebindFilters(wrap); return; }
      var act = e.target.closest && e.target.closest("[data-act]");
      if (act) handleAction(act, root, wrap);
    });

    rebindFilters(wrap);
  }

  function rebindFilters(wrap) {
    function bind(id, key, isCheck) {
      var el = wrap.querySelector("#" + id);
      if (!el) return;
      el.addEventListener(isCheck ? "change" : "input", function () {
        STATE.filters[key] = isCheck ? el.checked : el.value;
        refreshList(wrap);
      });
    }
    bind("fleetSearch", "search", false);
    bind("fleetSize", "size", false);
    bind("fleetStatus", "status", false);
    bind("fleetServiceDue", "serviceDue", true);
    bind("fleetAvailableOnly", "availableOnly", true);
  }

  /* Route data-act buttons to the right handler. */
  function handleAction(btn, root, wrap) {
    var act = btn.getAttribute("data-act");
    var assetId = btn.getAttribute("data-asset");
    var stockId = btn.getAttribute("data-stock");
    if (act === "view") openAssetDetail(root, assetId);
    else if (act === "edit-asset") openAssetForm(root, assetId);
    else if (act === "hours") openHoursModal(root, assetId);
    else if (act === "service") openServiceModal(root, assetId);
    else if (act === "retire-asset") confirmRetireAsset(root, assetId);
    else if (act === "reactivate-asset") reactivateAsset(root, assetId);
    else if (act === "delete-asset") confirmDeleteAsset(root, assetId);
    else if (act === "view-stock") openStockDetail(root, stockId);
    else if (act === "edit-stock") openStockForm(root, stockId);
    else if (act === "retire-stock") confirmRetireStock(root, stockId);
    else if (act === "delete-stock") confirmDeleteStock(root, stockId);
  }

  /* ---------- generic modal + drawer helpers ---------- */
  function openModal(title, bodyHtml) {
    var back = document.createElement("div");
    back.className = "fleet-modal-back";
    back.innerHTML = '<div class="fleet-modal"><div class="fm-head"><h3>' + esc(title) +
      '</h3><button class="fm-close" type="button">&times;</button></div><div class="fm-body">' + bodyHtml + "</div></div>";
    document.body.appendChild(back);
    function close() { if (back.parentNode) back.parentNode.removeChild(back); }
    back.addEventListener("click", function (e) { if (e.target === back) close(); });
    back.querySelector(".fm-close").addEventListener("click", close);
    return { el: back, close: close, body: back.querySelector(".fm-body") };
  }
  function openDrawer(title, bodyHtml) {
    var back = document.createElement("div");
    back.className = "fleet-drawer-back";
    back.innerHTML = '<div class="fleet-drawer"><div class="fm-head"><h3>' + esc(title) +
      '</h3><button class="fm-close" type="button">&times;</button></div><div class="fm-body">' + bodyHtml + "</div></div>";
    document.body.appendChild(back);
    function close() { if (back.parentNode) back.parentNode.removeChild(back); }
    back.addEventListener("click", function (e) { if (e.target === back) close(); });
    back.querySelector(".fm-close").addEventListener("click", close);
    return { el: back, close: close, body: back.querySelector(".fm-body") };
  }
  function guardWrite() {
    if (!STATE.writesEnabled) { alert("Write actions are disabled: the server has no FLEET_ADMIN_TOKEN configured."); return false; }
    return ensureToken();
  }

  /* ---------- Add / Edit generator form ---------- */
  function openAssetForm(root, assetId) {
    if (!guardWrite()) return;
    var a = assetId ? STATE.assets.filter(function (x) { return String(x.asset_id) === String(assetId); })[0] : null;
    var isEdit = !!a;
    a = a || {};
    var m = openModal((isEdit ? "Edit generator - Fleet #" + a.fleet_number : "Add generator"),
      '<div class="fm-grid">' +
        '<label>Fleet number *<input id="afFleet" type="text" value="' + esc(a.fleet_number || "") + '" ' + (isEdit ? "" : "") + ' /></label>' +
        '<label>Asset name *<input id="afName" type="text" value="' + esc(a.asset_name || "") + '" placeholder="e.g. 200kVA Diesel Generator - Trailer Mounted" /></label>' +
        '<label>Category<input id="afCat" type="text" value="' + esc(a.category || "Generator") + '" /></label>' +
        '<label>Generator size (kVA) *<input id="afKva" type="number" value="' + esc(a.generator_size_kva != null ? a.generator_size_kva : "") + '" /></label>' +
        '<label>Make<input id="afMake" type="text" value="' + esc(a.make || "") + '" /></label>' +
        '<label>Model<input id="afModel" type="text" value="' + esc(a.model || "") + '" /></label>' +
        '<label>Serial number<input id="afSerial" type="text" value="' + esc(a.serial_number || "") + '" /></label>' +
        '<label>Registration number<input id="afReg" type="text" value="' + esc(a.registration_number || "") + '" /></label>' +
        '<label>Current engine hours<input id="afHours" type="number" value="' + esc(a.current_engine_hours != null ? a.current_engine_hours : 0) + '" /></label>' +
        '<label>Last service hours<input id="afLast" type="number" value="' + esc(a.last_service_hours != null ? a.last_service_hours : 0) + '" /></label>' +
        '<label>Service interval hours<input id="afInterval" type="number" value="' + esc(a.service_interval_hours != null ? a.service_interval_hours : 300) + '" /></label>' +
        '<label>Location<input id="afLoc" type="text" value="' + esc(a.location || "Carrum Downs") + '" /></label>' +
        '<label>Status<select id="afStatus">' +
          ["available","allocated","on_hire","in_service","unavailable"].map(function (st) {
            return '<option value="' + st + '"' + ((a.status || "available") === st ? " selected" : "") + ">" + (STATUS_LABELS[st] || st) + "</option>";
          }).join("") + "</select></label>" +
        '<label class="full">Notes<textarea id="afNotes">' + esc(a.notes || "") + "</textarea></label>" +
      "</div>" +
      '<div class="fm-actions"><button class="fleet-btn primary" id="afSave">' + (isEdit ? "Save changes" : "Add generator") + "</button></div>" +
      '<div id="afResult"></div>');

    m.body.querySelector("#afSave").addEventListener("click", function () {
      var out = m.body.querySelector("#afResult");
      var fleet = m.body.querySelector("#afFleet").value.trim();
      var name = m.body.querySelector("#afName").value.trim();
      var kva = m.body.querySelector("#afKva").value;
      var hours = num(m.body.querySelector("#afHours").value);
      var last = num(m.body.querySelector("#afLast").value);
      if (!fleet || !name) { out.innerHTML = '<p class="fleet-err">Fleet number and asset name are required.</p>'; return; }
      if (kva === "" || isNaN(Number(kva))) { out.innerHTML = '<p class="fleet-err">kVA must be a number.</p>'; return; }
      if (hours != null && hours < 0) { out.innerHTML = '<p class="fleet-err">Engine hours cannot be negative.</p>'; return; }
      if (last != null && hours != null && last > hours) {
        if (!window.confirm("Last service hours (" + last + ") is greater than current engine hours (" + hours + "). Save anyway?")) return;
      }
      var payload = {
        fleet_number: fleet, asset_name: name, category: m.body.querySelector("#afCat").value || "Generator",
        generator_size_kva: num(kva), make: m.body.querySelector("#afMake").value || null,
        model: m.body.querySelector("#afModel").value || null, serial_number: m.body.querySelector("#afSerial").value || null,
        registration_number: m.body.querySelector("#afReg").value || null, current_engine_hours: hours,
        last_service_hours: last, service_interval_hours: num(m.body.querySelector("#afInterval").value),
        location: m.body.querySelector("#afLoc").value || null, status: m.body.querySelector("#afStatus").value,
        notes: m.body.querySelector("#afNotes").value || null
      };
      out.innerHTML = "Saving&hellip;";
      var req = isEdit ? apiSend("PATCH", "/assets?id=" + encodeURIComponent(assetId), payload) : apiSend("POST", "/assets", payload);
      req.then(function (r) {
        if (!r.body.ok) { out.innerHTML = '<p class="fleet-err">' + esc(r.body.error || "Save failed") + "</p>"; return; }
        out.innerHTML = '<p class="fleet-ok">Saved.</p>';
        setTimeout(function () { m.close(); renderFleetPage(root); }, 600);
      }).catch(function (e) { out.innerHTML = '<p class="fleet-err">' + esc(e.message) + "</p>"; });
    });
  }

  /* ---------- Add / Edit stock form ---------- */
  function openStockForm(root, stockId) {
    if (!guardWrite()) return;
    var s = stockId ? STATE.stock.filter(function (x) { return String(x.stock_item_id) === String(stockId); })[0] : null;
    var isEdit = !!s;
    s = s || {};
    var m = openModal((isEdit ? "Edit stock item" : "Add non-serialised stock item"),
      /* The CRM's Bulk stock register owns the list and the counts; this board
         follows it within a minute. Say so here, or a count changed on the
         board quietly springs back and looks like a bug. */
      '<p class="subtle" style="margin:0 0 10px">Counts follow the CRM\u2019s Bulk stock register (Equipment &rarr; Bulk stock). Change a count or add an item there and it lands here within a minute.</p>' +
      '<div class="fm-grid">' +
        '<label>Item name *<input id="sfName" type="text" value="' + esc(s.item_name || "") + '" placeholder="e.g. 95mm x 50m CU Cable Set" /></label>' +
        '<label>Category *<input id="sfCat" type="text" value="' + esc(s.category || "Cable") + '" placeholder="Cable / Cable protection / Distribution&hellip;" /></label>' +
        '<label class="full">Description<input id="sfDesc" type="text" value="' + esc(s.description || "") + '" /></label>' +
        '<label>Total quantity *<input id="sfQty" type="number" value="' + esc(s.total_quantity != null ? s.total_quantity : "") + '" /></label>' +
        '<label>Unit *<input id="sfUnit" type="text" value="' + esc(s.unit || "set") + '" placeholder="set / item / metre" /></label>' +
        '<label>Location<input id="sfLoc" type="text" value="' + esc(s.location || "Carrum Downs") + '" /></label>' +
        '<label>Status<select id="sfStatus">' +
          ["available","unavailable"].map(function (st) {
            return '<option value="' + st + '"' + ((s.status || "available") === st ? " selected" : "") + ">" + (STATUS_LABELS[st] || st) + "</option>";
          }).join("") + "</select></label>" +
        '<label class="full">Notes<textarea id="sfNotes">' + esc(s.notes || "") + "</textarea></label>" +
      "</div>" +
      '<div class="fm-actions"><button class="fleet-btn primary" id="sfSave">' + (isEdit ? "Save changes" : "Add stock item") + "</button></div>" +
      '<div id="sfResult"></div>');

    m.body.querySelector("#sfSave").addEventListener("click", function () {
      var out = m.body.querySelector("#sfResult");
      var name = m.body.querySelector("#sfName").value.trim();
      var cat = m.body.querySelector("#sfCat").value.trim();
      var qty = m.body.querySelector("#sfQty").value;
      var unit = m.body.querySelector("#sfUnit").value.trim();
      if (!name || !cat || !unit) { out.innerHTML = '<p class="fleet-err">Item name, category and unit are required.</p>'; return; }
      if (qty === "" || isNaN(Number(qty)) || Number(qty) < 0) { out.innerHTML = '<p class="fleet-err">Quantity must be a non-negative number.</p>'; return; }
      var payload = {
        item_name: name, category: cat, description: m.body.querySelector("#sfDesc").value || null,
        total_quantity: num(qty), unit: unit, location: m.body.querySelector("#sfLoc").value || null,
        status: m.body.querySelector("#sfStatus").value, notes: m.body.querySelector("#sfNotes").value || null
      };
      out.innerHTML = "Saving&hellip;";
      var req = isEdit ? apiSend("PATCH", "/stock?id=" + encodeURIComponent(stockId), payload) : apiSend("POST", "/stock", payload);
      req.then(function (r) {
        if (!r.body.ok) { out.innerHTML = '<p class="fleet-err">' + esc(r.body.error || "Save failed") + "</p>"; return; }
        out.innerHTML = '<p class="fleet-ok">Saved.</p>';
        setTimeout(function () { m.close(); renderFleetPage(root); }, 600);
      }).catch(function (e) { out.innerHTML = '<p class="fleet-err">' + esc(e.message) + "</p>"; });
    });
  }

  /* ---------- retire / reactivate / delete ---------- */
  function confirmRetireAsset(root, assetId) {
    if (!guardWrite()) return;
    var a = STATE.assets.filter(function (x) { return String(x.asset_id) === String(assetId); })[0] || {};
    if (!window.confirm("Retire Fleet #" + a.fleet_number + "? It will be hidden from active lists but its history is kept. You can reactivate it later.")) return;
    apiSend("PATCH", "/assets?id=" + encodeURIComponent(assetId) + "&action=retire").then(function (r) {
      if (!r.body.ok) { alert(r.body.error || "Retire failed"); return; }
      renderFleetPage(root);
    }).catch(function (e) { alert(e.message); });
  }
  function reactivateAsset(root, assetId) {
    if (!guardWrite()) return;
    apiSend("PATCH", "/assets?id=" + encodeURIComponent(assetId) + "&action=reactivate").then(function (r) {
      if (!r.body.ok) { alert(r.body.error || "Reactivate failed"); return; }
      renderFleetPage(root);
    }).catch(function (e) { alert(e.message); });
  }
  function confirmDeleteAsset(root, assetId) {
    if (!guardWrite()) return;
    var a = STATE.assets.filter(function (x) { return String(x.asset_id) === String(assetId); })[0] || {};
    if (!window.confirm("PERMANENTLY DELETE Fleet #" + a.fleet_number + "? This is only allowed if it has no allocation, engine-hour or service history. This cannot be undone.")) return;
    apiSend("DELETE", "/assets?id=" + encodeURIComponent(assetId)).then(function (r) {
      if (!r.body.ok) { alert(r.body.error || "Delete failed"); return; }
      renderFleetPage(root);
    }).catch(function (e) { alert(e.message); });
  }
  function confirmRetireStock(root, stockId) {
    if (!guardWrite()) return;
    var s = STATE.stock.filter(function (x) { return String(x.stock_item_id) === String(stockId); })[0] || {};
    if (!window.confirm("Retire " + s.item_name + "? It will be hidden from active lists but history is kept.")) return;
    apiSend("PATCH", "/stock?id=" + encodeURIComponent(stockId) + "&action=retire").then(function (r) {
      if (!r.body.ok) { alert(r.body.error || "Retire failed"); return; }
      renderFleetPage(root);
    }).catch(function (e) { alert(e.message); });
  }
  function confirmDeleteStock(root, stockId) {
    if (!guardWrite()) return;
    var s = STATE.stock.filter(function (x) { return String(x.stock_item_id) === String(stockId); })[0] || {};
    if (!window.confirm("PERMANENTLY DELETE " + s.item_name + "? Only allowed if no allocation history. This cannot be undone.")) return;
    apiSend("DELETE", "/stock?id=" + encodeURIComponent(stockId)).then(function (r) {
      if (!r.body.ok) { alert(r.body.error || "Delete failed"); return; }
      renderFleetPage(root);
    }).catch(function (e) { alert(e.message); });
  }

  /* ---------- date-range availability ---------- */
  function checkRangeAvailability(wrap) {
    var out = wrap.querySelector("#fleetRangeResult");
    if (!out) return;
    if (!STATE.range.start || !STATE.range.end) { out.innerHTML = '<span class="fleet-err">Pick both dates.</span>'; return; }
    out.innerHTML = "Checking&hellip;";
    apiGet("/availability?start=" + encodeURIComponent(STATE.range.start) + "&end=" + encodeURIComponent(STATE.range.end)).then(function (r) {
      if (r.body.dbConfigured === false) { out.innerHTML = "Database not configured."; return; }
      var avail = (r.body.available || []).length;
      var conf = (r.body.conflicted || []).length;
      out.innerHTML = '<span class="fleet-ok">' + avail + " generator(s) available</span>" +
        (conf ? ' &middot; <span class="fleet-err">' + conf + " conflicted</span>" : "") +
        ' for ' + esc(STATE.range.start) + " &rarr; " + esc(STATE.range.end);
    }).catch(function (e) { out.innerHTML = '<span class="fleet-err">' + esc(e.message) + "</span>"; });
  }

  /* ---------- asset detail drawer ---------- */
  function openAssetDetail(root, assetId) {
    var d = openDrawer("Generator detail", '<div class="rs-loading">Loading&hellip;</div>');
    apiGet("/assets?id=" + encodeURIComponent(assetId) + "&detail=1").then(function (r) {
      if (!r.body.ok || !r.body.detail) { d.body.innerHTML = '<p class="fleet-err">' + esc((r.body && r.body.error) || "Not found") + "</p>"; return; }
      var det = r.body.detail, a = det.asset, svc = det.service || {};
      var allocRows = (det.allocations || []).map(function (al) {
        return "<tr><td>#" + esc(al.pipedrive_deal_id) + "</td><td>" + fmtDate(al.hire_start) + " &rarr; " +fmtDate(al.hire_end) +
          "</td><td>" + esc(al.allocation_status) + "</td></tr>";
      }).join("") || '<tr><td colspan="3" class="subtle">No allocations.</td></tr>';
      var hourRows = (det.engineHours || []).slice(0, 10).map(function (h) {
        return "<tr><td>" + dash(h.hours_out) + "</td><td>" + dash(h.hours_in) + "</td><td>" + dash(h.runtime_hours) +
          "</td><td>" + (h.pipedrive_deal_id ? "#" + esc(h.pipedrive_deal_id) : "&mdash;") + "</td></tr>";
      }).join("") || '<tr><td colspan="4" class="subtle">No engine-hour records.</td></tr>';
      var svcRows = (det.serviceRecords || []).map(function (sr) {
        return "<tr><td>" + fmtDate(sr.service_completed_date) + "</td><td>" + dash(sr.service_type) + "</td><td>" +
          dash(sr.service_completed_hours) + "</td><td>" + dash(sr.completed_by) + "</td></tr>";
      }).join("") || '<tr><td colspan="4" class="subtle">No service records.</td></tr>';
      d.body.innerHTML =
        '<div class="rs-detail-head"><h4>#' + esc(a.fleet_number) + " " + esc(a.asset_name) + "</h4>" +
          statusPill(a.status) + " " + svcPill(svc) + "</div>" +
        '<div class="rs-grid">' +
          "<div><label>kVA</label>" + dash(a.generator_size_kva) + "</div>" +
          "<div><label>Make/Model</label>" + dash(a.make) + " " + esc(a.model || "") + "</div>" +
          "<div><label>Serial</label>" + dash(a.serial_number) + "</div>" +
          "<div><label>Registration</label>" + dash(a.registration_number) + "</div>" +
          "<div><label>Current hours</label>" + dash(a.current_engine_hours) + "</div>" +
          "<div><label>Last service</label>" + dash(a.last_service_hours) + "</div>" +
          "<div><label>Next due</label>" + dash(svc.nextServiceDueHours) + "</div>" +
          "<div><label>Hrs to service</label>" + dash(svc.hoursUntilDue) + "</div>" +
          "<div><label>Location</label>" + dash(a.location) + "</div>" +
        "</div>" +
        (a.notes ? '<p class="rs-notes">' + esc(a.notes) + "</p>" : "") +
        "<h5>Allocations</h5><table class=\"fleet-mini\"><thead><tr><th>Deal</th><th>Dates</th><th>Status</th></tr></thead><tbody>" + allocRows + "</tbody></table>" +
        "<h5>Engine hour history</h5><table class=\"fleet-mini\"><thead><tr><th>Out</th><th>In</th><th>Runtime</th><th>Deal</th></tr></thead><tbody>" + hourRows + "</tbody></table>" +
        "<h5>Service history</h5><table class=\"fleet-mini\"><thead><tr><th>Date</th><th>Type</th><th>Hours</th><th>By</th></tr></thead><tbody>" + svcRows + "</tbody></table>" +
        '<div class="fm-actions">' +
          '<button class="fleet-btn" id="ddEdit">Edit</button>' +
          '<button class="fleet-btn" id="ddHours">Add engine hours</button>' +
          '<button class="fleet-btn" id="ddService">Add service record</button>' +
        "</div>";
      var e1 = d.body.querySelector("#ddEdit"); if (e1) e1.addEventListener("click", function () { d.close(); openAssetForm(root, assetId); });
      var e2 = d.body.querySelector("#ddHours"); if (e2) e2.addEventListener("click", function () { d.close(); openHoursModal(root, assetId); });
      var e3 = d.body.querySelector("#ddService"); if (e3) e3.addEventListener("click", function () { d.close(); openServiceModal(root, assetId); });
    }).catch(function (e) { d.body.innerHTML = '<p class="fleet-err">' + esc(e.message) + "</p>"; });
  }

  /* ---------- stock detail drawer ---------- */
  function openStockDetail(root, stockId) {
    var d = openDrawer("Stock item detail", '<div class="rs-loading">Loading&hellip;</div>');
    apiGet("/stock?id=" + encodeURIComponent(stockId) + "&detail=1").then(function (r) {
      if (!r.body.ok || !r.body.detail) { d.body.innerHTML = '<p class="fleet-err">' + esc((r.body && r.body.error) || "Not found") + "</p>"; return; }
      var det = r.body.detail, s = det.item;
      var allocRows = (det.allocations || []).map(function (al) {
        return "<tr><td>#" + esc(al.pipedrive_deal_id) + "</td><td>" + fmtDate(al.hire_start) + " &rarr; " + fmtDate(al.hire_end) +
          "</td><td>" + dash(al.quantity_required) + "</td><td>" + esc(al.allocation_status) + "</td></tr>";
      }).join("") || '<tr><td colspan="4" class="subtle">No allocations.</td></tr>';
      d.body.innerHTML =
        '<div class="rs-detail-head"><h4>' + esc(s.item_name) + "</h4>" + statusPill(s.status) + "</div>" +
        '<div class="rs-grid">' +
          "<div><label>Category</label>" + dash(s.category) + "</div>" +
          "<div><label>Total qty</label>" + dash(s.total_quantity) + " " + esc(s.unit || "") + "</div>" +
          "<div><label>Location</label>" + dash(s.location) + "</div>" +
        "</div>" +
        (s.description ? '<p class="rs-notes">' + esc(s.description) + "</p>" : "") +
        (s.notes ? '<p class="rs-notes">' + esc(s.notes) + "</p>" : "") +
        "<h5>Allocations</h5><table class=\"fleet-mini\"><thead><tr><th>Deal</th><th>Dates</th><th>Qty</th><th>Status</th></tr></thead><tbody>" + allocRows + "</tbody></table>" +
        '<div class="fm-actions"><button class="fleet-btn" id="sdEdit">Edit</button></div>';
      var e1 = d.body.querySelector("#sdEdit"); if (e1) e1.addEventListener("click", function () { d.close(); openStockForm(root, stockId); });
    }).catch(function (e) { d.body.innerHTML = '<p class="fleet-err">' + esc(e.message) + "</p>"; });
  }

  /* ---------- engine-hours modal (control centre) ---------- */
  function openHoursModal(root, assetId) {
    if (!guardWrite()) return;
    var asset = STATE.assets.filter(function (a) { return String(a.asset_id) === String(assetId); })[0];
    if (!asset) return;
    var m = openModal("Engine hours - Fleet #" + asset.fleet_number,
      '<p class="subtle">Current engine hours: <strong>' + esc(asset.current_engine_hours != null ? asset.current_engine_hours : 0) + "</strong>. " +
        "Record hours out/in for a job, or a corrected reading with a note. Runtime = in - out (never negative).</p>" +
      '<div class="fm-grid">' +
        '<label>Pipedrive deal # (optional)<input id="ehDeal" type="number" /></label>' +
        '<label>Hours OUT<input id="ehOut" type="number" /></label>' +
        '<label>Hours IN<input id="ehIn" type="number" /></label>' +
        '<label>Runtime<output id="ehRuntime">&mdash;</output></label>' +
        '<label>Recorded by<input id="ehBy" type="text" /></label>' +
        '<label class="full">Note<textarea id="ehNotes" placeholder="e.g. corrected reading after meter swap"></textarea></label>' +
      "</div>" +
      '<div class="fm-actions"><button class="fleet-btn primary" id="ehSave">Record hours</button></div>' +
      '<div id="ehResult"></div>');
    var outEl = m.body.querySelector("#ehOut"), inEl = m.body.querySelector("#ehIn"), rt = m.body.querySelector("#ehRuntime");
    function recalc() {
      var o = parseFloat(outEl.value), i = parseFloat(inEl.value);
      if (!isNaN(o) && !isNaN(i)) rt.textContent = (i >= o) ? (i - o) : "invalid (in < out)";
      else rt.textContent = "\u2014";
    }
    outEl.addEventListener("input", recalc); inEl.addEventListener("input", recalc);
    m.body.querySelector("#ehSave").addEventListener("click", function () {
      var out = m.body.querySelector("#ehResult");
      var hOut = num(outEl.value), hIn = num(inEl.value);
      if (hOut != null && hIn != null && hIn < hOut) { out.innerHTML = '<p class="fleet-err">Hours IN cannot be less than hours OUT.</p>'; return; }
      var payload = { asset_id: assetId, pipedrive_deal_id: num(m.body.querySelector("#ehDeal").value),
        hours_out: hOut, hours_in: hIn, recorded_by: m.body.querySelector("#ehBy").value || (window.jsWho ? window.jsWho() : "") || null, notes: m.body.querySelector("#ehNotes").value || null };
      out.innerHTML = "Saving&hellip;";
      apiSend("POST", "/jobsheet?action=engine-hours", payload).then(function (r) {
        if (!r.body.ok) { out.innerHTML = '<p class="fleet-err">' + esc(r.body.error || "Failed") + "</p>"; return; }
        out.innerHTML = '<p class="fleet-ok">Recorded. Current engine hours updated.</p>';
        setTimeout(function () { m.close(); renderFleetPage(root); }, 700);
      }).catch(function (e) { out.innerHTML = '<p class="fleet-err">' + esc(e.message) + "</p>"; });
    });
  }

  /* ---------- service-record modal ---------- */
  function openServiceModal(root, assetId) {
    if (!guardWrite()) return;
    var asset = STATE.assets.filter(function (a) { return String(a.asset_id) === String(assetId); })[0];
    if (!asset) return;
    var today = ymdLocal();
    var m = openModal("Service record - Fleet #" + asset.fleet_number,
      '<div class="fm-grid">' +
        '<label>Service type<input id="svcType" type="text" placeholder="e.g. 300hr service" /></label>' +
        '<label>Engine hours at service<input id="svcHours" type="number" value="' + esc(asset.current_engine_hours || 0) + '" /></label>' +
        '<label>Date completed<input id="svcDate" type="date" value="' + today + '" /></label>' +
        '<label>Completed by<input id="svcBy" type="text" /></label>' +
        '<label class="full">Service form URL (optional)<input id="svcUrl" type="url" placeholder="https://&hellip;" /></label>' +
        '<label class="full">Notes<textarea id="svcNotes"></textarea></label>' +
      "</div>" +
      '<div class="fm-actions"><button class="fleet-btn primary" id="svcSave">Save service record</button></div>' +
      '<div id="svcResult"></div>');
    m.body.querySelector("#svcSave").addEventListener("click", function () {
      var payload = {
        asset_id: assetId, service_type: m.body.querySelector("#svcType").value,
        service_completed_hours: num(m.body.querySelector("#svcHours").value),
        service_completed_date: m.body.querySelector("#svcDate").value || null,
        completed_by: m.body.querySelector("#svcBy").value, service_form_url: m.body.querySelector("#svcUrl").value,
        notes: m.body.querySelector("#svcNotes").value
      };
      var out = m.body.querySelector("#svcResult");
      out.innerHTML = "Saving&hellip;";
      apiSend("POST", "/jobsheet?action=service-record", payload).then(function (r) {
        if (!r.body.ok) { out.innerHTML = '<p class="fleet-err">' + esc(r.body.error || "Failed") + "</p>"; return; }
        out.innerHTML = '<p class="fleet-ok">Service recorded. Next due now ' + esc(r.body.service ? r.body.service.nextServiceDueHours : "") + " hrs.</p>";
        setTimeout(function () { m.close(); renderFleetPage(root); }, 800);
      }).catch(function (e) { out.innerHTML = '<p class="fleet-err">' + esc(e.message) + "</p>"; });
    });
  }

  /* ---------- CSV bulk import (secondary tool) ---------- */
  function openImportModal(root) {
    if (!guardWrite()) return;
    var m = openModal("Bulk import fleet (CSV)",
      '<p class="subtle">Optional bulk tool. The normal workflow is &ldquo;+ Add generator&rdquo; / &ldquo;+ Add stock item&rdquo;. ' +
        "Columns: asset_type, fleet_number, asset_name, item_name, category, generator_size_kva, make, model, serial_number, " +
        "registration_number, current_engine_hours, last_service_hours, service_interval_hours, total_quantity, unit, location, status, description, notes.</p>" +
      '<textarea id="fleetCsv" class="fleet-textarea" placeholder="Paste CSV here&hellip;"></textarea>' +
      '<div class="fm-actions"><button class="fleet-btn" id="fleetPreviewBtn">Preview</button>' +
        '<button class="fleet-btn primary" id="fleetCommitBtn" disabled>Import</button></div>' +
      '<div id="fleetImportResult" class="fleet-import-result"></div>');
    var commitBtn = m.body.querySelector("#fleetCommitBtn");
    var resultEl = m.body.querySelector("#fleetImportResult");
    m.body.querySelector("#fleetPreviewBtn").addEventListener("click", function () {
      var csv = m.body.querySelector("#fleetCsv").value;
      if (!csv.trim()) { resultEl.innerHTML = '<p class="fleet-err">Paste some CSV first.</p>'; return; }
      resultEl.innerHTML = "Validating&hellip;";
      apiSend("POST", "/fleet-import?mode=preview", { csv: csv }).then(function (r) {
        if (!r.body.ok) { resultEl.innerHTML = '<p class="fleet-err">' + esc(r.body.error || "Preview failed") + "</p>"; return; }
        var s = r.body.summary;
        resultEl.innerHTML = '<p>Preview: <strong>' + s.create + "</strong> to create, <strong>" + s.update +
          "</strong> to update, <strong>" + (s.error || 0) + "</strong> error(s).</p>";
        commitBtn.disabled = (s.create + s.update) === 0;
      }).catch(function (e) { resultEl.innerHTML = '<p class="fleet-err">' + esc(e.message) + "</p>"; });
    });
    commitBtn.addEventListener("click", function () {
      var csv = m.body.querySelector("#fleetCsv").value;
      resultEl.innerHTML = "Importing&hellip;";
      apiSend("POST", "/fleet-import?mode=commit", { csv: csv }).then(function (r) {
        if (!r.body.ok) { resultEl.innerHTML = '<p class="fleet-err">' + esc(r.body.error || "Import failed") + "</p>"; return; }
        var s = r.body.summary;
        resultEl.innerHTML = '<p class="fleet-ok">Imported: ' + s.created + " created, " + s.updated + " updated, " + s.skipped + " skipped.</p>";
        commitBtn.disabled = true;
        setTimeout(function () { m.close(); renderFleetPage(root); }, 900);
      }).catch(function (e) { resultEl.innerHTML = '<p class="fleet-err">' + esc(e.message) + "</p>"; });
    });
  }

  /* ---------- jobsheet equipment & allocation checklist ----------
     app.js calls NexusFleet.renderResourcing(container, booking).
     Renders the requirement table from REAL allocation rows, wires the
     allocate / cross-hire / picked / engine-hours actions, and pushes every
     change back through window.NexusJobsheetSync so the calendar pill and
     jobsheet status stay in lockstep with the database. */
  function renderResourcing(container, booking) {
    if (!container) return;
    var dealId = booking.pipedriveDealId;
    /* A refresh after every allocate, pick or cross-hire used to blank the
       table to "Loading..." and draw it again, so what had just changed was
       the one thing you could not see. The table now stays, dimmed, until the
       new one is ready to take its place. */
    var prior = container.querySelector(".js-resourcing table");
    if (prior) container.querySelector(".js-resourcing").classList.add("is-refreshing");
    else container.innerHTML = '<div class="js-resourcing"><div class="rs-loading">Loading equipment &amp; allocation&hellip;</div></div>';
    // Returned so callers can act once the panel really exists - reopenJobsheet
    // restores unsaved hour/fuel drafts on it.
    /* Units booked on the deal in Nexy have no board row yet, so their
       service state is asked for by fleet number: an overdue one is flagged
       before it is picked, not only after. */
    var nexyFleets = ((booking && booking.allocatedUnits) || [])
      .map(function (u) { return String((u && u.fleetNumber) == null ? "" : u.fleetNumber).replace(/^#+/, "").trim(); })
      .filter(function (f, i, all) { return f && all.indexOf(f) === i; });
    return apiGetAuthed("/jobsheet?dealId=" + encodeURIComponent(dealId) +
        (nexyFleets.length ? "&fleet=" + encodeURIComponent(nexyFleets.join(",")) : "")).then(function (r) {
      if (!container.querySelector(".js-resourcing")) return;
      container.innerHTML = '<div class="js-resourcing"></div>';
      var box = container.querySelector(".js-resourcing");
      if (r.body.dbConfigured === false) {
        box.innerHTML = '<div class="rs-note">Fleet resourcing is not connected (no database). The printed checklist above remains manual. ' +
          'Configure the database, then allocate from here or the <a href="#/fleet">Fleet control centre</a>.</div>';
        return;
      }
      STATE.writesEnabled = !!r.body.writesEnabled;
      var allocations = r.body.allocations || [];
      var engineHours = r.body.engineHours || [];
      var serviceByFleet = r.body.serviceByFleet || {};
      /* A unit's service state: its board row's, else (a unit only Nexy
         names) the one asked for by fleet number above. */
      var serviceOf = function (a) {
        if (!a) return null;
        if (a.service) return a.service;
        var f = String((a.asset && a.asset.fleet_number) || a.fleet_number || "").replace(/^#+/, "").trim();
        return (f && serviceByFleet[f]) || null;
      };
      STATE.jobsheet = STATE.jobsheet || {};
      STATE.jobsheet[dealId] = { allocations: allocations, engineHours: engineHours };

      var bk = null;
      if (window.NexusJobsheetSync) bk = window.NexusJobsheetSync(dealId, allocations, engineHours);
      var st = window.NexusResourcing
        ? window.NexusResourcing.computeJobStatus(bk || booking, allocations, engineHours)
        : { requirements: [], missing: [] };
      STATE.jobStatus = STATE.jobStatus || {};
      STATE.jobStatus[dealId] = st;
      var RSX = window.NexusResourcing || {};
      var isXh = function (a) { return !!(RSX.isCrossHire && RSX.isCrossHire(a)); };

      var can = STATE.writesEnabled;
      var html = "";

      /* What the original Nexy booking calls for — staff allocate a fleet # per slot. */
      if (booking.generatorLines && booking.generatorLines.length) {
        html += '<p class="rs-gen-source subtle">From the deal: ' + booking.generatorLines.map(esc).join(" &middot; ") + "</p>";
      }

      /* requirement rows */
      html += '<table class="js-table js-equip stackable"><thead><tr>' +
              '<th>Item</th><th class="num">Req</th><th>Allocated</th><th>Status</th><th class="chk">Picked</th>' +
              '<th class="js-actions-col">Actions</th></tr></thead><tbody>';
      /* Delete, on a line nothing is allocated to (Justin, 3 Dec 2026:
         "Enable a line item to be deleted"). A job keeps one generator line,
         so the button is only there while there are two or more. The words on
         the line go with it, so the record says what was on the screen. */
      var job = bk || booking;
      var RSL = window.NexusResourcing || {};
      var genLineCount = (st.requirements || []).filter(function (r) { return r.kind === "generator"; }).length;
      var canDelete = can && !!window.NexusJobLines && !!RSL.removalForSlot;
      var delBtn = function (kind, idx, req) {
        var said = fmtItem(req.label) + (req.period && RSL.unitRangeText ? ", " + RSL.unitRangeText(req.period) : "");
        return '<button type="button" class="fleet-btn sm danger js-line-del" data-act="line-remove" data-kind="' + kind + '" data-slot="' + idx + '"' +
          ' data-text="' + esc(said) + '" title="Take this line off the job. The deal and its quote in Nexy are not changed, and it can be put back.">Delete</button>';
      };
      (st.requirements || []).forEach(function (req, idx) {
        var a = req.alloc;
        var allocatedCell, statusCell, pickedCell, actions = "";
        var back = !!(a && window.NexusResourcing && window.NexusResourcing.isReturned && window.NexusResourcing.isReturned(a));
        if (req.kind === "generator" && back) {
          /* Off-hired already: it keeps its slot and says when it came back.
             Nothing to change or pick. */
          var fleetNo = (a.asset && a.asset.fleet_number) || a.fleet_number || "";
          var xhBack = isXh(a);
          /* A cross-hired unit went back to its supplier, not our yard. */
          allocatedCell = xhBack ? crossHireCell(a, req.period && req.period.days)
            : (fleetNo ? "<strong>#" + esc(fleetNo) + "</strong> " : "") + esc(fmtItem((a.asset && a.asset.asset_name) || a.asset_name || ""));
          statusCell = '<span class="alloc-badge ab-returned">' + (xhBack ? "Gone back" : "Returned") + "</span>";   // the date is on the Item line
          pickedCell = '<span class="js-box is-done" title="Went out and came back" aria-label="Returned">&#10003;</span>';
          html += '<tr class="is-returned"><td data-label="Item" class="js-td-rich"><div class="js-cell">' + esc(fmtItem(req.label)) + unitPeriodLine(req.period, bk || booking) + "</div></td>" +
                  '<td class="num" data-label="Req">' + esc(req.qtyRequired) + "</td>" +
                  '<td data-label="Allocated" class="js-td-rich"><div class="js-cell">' + allocatedCell + "</div></td>" +
                  '<td data-label="Status">' + statusCell + "</td>" +
                  '<td class="chk" data-label="Picked">' + pickedCell + "</td>" +
                  '<td class="js-actions-col" data-label=""></td></tr>';
          return;
        }
        if (req.kind === "generator") {
          if (a && a.asset) {
            var svc = serviceOf(a) || {};
            allocatedCell = "<strong>#" + esc(a.asset.fleet_number) + "</strong> " + esc(fmtItem(a.asset.asset_name || "")) + " " + svcPill(svc);
            if (a.source === "crm") allocatedCell += ' <span class="alloc-badge crm" title="Booked against this deal in Nexy. Allocate it on the board to pick it.">from Nexy</span>';
          } else if (a && isXh(a)) {
            allocatedCell = crossHireCell(a, req.period && req.period.days);
          } else if (a && a.allocation_status === "cross_hire_required") {
            allocatedCell = "Cross-hire" + (a.override_note ? " — " + esc(a.override_note) : "");
          } else allocatedCell = "&mdash;";
          var boardRow = a && a.allocation_id;   // a CRM unit has none
          /* A unit that is out can come back on its own day, early or late,
             while the rest of the job stays on hire. */
          var isOut = boardRow && a.asset_id && req.period && /^(on-hire|due-back|overdue)$/.test(req.period.state);
          var offBtn = isOut && window.NexusOffHire && window.NexusOffHire.openReturn
            ? '<button class="fleet-btn sm primary" data-act="offhire-unit" data-asset="' + esc(a.asset_id) + '" title="Record this unit back: engine hours in and fuel. The rest of the job stays on hire.">Off-hire</button>'
            : "";
          actions = !can ? '<span class="fleet-write-off sm">read-only</span>'
            : (a && isXh(a))
              /* A cross-hire is edited where it was made: supplier, cost, ref,
                 or swapped for one of ours from inside the sheet. */
              ? '<button class="fleet-btn sm" data-act="xhire-edit" data-slot="' + idx + '" data-alloc="' + esc(a.allocation_id) + '">Edit</button>' +
                '<button class="fleet-btn sm danger" data-act="release" data-alloc="' + esc(a.allocation_id) + '">Remove</button>'
              /* A unit Nexy named is allocated here in one tap (alloc-crm).
                 The button used to open the whole fleet picker, to choose
                 again the unit already chosen on the deal. */
              : offBtn + (a && !boardRow && a.source === "crm"
                  ? '<button class="fleet-btn sm" data-act="alloc-crm" data-slot="' + idx + '" data-fleet="' + esc(a.fleet_number || (a.asset && a.asset.fleet_number) || "") + '" title="Records this unit on the board, so it can be picked and its engine hours and fuel recorded here">Allocate on board</button>'
                  : '<button class="fleet-btn sm" data-act="alloc-gen" data-slot="' + idx + '"' + (boardRow ? ' data-alloc="' + esc(a.allocation_id) + '"' : "") + ">" + (a ? (boardRow ? "Change" : "Allocate on board") : "Allocate generator") + "</button>") +
                (boardRow ? '<button class="fleet-btn sm danger" data-act="release" data-alloc="' + esc(a.allocation_id) + '">Remove</button>' : "") +
                (a ? "" : '<button class="fleet-btn sm warn" data-act="xhire-gen" data-slot="' + idx + '">Cross-hire</button>') +
                (!a && canDelete && genLineCount > 1 ? delBtn("generator", idx, req) : "");
        } else {
          allocatedCell = a ? esc(a.quantity_allocated || 0) : "&mdash;";
          /* A stock line with something allocated is taken off with Remove,
             as before. The deal's own cable line, with nothing against it,
             had no way off the sheet: it gets Delete. */
          actions = can
            ? '<button class="fleet-btn sm" data-act="alloc-stock" data-req="' + idx + '">' + (a ? "Change qty" : "Allocate") + "</button>" +
              (a ? '<button class="fleet-btn sm danger" data-act="release" data-alloc="' + esc(a.allocation_id) + '">Remove</button>'
                 : (canDelete && job.cableSet && req.label === job.cableSet ? delBtn("stock", idx, req) : ""))
            : "";
        }
        statusCell = a
          ? (isXh(a) && RSX.crossHireResolved(a) ? '<span class="alloc-badge ab-xhire-ok">Cross-hired</span>' : allocBadge(a.allocation_status))
          : '<span class="alloc-badge none">not allocated</span>';
        var picked = a && /^(picked|ready)$/i.test(a.dispatch_status || "");
        pickedCell = (a && a.allocation_id)
          ? '<input type="checkbox" class="js-chk" data-act="pick" data-alloc="' + esc(a.allocation_id) + '"' +
            (picked ? " checked" : "") + (can ? "" : " disabled") + ' aria-label="Picked" />'
          : (a && a.source === "crm" && can
              // Nexy says this unit is on the job, but pick state is recorded
              // against a BOARD allocation and a CRM unit has none. Making the
              // picker go and press "Allocate on board" first is a step that
              // tells them nothing they did not already know, so the tick does
              // it: create the board row for the unit Nexy named, then mark it
              // picked. One action, because to the person in the yard it is one.
              ? '<input type="checkbox" class="js-chk" data-act="pick-crm" data-fleet="' + esc(a.fleet_number || (a.asset && a.asset.fleet_number) || "") + '" title="Picks this unit and records the allocation on the board" aria-label="Picked" />'
              : '<span class="js-box"' + (a && a.source === "crm" ? ' title="Allocate this unit on the board before it can be picked"' : "") + "></span>");
        var noteLine = "";
        if (a && isXh(a)) {
          /* The Allocated column already says who and what. */
          noteLine = RSX.crossHireResolved(a) ? "" : '<div class="js-xhire-note missing">Cross-hire supplier not recorded</div>';
        } else if (a && a.allocation_status === "cross_hire_required") {
          var xn = (a.override_note || a.notes || "").trim();
          noteLine = xn ? '<div class="js-xhire-note">Cross-hire: ' + esc(xn) + "</div>"
                        : '<div class="js-xhire-note missing">Cross-hire supplier not recorded</div>';
        } else if (a && (a.notes || "").trim()) {
          noteLine = '<div class="js-xhire-note">' + esc(a.notes) + "</div>";
        }
        var unitLine = req.kind === "generator" ? unitPeriodLine(req.period, bk || booking) : "";
        html += '<tr' + (req.kind === "generator" ? ' data-slot-row="' + idx + '"' : "") + (a && isXh(a) ? ' class="is-xhire"' : "") + '><td data-label="Item" class="js-td-rich"><div class="js-cell">' + esc(fmtItem(req.label)) + unitLine + noteLine + '</div></td>' +
                '<td class="num" data-label="Req">' + esc(req.qtyRequired) + "</td>" +
                '<td data-label="Allocated" class="js-td-rich"><div class="js-cell">' + allocatedCell + "</div></td>" +
                '<td data-label="Status">' + statusCell + "</td>" +
                '<td class="chk" data-label="Picked">' + pickedCell + "</td>" +
                '<td class="js-actions-col" data-label="">' + actions + "</td></tr>";
      });
      html += "</tbody></table>";
      if (can) html += '<button class="fleet-btn sm ghost js-add-gen" data-act="alloc-gen">+ Add generator</button>';
      if (can) html += '<button class="fleet-btn sm ghost js-add-item" data-act="alloc-stock" data-req="-1">+ Add stock item</button>';
      html += '<div class="rs-line-msg" role="status" aria-live="polite" hidden></div>';

      /* What has been deleted from this job, who by and when, each with the
         way back. On screen only: the printed sheet lists what is going. */
      var goneLines = (job && job.removedLines) || [];
      if (goneLines.length) {
        html += '<div class="rs-removed" aria-label="Lines deleted from this job">' + goneLines.map(function (l) {
          var who = l.by ? "by " + l.by : "";
          var when = l.at && window.NexusJobLines && window.NexusJobLines.fmtWhen ? window.NexusJobLines.fmtWhen(l.at) : "";
          var sig = [who, when].filter(Boolean).join(", ");
          return '<div class="rs-removed-row"><span class="rs-removed-tx"><span class="rs-removed-tag">Deleted</span>' +
            '<span class="rs-removed-what">' + esc(fmtItem(l.text || l.label)) + "</span>" +
            (sig ? '<span class="rs-removed-by">' + esc(sig) + "</span>" : "") + "</span>" +
            (can && window.NexusJobLines ? '<button type="button" class="fleet-btn xs ghost js-line-back" data-act="line-restore" data-key="' + esc(l.key) + '">Put back</button>' : "") +
            "</div>";
        }).join("") +
          '<div class="rs-removed-foot">Taken off this jobsheet only. The deal and its quote in Nexy are unchanged.</div></div>';
      }

      /* alerts */
      var genAlloc = st.genAlloc;
      if (genAlloc && genAlloc.allocation_status === "conflict")
        html += '<div class="rs-alert crit">Conflict: this generator overlaps another booking. Choose another fleet # or cross-hire.</div>';
      /* Only a cross-hire still missing its supplier asks for anything. The
         settled ones are summed up instead: who is supplying what, and (to a
         staff browser, never on paper) what it costs. */
      var liveX = allocations.filter(function (a) { return isLiveAlloc(a) && a.allocation_status === "cross_hire_required"; });
      if (liveX.some(function (a) { return !(RSX.crossHireResolved && RSX.crossHireResolved(a)); }))
        html += '<div class="rs-alert warn">Cross-hire required: say who is supplying it. Tap <strong>Edit</strong> on the row.</div>';
      html += crossHireSummary(liveX.filter(function (a) { return isXh(a) && RSX.crossHireResolved(a); }), st);
      html += crossHiredGearBlock(bk || booking);
      /* Service: said, never asked for. Justin, 3 Dec 2026: "if a generator
         is to be picked and it is overdue for a service, create a warning
         only, no notes required." This was a red line demanding an override
         note, for the first unit only. Now every unit on the job that is
         overdue or due soon gets one amber line, and nothing waits on it:
         allocate, pick and mark ready all go ahead. */
      var svcSaid = {};
      (st.requirements || []).forEach(function (req) {
        var a = req.alloc;
        if (req.kind !== "generator" || !a || isXh(a)) return;
        if (window.NexusResourcing && window.NexusResourcing.isReturned && window.NexusResourcing.isReturned(a)) return;
        var svc = serviceOf(a);
        var fleet = String((a.asset && a.asset.fleet_number) || a.fleet_number || "").replace(/^#+/, "").trim();
        if (!svc || svcSaid[fleet || a.allocation_id]) return;
        svcSaid[fleet || a.allocation_id] = true;
        if (svc.state === "overdue") {
          html += '<div class="rs-alert warn js-svc-warn" data-fleet="' + esc(fleet) + '">' + esc(svcWarnText(fleet, svc)) +
            ' <span class="rs-alert-sub">Warning only. It can still be picked and sent.</span></div>';
        } else if (svc.state === "due_soon") {
          html += '<div class="rs-alert warn js-svc-soon" data-fleet="' + esc(fleet) + '">' + esc(fleet ? "#" + fleet : "This generator") +
            " is due for service in " + esc(svc.hoursUntilDue) + " h.</div>";
        }
      });

      /* engine hours & fuel — PER GENERATOR (aligned table; each unit records its own) */
      // Live rows only: a released unit is off the job and must not get an
      // engine-hours row on the sheet.
      var genAllocs = (allocations || []).filter(function (a) { return a.asset_id && a.asset && isLiveAlloc(a); })
        .sort(function (x, y) { return String(x.asset.fleet_number == null ? "" : x.asset.fleet_number).localeCompare(String(y.asset.fleet_number == null ? "" : y.asset.fleet_number), undefined, { numeric: true }); });
      var latestByAsset = {};
      (engineHours || []).forEach(function (r) { if (r.asset_id && !latestByAsset[r.asset_id]) latestByAsset[r.asset_id] = r; });
      var anyRefuel = false;
      /* Auto On-Hire (Nexy) puts a unit on hire on its start day with the
         figures the yard would have written: hours out from its last return,
         fuel out full. Those are assumptions until somebody types over them,
         so the sheet marks them. Saving the row replaces them, here and in
         Nexy; the mark goes with them. */
      var anyAuto = false;
      if (genAllocs.length) {
        var genRows = genAllocs.map(function (a) {
          var L = latestByAsset[a.asset_id] || {};
          var isAuto = L.hours_in == null && String(L.recorded_by || "").trim().toLowerCase() === AUTO_ONHIRE_BY.toLowerCase();
          if (isAuto) anyAuto = true;
          /* Columns first, note second, one reader for both (see lib/fuel.js). */
          var fuel = window.NexusFuel ? window.NexusFuel.readingOf(L) : { fuelOut: null, fuelReturn: null, refuel: null };
          var fO = fuel.fuelOut, fR = fuel.fuelReturn;
          var rq = fuel.refuel === true;
          if (rq) anyRefuel = true;
          var kva = a.asset.generator_size_kva != null ? (a.asset.generator_size_kva + " kVA") : "";
          var cur = a.asset.current_engine_hours != null ? a.asset.current_engine_hours : "—";
          var d = can ? "" : " disabled";
          return '<div class="rs-grow rs-gen" data-asset="' + esc(a.asset_id) + '" data-fleet="' + esc(a.asset.fleet_number || "") + '"' +
              (isAuto ? ' data-auto="1" data-auto-o="' + esc(L.hours_out != null ? L.hours_out : "") + '" data-auto-fo="' + esc(fO != null ? fO : "") + '"' : "") + '>' +
              '<span class="rs-gc rs-gc-unit"><span class="rs-gen-fleet">#' + esc(String(a.asset.fleet_number == null ? "" : a.asset.fleet_number).replace(/^#+/, "")) + '</span>' + (kva ? '<span class="rs-gen-kva">' + esc(kva) + '</span>' : "") +
                (isAuto ? '<span class="alloc-badge auto" title="' + esc(L.notes || "Assumed by Auto On-Hire: hours out from the last return, fuel out full.") + '">Auto</span>' : "") + '</span>' +
              '<span class="rs-gc rs-gc-now" data-label="Now">' + esc(cur) + ' h</span>' +
              '<span class="rs-gc" data-label="Hrs out"><input type="number" min="0" inputmode="decimal" class="rsg-out"' + d + ' value="' + esc(L.hours_out != null ? L.hours_out : "") + '" /></span>' +
              '<span class="rs-gc" data-label="Hrs in"><input type="number" min="0" inputmode="decimal" class="rsg-in"' + d + ' value="' + esc(L.hours_in != null ? L.hours_in : "") + '" /></span>' +
              '<span class="rs-gc rs-gc-run" data-label="Run"><output class="rsg-run">' + esc(L.runtime_hours != null ? L.runtime_hours : "—") + '</output></span>' +
              '<span class="rs-gc" data-label="Fuel out %"><input type="number" min="0" max="100" step="5" inputmode="numeric" class="rsg-fout"' + d + ' value="' + esc(fO != null ? fO : "") + '" placeholder="%" /></span>' +
              '<span class="rs-gc" data-label="Return %"><input type="number" min="0" max="100" step="5" inputmode="numeric" class="rsg-fret"' + d + ' value="' + esc(fR != null ? fR : "") + '" placeholder="%" /></span>' +
              '<span class="rs-gc rs-gc-refuel" data-label="Refuel"><label class="rs-toggle"><input type="checkbox" class="rsg-refuel"' + (rq ? " checked" : "") + d + ' /><span class="rs-toggle-track"><span class="rs-toggle-thumb"></span></span><span class="rs-toggle-text rsg-refuel-txt">' + (rq ? "Yes" : "No") + '</span></label></span>' +
              '<span class="rsg-err" hidden></span>' +
            '</div>';
        }).join("");
        html += '<div class="rs-gens-head"><span class="rs-gens-title">Engine hours &amp; fuel</span>' +
          (can && genAllocs.length > 1 ? '<button class="fleet-btn xs ghost" id="rsCopyFuel" type="button" title="Copy the first unit fuel-out % to every generator">Same fuel-out for all</button>' : "") + '</div>';
        html += '<div class="rs-gtable">' +
          '<div class="rs-grow rs-ghead">' +
            '<span class="rs-gc rs-gc-unit">Unit</span><span class="rs-gc rs-gc-now">Now</span>' +
            '<span class="rs-gc">Hrs out</span><span class="rs-gc">Hrs in</span><span class="rs-gc rs-gc-run">Run</span>' +
            '<span class="rs-gc">Fuel out</span><span class="rs-gc">Return</span><span class="rs-gc rs-gc-refuel">Refuel</span>' +
          '</div>' + genRows + '</div>';
        html += (can ? '<div class="rs-save-row"><span class="rs-save-hint">Each generator saves its own hours &amp; fuel</span>' +
          '<button class="fleet-btn sm" id="rsHoursSave">Save all hours &amp; fuel</button></div>' : "");
        if (anyRefuel) html += '<div class="rs-alert warn">⛽ Ongoing onsite refuelling required — schedule refuelling visits for this hire.</div>';
        if (anyAuto) html += '<div class="rs-auto-note">Auto On-Hire put the units marked <span class="alloc-badge auto">Auto</span> on hire on the start day: hours out from each unit\'s last return, fuel out at 100%. Type over them and save if the meter says otherwise.</div>';
      } else {
        /* Nothing on the board to record against. When the job's unit was
           allocated in Nexy, say that, and how to record on it: "Allocate a
           generator" under a row that reads Allocated was the board
           contradicting itself (Justin, 30 Nov 2026: "I have allocated the
           #351"). */
        var nexyOnly = (st.requirements || []).filter(function (r) { return r.kind === "generator" && r.alloc && r.alloc.source === "crm" && !r.alloc.allocation_id; })
          .map(function (r) { return "#" + String(r.alloc.fleet_number || (r.alloc.asset && r.alloc.asset.fleet_number) || "").replace(/^#+/, ""); });
        if (nexyOnly.length) {
          var who = nexyOnly.length === 1 ? nexyOnly[0] + " is" : nexyOnly.slice(0, -1).join(", ") + " and " + nexyOnly[nexyOnly.length - 1] + " are";
          html += '<div class="rs-note rs-note-nexy">' + esc(who) + " on this job from Nexy. " +
            (can ? "Tap <strong>Allocate on board</strong>, or tick Picked, to record engine hours &amp; fuel here."
                 : "Engine hours &amp; fuel are recorded here once " + (nexyOnly.length === 1 ? "it is" : "they are") + " allocated on the board.") + "</div>";
        } else {
          html += '<div class="rs-note">Allocate a generator to record engine hours &amp; fuel.</div>';
        }
      }

      box.innerHTML = html;
      wireResourcing(box, bk || booking, genAlloc, st);
    }).catch(function (e) {
      var box = container.querySelector(".js-resourcing");
      if (box) box.innerHTML = '<div class="rs-note">Couldn’t load resourcing: ' + esc(e.message) + "</div>";
    });
  }

  /* The line under the equipment table that says a delete or a put back did
     not happen, and why. Empty text clears it. */
  function lineMsg(box, text, kind) {
    var el = box && box.querySelector(".rs-line-msg");
    if (!el) return;
    el.hidden = !text;
    el.textContent = text || "";
    el.className = "rs-line-msg" + (kind ? " " + kind : "");
  }

  /* Every other Delete and Put back on the sheet that is not already waiting. */
  function lineButtons(box, except) {
    return [].slice.call(box.querySelectorAll(".js-line-del, .js-line-back")).filter(function (b) { return b !== except && !b.disabled; });
  }

  function wireResourcing(box, booking, genAlloc, st) {
    box.addEventListener("click", function (e) {
      var t = e.target.closest && e.target.closest("[data-act]");
      if (!t) return;
      var act = t.getAttribute("data-act");
      /* The slot's own size and dates: allocating the 35 that goes out on the
         13th checks what is free from the 13th and recommends 35s. */
      var slot = slotFor(st, t.getAttribute("data-slot"));
      if (act === "alloc-gen") openAllocateModal(booking, t.getAttribute("data-alloc") || null, slot);
      else if (act === "offhire-unit") {
        window.NexusOffHire.openReturn(booking.pipedriveDealId, t.getAttribute("data-asset"), function () { reopenJobsheet(booking); });
      }
      else if (act === "xhire-gen") openCrossHireSheet(booking, st, t.getAttribute("data-slot"), null);
      else if (act === "xhire-edit") {
        var xid = t.getAttribute("data-alloc");
        var xa = (((STATE.jobsheet || {})[booking.pipedriveDealId] || {}).allocations || []).filter(function (a) { return String(a.allocation_id) === String(xid); })[0];
        if (xa) openCrossHireSheet(booking, st, t.getAttribute("data-slot"), xa);
      }
      else if (act === "alloc-stock") openAllocateStockModal(booking, Number(t.getAttribute("data-req")), st);
      else if (act === "line-remove") {
        if (!ensureToken()) return;
        /* A second tap is the confirmation. window.confirm cannot be relied
           on inside the CRM frame, and a dialog is a lot to ask of a thumb. */
        if (!t.classList.contains("confirm")) {
          t.classList.add("confirm");
          t.textContent = "Tap again to delete";
          setTimeout(function () {
            if (t.disabled || !t.classList.contains("confirm")) return;
            t.classList.remove("confirm");
            t.textContent = "Delete";
          }, 5000);
          return;
        }
        if (t.disabled) return;                 /* a double tap is one delete */
        /* One at a time: the other Delete and Put back buttons wait until
           this one has saved and the sheet has been redrawn. */
        var others = lineButtons(box, t);
        others.forEach(function (b) { b.disabled = true; });
        t.disabled = true;
        t.textContent = "Deleting\u2026";
        lineMsg(box, "");
        window.NexusJobLines.remove(booking, { kind: t.getAttribute("data-kind"), slot: Number(t.getAttribute("data-slot")), text: t.getAttribute("data-text") }, function (r) {
          if (!r || !r.ok) {
            others.forEach(function (b) { b.disabled = false; });
            t.disabled = false;
            t.classList.remove("confirm");
            t.textContent = "Delete";
            lineMsg(box, "Not deleted. " + ((r && r.error) || "Try again."), "err");
            return;
          }
          reopenJobsheet(booking);              /* the line goes, and its record appears with Put back */
        });
      }
      else if (act === "line-restore") {
        if (!ensureToken()) return;
        if (t.disabled) return;
        var rest = lineButtons(box, t);
        rest.forEach(function (b) { b.disabled = true; });
        t.disabled = true;
        t.textContent = "Putting back\u2026";
        lineMsg(box, "");
        window.NexusJobLines.restore(booking, t.getAttribute("data-key"), function (r) {
          if (!r || !r.ok) {
            rest.forEach(function (b) { b.disabled = false; });
            t.disabled = false;
            t.textContent = "Put back";
            lineMsg(box, "Not put back. " + ((r && r.error) || "Try again."), "err");
            return;
          }
          reopenJobsheet(booking);
        });
      }
      else if (act === "release") {
        if (!ensureToken()) return;
        if (!window.confirm("Release this allocation?\n\nThe generator/stock becomes available for other bookings and this item returns to 'not allocated' on the jobsheet.")) return;
        apiSend("PATCH", "/allocations?id=" + encodeURIComponent(t.getAttribute("data-alloc")), { allocation_status: "released", dispatch_status: "" })
          .then(function (r) {
            if (!r.body.ok) { alert(r.body.error || "Failed to release allocation"); return; }
            reopenJobsheet(booking);
          }).catch(function (err) { alert(err.message); });
      }
      else if (act === "alloc-crm") {
        /* "Allocate on board" on a unit Nexy named: allocate THAT unit, for
           its own dates, through the same save the picker uses. A unit
           overdue for service goes on like any other: the sheet warns, and
           nothing is asked (3 Dec 2026). */
        if (t.disabled) return;   // already on its way: one unit, one board row
        if (!ensureToken()) return;
        var crmFleet = String(t.getAttribute("data-fleet") || "").replace(/^#+/, "").trim();
        if (!crmFleet) { alert("Nexy did not give a fleet number for this unit, so it cannot be matched to a board asset."); return; }
        t.disabled = true;
        nexyUnitAsset(booking, crmFleet, slot)
          .then(function (hit) {
            /* A different size to the one sold is written down, as the picker does. */
            var got = Number(hit.generator_size_kva) || 0, sold = slot && slot.kva ? Number(slot.kva) : 0;
            var subNote = got && sold && got !== sold ? "Size substitution: " + got + " kVA allocated (requested " + sold + " kVA)" : null;
            /* The button stays off until the sheet is redrawn with the board
               row, so a second tap cannot make a second row for one unit. */
            doAllocate(booking, hit.asset_id, subNote, { close: function () {} }, false, null, slot, function () { t.disabled = false; });
          })
          .catch(function (err) { alert(err.message); t.disabled = false; });
      }
      else if (act === "pick-crm") {
        /* The unit is booked in Nexy but has no board allocation to hold the
           pick. Create it from the fleet number Nexy gave us, then pick it.
           The asset id is resolved from /availability rather than guessed
           (nexyUnitAsset, below). If the board has never heard of the unit
           there is nothing to allocate, and that is said plainly rather than
           failing with a foreign key error. */
        if (!ensureToken()) { t.checked = false; return; }
        if (!t.checked) { t.checked = false; return; }   // nothing to un-pick yet
        var fleet = String(t.getAttribute("data-fleet") || "").replace(/^#+/, "").trim();
        if (!fleet) { alert("Nexy did not give a fleet number for this unit, so it cannot be matched to a board asset."); t.checked = false; return; }
        t.disabled = true;
        nexyUnitAsset(booking, fleet, null)
          .then(function (hit) {
            return apiSend("POST", "/allocations", {
              pipedrive_deal_id: booking.pipedriveDealId,
              booking_title: booking.customer || "",
              asset_id: hit.asset_id,
              hire_start: booking.startDate || null,
              hire_end: booking.endDate || null
            });
          })
          .then(function (r) {
            if (!r.body.ok) throw new Error(r.body.error || "Could not allocate this unit on the board.");
            var rec = r.body.allocation || {};
            if (!rec.allocation_id) throw new Error("The board allocation was created but returned no id, so it could not be marked picked.");
            return apiSend("PATCH", "/allocations?id=" + encodeURIComponent(rec.allocation_id), { dispatch_status: "picked" });
          })
          .then(function (r) {
            if (!r.body.ok) throw new Error(r.body.error || "Allocated on the board, but marking it picked failed.");
            reopenJobsheet(booking);
          })
          .catch(function (err) { alert(err.message); t.checked = false; t.disabled = false; });
      }
      else if (act === "pick") {
        if (!ensureToken()) { t.checked = !t.checked; return; }
        var id = t.getAttribute("data-alloc");
        apiSend("PATCH", "/allocations?id=" + encodeURIComponent(id), { dispatch_status: t.checked ? "picked" : "" })
          .then(function (r) {
            if (!r.body.ok) { alert(r.body.error || "Failed to update picked state"); t.checked = !t.checked; return; }
            reopenJobsheet(booking);
          }).catch(function (err) { alert(err.message); t.checked = !t.checked; });
      }
    });

    /* engine hours & fuel — validate + save, PER GENERATOR */
    var genRowEls = [].slice.call(box.querySelectorAll(".rs-gen"));
    var saveBtn = box.querySelector("#rsHoursSave");
    function rowVals(row) {
      var out = row.querySelector(".rsg-out"), inn = row.querySelector(".rsg-in");
      var fout = row.querySelector(".rsg-fout"), fret = row.querySelector(".rsg-fret");
      var refuel = row.querySelector(".rsg-refuel");
      return {
        assetId: row.getAttribute("data-asset"),
        o: out && out.value !== "" ? parseFloat(out.value) : null,
        i: inn && inn.value !== "" ? parseFloat(inn.value) : null,
        fo: fout && fout.value !== "" ? parseFloat(fout.value) : null,
        fr: fret && fret.value !== "" ? parseFloat(fret.value) : null,
        refuel: !!(refuel && refuel.checked),
        hasAny: !!((out && out.value !== "") || (inn && inn.value !== "") || (fout && fout.value !== "") || (fret && fret.value !== "") || (refuel && refuel.checked)),
        row: row
      };
    }
    function validateRow(v) {
      var msg = "";
      if (v.o != null && v.o < 0) msg = "Hours out cannot be negative.";
      else if (v.i != null && v.i < 0) msg = "Hours in cannot be negative.";
      else if (v.o != null && v.i != null && v.i < v.o) msg = "Hours in cannot be less than hours out.";
      else if (v.fo != null && (v.fo < 0 || v.fo > 100)) msg = "Fuel out must be 0–100%.";
      else if (v.fr != null && (v.fr < 0 || v.fr > 100)) msg = "Fuel return must be 0–100%.";
      var errEl = v.row.querySelector(".rsg-err");
      if (errEl) { errEl.hidden = !msg; errEl.textContent = msg; }
      var runEl = v.row.querySelector(".rsg-run");
      if (runEl) runEl.textContent = (!msg && v.o != null && v.i != null) ? String(Math.round((v.i - v.o) * 10) / 10) : "—";
      return !msg;
    }
    function payloadFor(v) {
      /* Typed fields are the record; the note is the human-readable copy of
         the same thing, built by the one function that knows its wording. */
      var reading = { fuelOut: v.fo, fuelReturn: v.fr, refuel: !!v.refuel };
      return {
        asset_id: v.assetId, pipedrive_deal_id: booking.pipedriveDealId,
        hours_out: v.o, hours_in: v.i,
        fuel_out_pct: window.NexusFuel ? window.NexusFuel.pct(v.fo) : v.fo,
        fuel_return_pct: window.NexusFuel ? window.NexusFuel.pct(v.fr) : v.fr,
        ongoing_refuel: !!v.refuel,
        notes: window.NexusFuel ? window.NexusFuel.noteFor(reading) : null
      };
    }
    function saveRow(row, silent) {
      var v = rowVals(row);
      if (!validateRow(v)) return Promise.resolve(false);
      if (!ensureToken()) return Promise.resolve(false);
      return apiSend("POST", "/jobsheet?action=engine-hours", payloadFor(v)).then(function (r) {
        if (!r.body.ok) { if (!silent) alert(r.body.error || "Failed to record hours"); return false; }
        return true;
      }).catch(function (e) { if (!silent) alert(e.message); return false; });
    }
    genRowEls.forEach(function (row) {
      var out = row.querySelector(".rsg-out"), inn = row.querySelector(".rsg-in");
      if (out) out.addEventListener("input", function () { validateRow(rowVals(row)); });
      if (inn) inn.addEventListener("input", function () { validateRow(rowVals(row)); });
      var refuel = row.querySelector(".rsg-refuel");
      if (refuel) refuel.addEventListener("change", function () {
        var txt = row.querySelector(".rsg-refuel-txt"); if (txt) txt.textContent = refuel.checked ? "Refuel" : "No refuel";
        saveRow(row, true);
      });
    });
    var copyBtn = box.querySelector("#rsCopyFuel");
    if (copyBtn) copyBtn.addEventListener("click", function () {
      var first = genRowEls[0] && genRowEls[0].querySelector(".rsg-fout");
      if (!first || first.value === "") return;
      genRowEls.forEach(function (row) { var f = row.querySelector(".rsg-fout"); if (f) f.value = first.value; });
    });
    /* An Auto On-Hire row nobody has changed is not re-saved by "Save all":
       saving it would stamp the assumed figures as if somebody had read them
       off the meter, and drop the Auto mark. Change a figure and it saves. */
    function untouchedAuto(v) {
      var el = v.row;
      if (!el || el.getAttribute("data-auto") !== "1") return false;
      var o = el.getAttribute("data-auto-o"), fo = el.getAttribute("data-auto-fo");
      var same = function (x, y) { return (x == null ? "" : String(x)) === (y == null || y === "" ? "" : String(parseFloat(y))); };
      return same(v.o, o) && same(v.fo, fo) && v.i == null && v.fr == null && !v.refuel;
    }
    if (saveBtn) saveBtn.addEventListener("click", function () {
      var rows = genRowEls.map(rowVals).filter(function (v) { return v.hasAny && !untouchedAuto(v); });
      if (!rows.length) {
        alert(genRowEls.some(function (el) { return el.getAttribute("data-auto") === "1"; })
          ? "Nothing changed. The Auto figures stay as they are until you type over them."
          : "Enter hours or fuel for at least one generator.");
        return;
      }
      for (var k = 0; k < rows.length; k++) { if (!validateRow(rows[k])) return; }
      if (!ensureToken()) return;
      saveBtn.disabled = true; saveBtn.textContent = "Saving…";
      Promise.all(rows.map(function (v) {
        return apiSend("POST", "/jobsheet?action=engine-hours", payloadFor(v)).then(function (r) { return !!(r.body && r.body.ok); });
      })).then(function (results) {
        saveBtn.disabled = false; saveBtn.textContent = "Save all hours & fuel";
        var failed = results.filter(function (ok) { return !ok; }).length;
        if (failed) alert(failed + " generator(s) failed to save. Please retry.");
        reopenJobsheet(booking);
      }).catch(function (e) { saveBtn.disabled = false; saveBtn.textContent = "Save all hours & fuel"; alert(e.message); });
    });
  }

  /* One generator slot's own hire period, under its Item on the jobsheet:
       Thu 13 Nov -> Sun 16 Nov · 4 days        [Goes out Thu 13 Nov]
       Starts 3 days after the job
       Sold for Thu 13 Nov -> Sun 16 Nov, booked in Nexy from Tue 10 Nov.
     Only the first line shows when the unit simply runs with the job. */
  function unitPeriodLine(p, booking) {
    var RS = window.NexusResourcing;
    if (!p || !p.start || !RS || !RS.unitRangeText) return "";
    var html = '<div class="js-unit-dates st-' + esc(p.state) + '">' +
      '<span class="ud-range">' + esc(RS.unitRangeText(p)) + "</span>" +
      '<span class="ud-state">' + esc(RS.unitStateText(p)) + "</span></div>";
    var off = p.state === "returned" ? "" : RS.unitOffsetText(p, booking);
    if (off) html += '<div class="js-unit-own">' + esc(off) + "</div>";
    if (p.mismatch && p.sold) {
      var url = (booking && booking.crmUrl) || "";
      var sold = RS.unitRangeText({ start: p.sold.start || p.start, end: p.sold.end || p.plannedEnd, days: null });
      html += '<div class="js-unit-flag">Sold for ' + esc(sold) + ", booked in Nexy " +
        esc(p.start !== (p.sold.start || p.start) ? "from " + RS.fmtUnitDay(p.start) : "to " + RS.fmtUnitDay(p.plannedEnd)) + "." +
        (url ? ' <a href="' + esc(url) + '" target="_blank" rel="noopener">Fix in Nexy</a>' : "") + "</div>";
    }
    return html;
  }

  function allocBadge(status) {
    var map = {
      allocated: ["Allocated", "ab-ok"], proposed: ["Proposed", "ab-prop"],
      conflict: ["CONFLICT", "ab-conflict"], cross_hire_required: ["Cross-hire required", "ab-xhire"],
      released: ["Released", "ab-rel"], cancelled: ["Cancelled", "ab-rel"]
    };
    var m = map[(status || "").toLowerCase()] || [status || "-", ""];
    return '<span class="alloc-badge ' + m[1] + '">' + esc(m[0]) + "</span>";
  }

  function fmtConflict(c) {
    function d(v) { return v ? String(v).slice(0, 10) : "?"; }
    return "on hire to " + esc(window.NexusJobRef ? window.NexusJobRef(c.pipedrive_deal_id) : (c.booking_title || c.pipedrive_deal_id)) + " (" + d(c.hire_start) + " &rarr; " + d(c.hire_end) + ")";
  }

  /* The board's own asset for a unit Nexy named, found by fleet number.
     A Nexy unit's asset_id on the sheet is the synthetic "crm:<fleet>", which
     is not a real row, so the asset is looked up from /availability for the
     window it is going out for (the slot's own dates when it has them).
     Rejects, in words, when the board holds no unit with that number. */
  function nexyUnitAsset(booking, fleet, slot) {
    var norm = function (v) { return String(v == null ? "" : v).replace(/^#+/, "").trim().toLowerCase(); };
    var want = norm(fleet);
    return apiGet("/availability?start=" + encodeURIComponent((slot && slot.start) || booking.startDate || "") +
           "&end=" + encodeURIComponent((slot && slot.end) || booking.endDate || "") +
           "&dealId=" + encodeURIComponent(booking.pipedriveDealId == null ? "" : booking.pipedriveDealId))
      .then(function (r) {
        var b = r.body || {};
        var hit = null;
        (b.available || []).forEach(function (x) { if (!hit && norm(x.fleet_number) === want) hit = x; });
        // Also the conflicted list: the thing blocking it is usually this
        // very deal's own Nexy booking, so it is exactly the unit we want.
        (b.conflicted || []).forEach(function (c) {
          var x = c.asset || c;
          if (!hit && norm(x.fleet_number) === want) hit = x;
        });
        if (!hit || !hit.asset_id) throw new Error("#" + fleet + " is booked in Nexy but the board has no asset with that fleet number. Run a fleet sync, or allocate a board unit instead.");
        return hit;
      });
  }

  /* A generator requirement's size and own dates, for the allocate flow. */
  function slotFor(st, idx) {
    if (idx == null || idx === "") return null;
    var req = ((st && st.requirements) || [])[Number(idx)];
    if (!req || req.kind !== "generator" || !req.period) return null;
    return { idx: Number(idx), kva: req.period.kva, start: req.period.start, end: req.period.plannedEnd || req.period.end };
  }

  function openAllocateModal(booking, replaceId, slot) {
    if (!ensureToken()) return;
    var size = (slot && slot.kva) || parseGenSize(booking.generatorSize);
    var winStart = (slot && slot.start) || booking.startDate || "";
    var winEnd = (slot && slot.end) || booking.endDate || "";
    var RSx = window.NexusResourcing;
    var winText = RSx && RSx.unitRangeText && slot && slot.start
      ? RSx.unitRangeText({ start: winStart, end: winEnd, days: (RSx.daysBetween(winStart, winEnd) || 0) + 1 })
      : (booking.startDate || "?") + " \u2192 " + (booking.endDate || "?");
    // Fetch ALL available assets for the window (no size filter) — the
    // requested size is a recommendation, not a hard gate: dispatch can
    // allocate a different unit rather than being forced into a cross-hire.
    /* Send the deal, and the row being replaced when this is a "Change". The
       server needs both to avoid reporting this deal's own unit as a conflict
       with itself. */
    var qs = "/availability?start=" + encodeURIComponent(winStart) +
             "&end=" + encodeURIComponent(winEnd) +
             "&dealId=" + encodeURIComponent(booking.pipedriveDealId == null ? "" : booking.pipedriveDealId) +
             (replaceId ? "&ignore=" + encodeURIComponent(replaceId) : "");
    var m = openModal((replaceId ? "Change generator - " : "Allocate generator - ") + jobLabel(booking),
      '<p class="subtle">Required size: <strong>' + esc(size ? size + " kVA" : (booking.generatorSize || "TBC")) + "</strong> &middot; " + esc(winText) + "</p>" +
      '<div id="allocList">Loading available generators&hellip;</div>');
    apiGet(qs).then(function (r) {
      var listEl = m.body.querySelector("#allocList");
      if (r.body.dbConfigured === false) { listEl.innerHTML = "Database not configured."; return; }
      var avail = r.body.available || [], confAll = r.body.conflicted || [];
      // Only show same-size units in the "unavailable" list — every other
      // size that's busy is just noise here.
      var confLive = confAll.filter(function (c) { return !c.retired && String((c.asset && c.asset.status) || "").toLowerCase() !== "retired"; });
      var conf = size ? confLive.filter(function (c) { return Number(c.asset && c.asset.generator_size_kva) === size; }) : confLive;

      var exact = [], others = [];
      avail.forEach(function (a) {
        if (size && Number(a.generator_size_kva) === size) exact.push(a);
        else others.push(a);
      });
      // Alternatives: larger units first (nearest step up — safe substitution),
      // then smaller ones (nearest step down) for dispatch judgement calls.
      others.sort(function (x, y) {
        var xk = Number(x.generator_size_kva) || 0, yk = Number(y.generator_size_kva) || 0;
        if (!size) return xk - yk;
        var xUp = xk >= size ? 0 : 1, yUp = yk >= size ? 0 : 1;
        if (xUp !== yUp) return xUp - yUp;
        return xUp === 0 ? xk - yk : yk - xk;
      });

      function row(a, sub) {
        var kva = Number(a.generator_size_kva) || 0;
        var tag = sub && size ? ' <span class="subtle">(' + (kva > size ? "larger" : "smaller") + " than requested)</span>" : "";
        /* Overdue for service is shown on the unit before it is chosen. It is
           a warning only, so the unit keeps its place and its button. */
        var svcTag = a.service && a.service.state !== "ok" ? " " + svcPill(a.service) : "";
        return '<div class="alloc-opt"><span>#' + esc(a.fleet_number) + " " + esc(a.asset_name) + " (" + esc(a.generator_size_kva) + " kVA)" + tag + svcTag + "</span>" +
          '<button class="fleet-btn sm" data-alloc="' + esc(a.asset_id) + '"' + (sub ? ' data-sub-kva="' + esc(a.generator_size_kva) + '"' : "") + ">Allocate</button></div>";
      }

      var html = "";
      if (!exact.length) {
        html += others.length
          ? '<div class="rs-alert warn">No ' + esc(booking.generatorSize || "matching") + ' generator available &mdash; pick another size below, or mark a cross-hire.</div>'
          : '<div class="rs-alert warn">No generator of any size available &mdash; cross-hire required.</div>';
      }
      exact.forEach(function (a) { html += row(a, false); });
      if (others.length) {
        html += '<div class="subtle" style="margin:8px 0 4px;font-weight:600;text-transform:uppercase;font-size:11px;letter-spacing:.04em;">' +
          (size ? "Other available sizes" : "Available generators") + "</div>";
        others.forEach(function (a) { html += row(a, !!size); });
      }
      if (conf.length) {
        html += '<div class="alloc-conf"><strong>Unavailable:</strong>';
        conf.forEach(function (c) {
          var why, act = "";
          if (c.conflicts && c.conflicts.length) {
            why = c.conflicts.map(fmtConflict).join(", ");
            act = '<button class="fleet-btn sm warn" data-release-alloc="' + esc(c.conflicts[0].allocation_id) + '" title="Release the blocking allocation (use when that deal is cancelled/deleted)">Release</button>';
          }
          else why = "fleet status: " + esc(c.status || c.asset.status || "unavailable");
          html += '<div class="alloc-opt conf"><span>#' + esc(c.asset.fleet_number) + " " + esc(c.asset.asset_name) + " &mdash; " + why + "</span>" + act + "</div>";
        });
        html += "</div>";
      }
      html += '<div class="alloc-opt xhire"><span>No suitable Nexus generator?</span><button class="fleet-btn sm warn" data-xhire="1">Mark cross-hire required</button></div>';
      listEl.innerHTML = html;
      listEl.addEventListener("click", function (e) {
        var b = e.target.closest && e.target.closest("[data-alloc]");
        var x = e.target.closest && e.target.closest("[data-xhire]");
        var rel = e.target.closest && e.target.closest("[data-release-alloc]");
        if (rel) {
          if (!window.confirm("Release this allocation?\n\nOnly do this if the blocking deal is cancelled, deleted or no longer needs the machine.")) return;
          apiSend("PATCH", "/allocations?id=" + encodeURIComponent(rel.getAttribute("data-release-alloc")), { allocation_status: "released", notes: "released from conflict list" })
            .then(function (r2) {
              if (!r2.body.ok) { alert(r2.body.error || "Release failed"); return; }
              m.close();
              openAllocateModal(booking); /* re-query availability */
            }).catch(function (er) { alert(er.message); });
          return;
        }
        if (b) {
          // Different-size allocation: nothing to confirm, because sending
          // another size is ordinary yard work. The substitution is RECORDED
          // against the allocation instead, so the jobsheet trail still shows
          // what actually went against what was sold.
          var subKva = b.getAttribute("data-sub-kva");
          if (subKva) {
            doAllocate(booking, b.getAttribute("data-alloc"), "Size substitution: " + subKva + " kVA allocated (requested " + (size ? size + " kVA" : (booking.generatorSize || "unspecified")) + ")", m, false, replaceId, slot);
            return;
          }
          doAllocate(booking, b.getAttribute("data-alloc"), null, m, false, replaceId, slot);
        }
        else if (x) {
          /* The same sheet as the row's Cross-hire button. A "Change" on a
             unit of ours that turns into a cross-hire releases that unit
             first, so the slot is not counted twice. */
          m.close();
          var stNow = (STATE.jobStatus || {})[booking.pipedriveDealId] || null;
          openCrossHireSheet(booking, stNow, slot ? slot.idx : null, null, replaceId);
        }
      });
    });
  }

  /* ---------- cross-hire: a generator hired in from another supplier ----------
     Justin, 18 Nov 2026: "fix the cross hire allocation, should update the
     'Kennards 60kVA' or what ever the detail is on the fly. make it cool and
     offer to include the cost price".

     This was two window.prompt boxes. Inside the CRM a prompt is silently
     blocked, so the button did nothing there; on the board it saved a row the
     slot never showed. Now it is a sheet: who it comes from, what is coming,
     how many, and if you like what it costs. The row reads "Kennards Hire ·
     60 kVA generator" the moment you save, and the deal in Nexy gets the cost
     so the job's margin counts it. The cost is never printed. */
  var XH_SUGGEST = ["Kennards Hire", "Coates", "Aggreko"];
  var _xhSuppliers = null;   // fetched once per page: suppliers used before

  function xhMoney(n) {
    var v = Number(n);
    if (!isFinite(v)) return "";
    return "$" + v.toLocaleString("en-AU", { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
  }
  function xhDays(n) { return n + " day" + (n === 1 ? "" : "s"); }
  /* A rate over a span of days: part of a week is a week, part of a month
     (30 days) is a month. Same rule as Nexy's crossHireCost. */
  function xhOver(c, unit, days) {
    if (unit === "week") return c * Math.ceil(days / 7);
    if (unit === "month") return c * Math.ceil(days / 30);
    return c * days;
  }
  /* "$180/day ex GST · about $720 for 4 days" */
  function xhCostText(cost, unit, days) {
    if (cost == null || cost === "" || !isFinite(Number(cost))) return "";
    var c = Number(cost);
    if (unit === "total") return xhMoney(c) + " for the hire, ex GST";
    var per = unit === "week" ? "/week" : unit === "month" ? "/month" : "/day";
    var est = days ? xhOver(c, unit, days) : null;
    return xhMoney(c) + per + " ex GST" + (est != null ? " · about " + xhMoney(est) + " for " + xhDays(days) : "");
  }
  function xhEstimate(a, days) {
    if (a.xhire_cost == null || a.xhire_cost === "") return null;
    var c = Number(a.xhire_cost);
    if (!isFinite(c)) return null;
    if (a.xhire_cost_unit === "total") return c;
    if (!days) return null;
    return xhOver(c, a.xhire_cost_unit, days);
  }

  /* The Allocated cell for a cross-hire row. */
  function crossHireCell(a, days) {
    var RS = window.NexusResourcing || {};
    var sup = String(a.xhire_supplier || "").trim();
    var item = String(a.xhire_item || "").trim();
    var legacy = !sup && !item ? (RS.crossHireLabel ? RS.crossHireLabel(a) : String(a.override_note || "")) : "";
    var main = sup || item
      ? (sup ? "<strong>" + esc(sup) + "</strong>" : "") + (item ? " " + esc(item) : "")
      : (legacy ? "<strong>" + esc(legacy) + "</strong>" : '<span class="xh-missing">Supplier not recorded</span>');
    var out = '<span class="xh-alloc"><span class="xh-ico" aria-hidden="true">&#8644;</span><span class="xh-name">' + main + "</span></span>" +
      ' <span class="alloc-badge xh-tag" title="Hired in from another supplier">Cross-hire</span>';
    if (a.xhire_ref) out += '<div class="xh-sub">Ref ' + esc(a.xhire_ref) + "</div>";
    var cost = xhCostText(a.xhire_cost, a.xhire_cost_unit, days);
    if (cost) out += '<div class="xh-sub js-xhire-cost" title="Cost price: inside Nexus only, never printed">' + esc(cost) + "</div>";
    return out;
  }

  /* "Cross-hired: 2 x Kennards Hire (60 kVA generator) · about $1,440 ex GST" */
  function crossHireSummary(rows, st) {
    if (!rows.length) return "";
    var RS = window.NexusResourcing || {};
    var daysOf = {};
    ((st && st.requirements) || []).forEach(function (r) { if (r.alloc && r.alloc.allocation_id) daysOf[r.alloc.allocation_id] = r.period && r.period.days; });
    var groups = {}, order = [], total = 0, priced = 0;
    rows.forEach(function (a) {
      var key = String(a.xhire_supplier || "").trim() || (RS.crossHireLabel ? RS.crossHireLabel(a) : "Cross-hire");
      if (!groups[key]) { groups[key] = { n: 0, items: {} }; order.push(key); }
      groups[key].n++;
      if (a.xhire_item) groups[key].items[a.xhire_item] = true;
      var e = xhEstimate(a, daysOf[a.allocation_id]);
      if (e != null) { total += e; priced++; }
    });
    var parts = order.map(function (k) {
      var items = Object.keys(groups[k].items);
      return (groups[k].n > 1 ? groups[k].n + " x " : "") + esc(k) + (items.length ? " (" + esc(items.join(", ")) + ")" : "");
    });
    return '<div class="xh-summary"><span class="xh-ico" aria-hidden="true">&#8644;</span><span><strong>Cross-hired:</strong> ' + parts.join(" &middot; ") +
      (priced ? '<span class="js-xhire-cost"> &middot; about ' + esc(xhMoney(total)) + " ex GST" + (priced < rows.length ? " (" + priced + " of " + rows.length + " priced)" : "") + "</span>" : "") +
      "</span></div>";
  }

  /* Other gear hired in for the job (set on the deal in Nexy): listed, so the
     yard knows it is coming from a supplier and not off our shelves. */
  function crossHiredGearBlock(booking) {
    var RS = window.NexusResourcing || {};
    var gear = RS.crossHiredGear ? RS.crossHiredGear(booking) : [];
    if (!gear.length) return "";
    return '<div class="xh-gear"><div class="xh-gear-head"><span class="xh-ico" aria-hidden="true">&#8644;</span> Cross-hired gear <span class="xh-gear-src">set in Nexy</span></div><ul>' +
      gear.map(function (g) {
        return '<li' + (g.returned ? ' class="is-back"' : "") + "><span>" + esc(RS.crossHiredGearText(g)) + "</span>" +
          (g.refs.length ? '<small>Ref ' + esc(g.refs.join(", ")) + "</small>" : "") +
          (g.returned ? '<span class="alloc-badge ab-returned">Gone back</span>' : "") + "</li>";
      }).join("") + "</ul></div>";
  }

  /* Pull a supplier and a size out of a note typed before the sheet existed
     ("Kennards 60kVA" -> "Kennards" + 60 kVA), to start the sheet with. */
  function xhFromNote(note) {
    var s = String(note || "").trim();
    var m = /(\d+(?:\.\d+)?)\s*kva/i.exec(s);
    var sup = m ? s.replace(m[0], "").replace(/[\s,\-·]+$/, "").replace(/^[\s,\-·]+/, "").trim() : s;
    return { supplier: sup || s, kva: m ? Number(m[1]) : null };
  }

  function openCrossHireSheet(booking, st, slotIdx, existing, replaceId) {
    if (!ensureToken()) return;
    var RS = window.NexusResourcing || {};
    var reqs = (st && st.requirements) || [];
    var si = slotIdx == null || slotIdx === "" ? null : Number(slotIdx);
    var req = si != null ? reqs[si] : null;
    var period = req && req.period;
    var legacy = existing && !existing.xhire_supplier && !existing.xhire_item ? xhFromNote(existing.override_note || existing.notes) : null;
    var kva = (period && period.kva) || (existing && (Number(existing.xhire_kva) || (RS.allocatedKva && RS.allocatedKva(existing)))) ||
      (legacy && legacy.kva) || parseGenSize(booking.generatorSize) || null;
    var days = (period && period.days) || (RS.daysBetween ? (RS.daysBetween(booking.startDate, booking.endDate || booking.startDate) || 0) + 1 : null);

    /* Open generator slots this cross-hire could fill: the one tapped first,
       then the rest of the same size, so "4 from Kennards" fills four. */
    var open = [];
    if (!existing) {
      if (si != null && req && !req.alloc) open.push(si);
      reqs.forEach(function (r, i) {
        if (i === si || r.kind !== "generator" || r.alloc) return;
        var k = r.period && r.period.kva;
        if (kva && k != null && k !== kva) return;
        open.push(i);
      });
      if (!open.length) open.push(si != null ? si : -1);   // an extra unit beyond what was sold
    }
    var maxQty = existing ? 1 : Math.max(1, open.filter(function (i) { return i >= 0; }).length);

    var v = existing ? {
      supplier: existing.xhire_supplier || (legacy && legacy.supplier) || "",
      item: existing.xhire_item || (kva ? kva + " kVA generator" : "Generator"),
      cost: existing.xhire_cost != null ? String(Number(existing.xhire_cost)) : "",
      unit: existing.xhire_cost_unit || (days && days >= 7 ? "week" : "day"),
      ref: existing.xhire_ref || ""
    } : { supplier: "", item: kva ? kva + " kVA generator" : "Generator", cost: "", unit: days && days >= 7 ? "week" : "day", ref: "" };
    var qty = 1;
    var showCost = !!v.cost;

    var ctx = (req ? fmtItem(req.label) : "Generator" + (kva ? " " + kva + " kVA" : "")) +
      (period && RS.unitRangeText ? " · " + RS.unitRangeText(period) : (booking.startDate ? " · " + booking.startDate + (booking.endDate ? " → " + booking.endDate : "") : ""));
    var unitBtn = function (u, label) { return '<button type="button" class="xh-seg-btn" data-unit="' + u + '" role="radio">' + label + "</button>"; };
    var m = openModal((existing ? "Edit cross-hire - " : "Cross-hire - ") + jobLabel(booking),
      '<div class="xh-sheet">' +
        '<p class="xh-context">' + esc(ctx) + "</p>" +
        '<div class="xh-preview" aria-live="polite">' +
          '<span class="xh-preview-k">On the jobsheet</span>' +
          '<div class="xh-preview-row"><span class="xh-ico" aria-hidden="true">&#8644;</span><span class="xh-preview-text" id="xhPv"></span><span class="alloc-badge ab-xhire-ok">Cross-hired</span></div>' +
          '<div class="xh-preview-cost" id="xhPvCost" hidden></div>' +
        "</div>" +
        '<label class="xh-field"><span>Who is it coming from?</span>' +
          '<input id="xhSup" type="text" autocomplete="off" maxlength="120" placeholder="e.g. Kennards Hire" value="' + esc(v.supplier) + '" /></label>' +
        '<div class="xh-chips" id="xhChips"></div>' +
        '<label class="xh-field"><span>What is coming</span>' +
          '<input id="xhItem" type="text" autocomplete="off" maxlength="120" value="' + esc(v.item) + '" /></label>' +
        (maxQty > 1 ? '<div class="xh-field"><span>How many from them</span><div class="xh-qty">' +
          '<button type="button" class="xh-step" data-step="-1" aria-label="One fewer">&minus;</button><output id="xhQty">1</output>' +
          '<button type="button" class="xh-step" data-step="1" aria-label="One more">+</button>' +
          '<small id="xhQtyHint"></small></div></div>' : "") +
        '<button type="button" class="xh-addcost" id="xhAddCost"' + (showCost ? " hidden" : "") + '>+ Add the cost price</button>' +
        '<div class="xh-costbox" id="xhCostBox"' + (showCost ? "" : " hidden") + ">" +
          '<label class="xh-field"><span>Cost price, ex GST</span><span class="xh-money"><span>$</span>' +
            '<input id="xhCost" type="text" inputmode="decimal" autocomplete="off" placeholder="0" value="' + esc(v.cost) + '" /></span></label>' +
          '<div class="xh-seg" role="radiogroup" aria-label="Cost is">' + unitBtn("day", "per day") + unitBtn("week", "per week") +
            /* Per month is set in Nexy; shown here only when a row already has it, so an edit keeps it. */
            (v.unit === "month" ? unitBtn("month", "per month") : "") + unitBtn("total", "whole hire") + "</div>" +
          '<small class="xh-hint">Inside Nexus only: never printed on the jobsheet or the PDF. It goes onto the deal in Nexy so the job’s margin counts it.</small>' +
        "</div>" +
        '<label class="xh-field"><span>Their booking ref or PO <em>optional</em></span>' +
          '<input id="xhRef" type="text" autocomplete="off" maxlength="60" placeholder="Helps match their invoice to this job" value="' + esc(v.ref) + '" /></label>' +
        '<p class="xh-msg" id="xhMsg" role="status"></p>' +
        '<div class="fm-actions xh-actions">' +
          '<button type="button" class="fleet-btn primary" id="xhSave">' + (existing ? "Save changes" : "Save cross-hire") + "</button>" +
          (existing ? '<button type="button" class="fleet-btn ghost" id="xhSwap">Use one of our units</button>' +
                      '<button type="button" class="fleet-btn danger" id="xhRemove">Remove</button>' : "") +
        "</div>" +
      "</div>");
    m.el.classList.add("xh-modal");
    var $ = function (id) { return m.body.querySelector("#" + id); };
    var sup = $("xhSup"), item = $("xhItem"), cost = $("xhCost"), ref = $("xhRef"), msg = $("xhMsg");
    var busy = false;

    function setMsg(text, kind) { msg.textContent = text || ""; msg.className = "xh-msg" + (kind ? " " + kind : ""); }
    function costValue() {
      var raw = String(cost.value || "").replace(/[$,\s]/g, "");
      if (!raw) return null;
      var n = Number(raw);
      return isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : NaN;
    }
    function paint() {
      var s = sup.value.trim(), it = item.value.trim();
      $("xhPv").innerHTML = (s ? "<strong>" + esc(s) + "</strong>" : '<span class="xh-ghost">Supplier</span>') + (it ? " " + esc(it) : "") +
        (qty > 1 ? ' <span class="xh-times">&times; ' + qty + "</span>" : "");
      var c = showCost ? costValue() : null;
      var pc = $("xhPvCost");
      var text = c != null && !isNaN(c) ? xhCostText(c, v.unit, days) : "";
      if (text && qty > 1 && v.unit !== "total") {
        var each = xhOver(c, v.unit, days || 0);
        if (days) text += " each · about " + xhMoney(each * qty) + " for all " + qty;
      }
      pc.textContent = text;
      pc.hidden = !text;
      m.body.querySelectorAll(".xh-seg-btn").forEach(function (b) {
        var on = b.getAttribute("data-unit") === v.unit;
        b.classList.toggle("on", on);
        b.setAttribute("aria-checked", on ? "true" : "false");
      });
      var qh = $("xhQtyHint");
      if (qh) qh.textContent = "Fills " + qty + " of the " + maxQty + " open " + (kva ? kva + " kVA " : "") + "slot" + (maxQty === 1 ? "" : "s");
      if ($("xhQty")) $("xhQty").textContent = qty;
    }
    function chips(list) {
      var seen = {}, out = [];
      list.concat(XH_SUGGEST).forEach(function (n) {
        var k = String(n || "").trim();
        if (!k || seen[k.toLowerCase()]) return;
        seen[k.toLowerCase()] = true;
        out.push(k);
      });
      $("xhChips").innerHTML = out.slice(0, 8).map(function (n) {
        return '<button type="button" class="xh-chip" data-sup="' + esc(n) + '">' + esc(n) + "</button>";
      }).join("");
    }
    chips(_xhSuppliers || []);
    if (!_xhSuppliers) {
      apiGet("/allocations?xhireSuppliers=1").then(function (r) {
        _xhSuppliers = (r.body && r.body.suppliers) || [];
        if (m.el.parentNode) chips(_xhSuppliers);
      }).catch(function () { _xhSuppliers = []; });
    }

    m.body.addEventListener("input", function () { setMsg(""); paint(); });
    m.body.addEventListener("click", function (e) {
      var c = e.target.closest && e.target.closest(".xh-chip");
      if (c) { sup.value = c.getAttribute("data-sup"); paint(); item.focus(); return; }
      var u = e.target.closest && e.target.closest(".xh-seg-btn");
      if (u) { v.unit = u.getAttribute("data-unit"); paint(); return; }
      var stp = e.target.closest && e.target.closest(".xh-step");
      if (stp) { qty = Math.max(1, Math.min(maxQty, qty + Number(stp.getAttribute("data-step")))); paint(); return; }
    });
    $("xhAddCost").addEventListener("click", function () {
      showCost = true;
      $("xhAddCost").hidden = true;
      $("xhCostBox").hidden = false;
      cost.focus();
      paint();
    });
    m.body.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && e.target && e.target.tagName === "INPUT") { e.preventDefault(); save(); }
    });

    /* The jobsheet rows change as soon as Save is tapped; the server's answer
       then redraws them properly (or says why not). */
    function paintRows(idxs, label) {
      idxs.forEach(function (i) {
        var tr = document.querySelector('.js-resourcing tr[data-slot-row="' + i + '"]');
        if (!tr) return;
        var cells = tr.querySelectorAll("td");
        if (cells[2]) cells[2].innerHTML = '<div class="js-cell"><span class="xh-alloc"><span class="xh-ico" aria-hidden="true">&#8644;</span><span class="xh-name">' + label + '</span></span> <span class="alloc-badge xh-tag">Cross-hire</span></div>';
        if (cells[3]) cells[3].innerHTML = '<span class="alloc-badge ab-xhire-ok">Saving&hellip;</span>';
        tr.classList.add("is-xhire", "is-saving");
      });
    }

    function save() {
      if (busy) return;
      var s = sup.value.trim(), it = item.value.trim();
      if (!s) { setMsg("Say who it is coming from.", "err"); sup.focus(); return; }
      var c = showCost ? costValue() : null;
      if (c !== null && isNaN(c)) { setMsg("The cost price needs to be a dollar amount, like 180 or 1,250.", "err"); cost.focus(); return; }
      var details = {
        xhire_supplier: s,
        xhire_item: it || (kva ? kva + " kVA generator" : "Generator"),
        xhire_kva: kva || null,
        xhire_cost: c,
        xhire_cost_unit: c != null ? v.unit : null,
        xhire_ref: ref.value.trim() || null
      };
      busy = true;
      var btn = $("xhSave");
      btn.disabled = true;
      var label = "<strong>" + esc(s) + "</strong> " + esc(details.xhire_item);
      var nexyFailed = false, nexySaved = false;
      var noteNexy = function (r) { if (r && r.body) { if (r.body.nexy === "failed") nexyFailed = true; if (r.body.nexy === "saved") nexySaved = true; } };
      var chain;
      if (existing) {
        paintRows([si], label);
        setMsg("Saving…");
        chain = apiSend("PATCH", "/allocations?id=" + encodeURIComponent(existing.allocation_id), details).then(function (r) {
          if (!r.body.ok) throw new Error(r.body.error || "The cross-hire did not save.");
          noteNexy(r);
        });
      } else {
        var targets = open.slice(0, qty);
        paintRows(targets.filter(function (i) { return i >= 0; }), label);
        var first = replaceId
          ? apiSend("PATCH", "/allocations?id=" + encodeURIComponent(replaceId), { allocation_status: "released", dispatch_status: "" }).then(function (r) {
              if (!r.body.ok) throw new Error(r.body.error || "The unit it replaces could not be released.");
            })
          : Promise.resolve();
        chain = targets.reduce(function (p, i, n) {
          return p.then(function () {
            setMsg(targets.length > 1 ? "Saving " + (n + 1) + " of " + targets.length + "…" : "Saving…");
            var sl = i >= 0 ? slotFor(st, i) : null;
            return apiSend("POST", "/allocations", Object.assign({
              pipedrive_deal_id: booking.pipedriveDealId,
              booking_title: booking.customer || "",
              asset_id: null,
              allocation_status: "cross_hire_required",
              hire_start: (sl && sl.start) || booking.startDate || null,
              hire_end: (sl && sl.end) || booking.endDate || null
            }, details)).then(function (r) {
              if (!r.body.ok) throw new Error(r.body.error || "The cross-hire did not save.");
              noteNexy(r);
            });
          });
        }, first);
      }
      chain.then(function () {
        _xhSuppliers = null;   // the new supplier is a suggestion next time
        setMsg(nexyFailed
          ? "Saved on the jobsheet. Nexy did not answer, so the deal’s cross-hire list is not updated yet: open this and save again in a minute."
          : "Saved" + (nexySaved ? ", and on the deal in Nexy" : "") + ".", nexyFailed ? "warn" : "ok");
        reopenJobsheet(booking);
        if (!nexyFailed) setTimeout(m.close, 700);
        else { busy = false; btn.disabled = false; }
      }).catch(function (err) {
        busy = false;
        btn.disabled = false;
        setMsg(err.message || String(err), "err");
        reopenJobsheet(booking);   // what did save shows; what did not, does not
      });
    }
    $("xhSave").addEventListener("click", save);

    if (existing) {
      $("xhRemove").addEventListener("click", function () {
        if (busy) return;
        if (!$("xhRemove").classList.contains("confirm")) {
          /* No window.confirm: it is blocked inside the CRM, where it would
             answer "no" by itself. A second tap is the confirmation. */
          $("xhRemove").classList.add("confirm");
          $("xhRemove").textContent = "Tap again to remove";
          return;
        }
        busy = true;
        setMsg("Removing…");
        apiSend("PATCH", "/allocations?id=" + encodeURIComponent(existing.allocation_id), { allocation_status: "released", dispatch_status: "" }).then(function (r) {
          if (!r.body.ok) throw new Error(r.body.error || "It did not remove.");
          m.close();
          reopenJobsheet(booking);
        }).catch(function (err) { busy = false; setMsg(err.message || String(err), "err"); });
      });
      $("xhSwap").addEventListener("click", function () {
        m.close();
        openAllocateModal(booking, existing.allocation_id, si != null ? slotFor(st, si) : null);
      });
    }

    paint();
    setTimeout(function () { (v.supplier ? item : sup).focus(); }, 30);
  }

  /* onFail (optional) is called whenever the allocation did not go through,
     so a one-tap caller can give its button back. On success the sheet is
     redrawn, so there is nothing to give back. */
  function doAllocate(booking, assetId, overrideNote, modal, crossHire, replaceId, slot, onFail) {
    var payload = { pipedrive_deal_id: booking.pipedriveDealId, booking_title: booking.customer || "", asset_id: assetId || null,
      hire_start: (slot && slot.start) || booking.startDate || null, hire_end: (slot && slot.end) || booking.endDate || null, override_note: overrideNote || null };
    if (crossHire) payload.allocation_status = "cross_hire_required";
    var failed = function () { if (typeof onFail === "function") onFail(); };
    // Change = replace THIS slot's unit (PATCH the row); Allocate / Add = a new
    // row (POST). The DB has no one-per-deal cap, so a deal holds many gensets.
    function send() {
      return replaceId
        ? apiSend("PATCH", "/allocations?id=" + encodeURIComponent(replaceId), payload)
        : apiSend("POST", "/allocations", payload);
    }
    /* An overdue unit is allocated like any other. The server sends the
       warning back with the allocation and the sheet shows it under the
       table; there is no note to type (Justin, 3 Dec 2026). */
    send().then(function (r) {
      if (!r.body.ok) {
        alert(r.body.error || "Allocation failed");
        failed();
        return;
      }
      modal.close();
      reopenJobsheet(booking);
    }).catch(function (e) { alert(e.message); failed(); });
  }

  /* The job as people say it: "NEX-1521 - Acme", never the raw deal cuid. */
  function jobLabel(booking) {
    var id = booking && booking.pipedriveDealId;
    var ref = window.NexusJobRef ? window.NexusJobRef(id)
      : (booking && booking.jobNumber) || ("JOB-" + (String(id || "").replace(/[^A-Za-z0-9]/g, "").slice(-6).toUpperCase() || "NEW"));
    return booking && booking.customer ? ref + " - " + booking.customer : ref;
  }

  /* Allocate a non-serialised stock quantity against the booking.
     The list says what is FREE for this job's dates, not just what we own,
     using the same rule the save uses to decide cross-hire - so "1 free" in
     the list is never followed by "cross-hire required" on save. */
  function openAllocateStockModal(booking, reqIdx, st) {
    if (!ensureToken()) return;
    var req = (st && st.requirements || [])[reqIdx] || null;
    var existing = req && req.alloc;
    var from = String(booking.startDate || "").slice(0, 10);
    var to = String(booking.endDate || booking.startDate || "").slice(0, 10);
    var fmt = function (iso) {
      if (!iso) return "?";
      var p = iso.split("-");
      var mon = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][Number(p[1]) - 1] || "";
      return Number(p[2]) + " " + mon;
    };
    var window_ = from ? (from === to ? fmt(from) : fmt(from) + " to " + fmt(to)) : "no dates yet";
    var m = openModal("Allocate stock - " + jobLabel(booking),
      '<p class="subtle">' + (req ? "Requirement: <strong>" + esc(req.label) + "</strong> &middot; " : "Add a stock item to this job &middot; ") + esc(window_) + "</p>" +
      '<div id="stockAllocBody">Loading stock&hellip;</div>');
    var qs = "/stock" + (from ? "?from=" + encodeURIComponent(from) + "&to=" + encodeURIComponent(to) +
      (existing && existing.allocation_id ? "&ignore=" + encodeURIComponent(existing.allocation_id) : "") : "");
    apiGet(qs).then(function (r) {
      var body = m.body.querySelector("#stockAllocBody");
      if (!r.body || r.body.ok === false) { body.innerHTML = '<p style="color:var(--danger)">Could not load stock: ' + esc((r.body && r.body.error) || "the server did not answer") + ". Close and try again.</p>"; return; }
      var items = (r.body.stock || r.body.items || []).filter(function (s) { return (s.status || "").toLowerCase() !== "retired"; });
      if (!items.length) { body.innerHTML = "No stock items yet. Add them in the CRM's Bulk stock register (Equipment &rarr; Bulk stock) and they appear here within a minute."; return; }
      var free = function (s) { return s._free != null ? Number(s._free) : (s._available != null ? Number(s._available) : Number(s.total_quantity) || 0); };

      var match = null;
      if (req) {
        var want = req.label.toLowerCase();
        items.forEach(function (s) { if (!match && want.indexOf(String(s.item_name || "").toLowerCase()) !== -1) match = s; });
        if (!match) items.forEach(function (s) { if (!match && String(s.item_name || "").toLowerCase().split(" ")[0] && want.indexOf(String(s.item_name || "").toLowerCase().split(" ")[0]) !== -1) match = s; });
      }
      if (existing && existing.stock_item_id) items.forEach(function (s) { if (s.stock_item_id === existing.stock_item_id) match = s; });

      // Group by category; within a group, what is free first, then by name.
      var groups = {};
      items.forEach(function (s) { var c = s.category || "Other"; (groups[c] = groups[c] || []).push(s); });
      var opt = function (s) {
        var f = free(s), own = Number(s.total_quantity) || 0;
        var tag = from ? (f > 0 ? f + " free of " + own : "none free, cross-hire") : "own " + own;
        return '<option value="' + esc(s.stock_item_id) + '"' + (match && match.stock_item_id === s.stock_item_id ? " selected" : "") + ">" +
               esc(s.item_name) + " · " + esc(tag) + "</option>";
      };
      var opts = Object.keys(groups).sort().map(function (c) {
        var list = groups[c].slice().sort(function (a, b) { return (free(b) > 0) - (free(a) > 0) || String(a.item_name).localeCompare(String(b.item_name)); });
        return '<optgroup label="' + esc(c) + '">' + list.map(opt).join("") + "</optgroup>";
      }).join("");

      body.innerHTML =
        '<div class="fm-row"><label>Stock item</label><select id="saItem">' + opts + "</select></div>" +
        '<div class="fm-row"><label>Quantity</label><input type="number" id="saQty" min="1" inputmode="numeric" value="' + esc(existing ? existing.quantity_required : (req ? req.qtyRequired : 1)) + '" /></div>' +
        '<div id="saHint" class="subtle" style="margin:-4px 0 10px;font-size:13px"></div>' +
        '<div class="fm-row"><label>Cross-hire supplier / item notes <span class="fm-optional">(required if stock is short)</span></label>' +
        '<input type="text" id="saNotes" placeholder="e.g. Coates Eltham, 95mm set x1" value="' + esc(existing && existing.notes ? existing.notes : "") + '" /></div>' +
        '<button class="fleet-btn primary" id="saGo">Allocate quantity</button>';

      var byId = {};
      items.forEach(function (s) { byId[s.stock_item_id] = s; });
      var sel = body.querySelector("#saItem"), qtyEl = body.querySelector("#saQty"), hint = body.querySelector("#saHint"), notesEl = body.querySelector("#saNotes");
      function refreshHint() {
        var s = byId[sel.value]; if (!s) { hint.textContent = ""; return; }
        var f = free(s), need = Math.max(1, Number(qtyEl.value) || 1), own = Number(s.total_quantity) || 0;
        if (!from) { hint.textContent = "This job has no dates yet, so availability cannot be checked. We own " + own + "."; hint.style.color = ""; return; }
        if (need <= f) {
          hint.textContent = "✓ " + f + " of " + own + " free for " + window_ + ".";
          hint.style.color = "var(--success, #20a052)";
          notesEl.placeholder = "e.g. Bay 3, spare lugs";
        } else {
          hint.textContent = "Short " + (need - f) + " for " + window_ + " (" + f + " of " + own + " free). Put the cross-hire supplier in the notes.";
          hint.style.color = "var(--warning, #e8920c)";
          notesEl.placeholder = "e.g. Coates Eltham, " + String(s.item_name) + " x" + (need - f);
        }
      }
      sel.addEventListener("change", refreshHint);
      qtyEl.addEventListener("input", refreshHint);
      refreshHint();

      var go = body.querySelector("#saGo");
      go.addEventListener("click", function () {
        var qty = Number(qtyEl.value) || 0;
        if (qty < 1) { hint.textContent = "Quantity must be at least 1."; hint.style.color = "var(--danger, #dc2626)"; qtyEl.focus(); return; }
        var notesVal = (notesEl.value || "").trim();
        var s = byId[sel.value];
        if (from && s && qty > free(s) && !notesVal) {
          hint.textContent = "Short " + (qty - free(s)) + ". Add the cross-hire supplier in the notes first.";
          hint.style.color = "var(--danger, #dc2626)";
          notesEl.focus();
          return;
        }
        go.disabled = true; go.textContent = "Allocating…";
        var payload = { pipedrive_deal_id: booking.pipedriveDealId, booking_title: [booking.jobNumber, booking.customer].filter(Boolean).join(" "),
                        stock_item_id: sel.value,
                        quantity_required: qty, quantity_allocated: qty, notes: notesVal || null,
                        hire_start: booking.startDate || null, hire_end: booking.endDate || null };
        var p = existing
          ? apiSend("PATCH", "/allocations?id=" + encodeURIComponent(existing.allocation_id), payload)
          : apiSend("POST", "/allocations", payload);
        p.then(function (r2) {
          if (!r2.body.ok) { go.disabled = false; go.textContent = "Allocate quantity"; hint.textContent = r2.body.error || "Allocation failed."; hint.style.color = "var(--danger, #dc2626)"; return; }
          var rec = r2.body.allocation;
          if (rec && rec.allocation_status === "cross_hire_required" && !notesVal) {
            var supplier = window.prompt("Not enough Nexus stock for these dates (shortage " + rec.cross_hire_qty + ").\nEnter the cross-hire supplier name + notes:", "");
            if (supplier && supplier.trim()) {
              apiSend("PATCH", "/allocations?id=" + encodeURIComponent(rec.allocation_id), { notes: supplier.trim() })
                .then(function () { m.close(); reopenJobsheet(booking); });
              return;
            }
            alert("Recorded as CROSS-HIRE REQUIRED. Add the supplier in the item notes before the job can be marked ready.");
          }
          m.close();
          reopenJobsheet(booking);
        }).catch(function (e2) { go.disabled = false; go.textContent = "Allocate quantity"; hint.textContent = e2.message; hint.style.color = "var(--danger, #dc2626)"; });
      });
    }).catch(function (e) {
      var body = m.body.querySelector("#stockAllocBody");
      if (body) body.innerHTML = '<p style="color:var(--danger)">Could not load stock: ' + esc(e.message) + ". Close and try again.</p>";
    });
  }

  /* Ready for dispatch is a person's call: the sheet says what is still open
     (app.js) and marks the job ready anyway. A unit overdue for service is
     a warning on the sheet, nothing more. */
  /* Released and cancelled rows are still in the cache.
     store.listAllocations has no status filter, so /api/jobsheet hands back
     every row a deal ever had, oldest first. computeJobStatus filters them
     (resourcing-status.js `live`); this did not - so after a generator swap
     "Mark ready for dispatch" PATCHed the RELEASED row, the API happily
     returned ok, and the status the sheet then re-read came from the live row,
     which was still "picked". The button sprang back with no error and the
     truck was never marked ready. */
  function isLiveAlloc(a) {
    var st = String((a && a.allocation_status) || "").toLowerCase();
    return st !== "released" && st !== "cancelled";
  }

  function setDispatchReady(booking, makeReady, done) {
    if (!ensureToken()) return;
    var cache = (STATE.jobsheet || {})[booking.pipedriveDealId] || {};
    /* The ready flag is stored ON the generator's allocation row, so there
       has to be one. A cross-hire row counts: the unit is coming from a
       supplier and has no asset of ours, and a job on a cross-hire could not
       be marked ready at all while this looked only for an asset_id. */
    var genAlloc = (cache.allocations || []).filter(function (a) {
      return (a.asset_id || a.allocation_status === "cross_hire_required") && isLiveAlloc(a);
    })[0];
    if (!genAlloc) { alert("Nothing is allocated to this job yet, so there is nothing to mark ready. Allocate a generator, or record a cross-hire, first."); return; }
    /* A unit overdue for service is marked ready like any other. It used to
       stop here for an override note, typed into a prompt. Justin, 3 Dec
       2026: "create a warning only, no notes required". The warning is the
       amber line under the equipment table; nothing here waits on it. */
    var patch = { dispatch_status: makeReady ? "ready" : "picked" };
    apiSend("PATCH", "/allocations?id=" + encodeURIComponent(genAlloc.allocation_id), patch).then(function (r) {
      if (!r.body.ok) { alert(r.body.error || "Failed to update dispatch state"); return; }
      reopenJobsheet(booking);
      if (done) done();
    }).catch(function (e) { alert(e.message); });
  }

  /* KEEP WHAT SOMEBODY HAS TYPED.
     renderResourcing rebuilds the whole panel from the last SAVED
     engine_hour_records row, and reopenJobsheet runs on every pick, release,
     allocate and stock change. The yard's natural order is: read the meter,
     type 1,284 out and 80% fuel, then tick Picked - and that tick wiped both
     numbers with no warning that anything had been dropped. Capture the
     unsaved values first and put them back after the redraw. */
  function captureHourDrafts() {
    var drafts = {};
    var rows = document.querySelectorAll(".rs-gen");
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var key = row.getAttribute("data-asset");
      if (!key) continue;
      var g = function (sel) { var el = row.querySelector(sel); return el ? el.value : null; };
      var cb = row.querySelector(".rsg-refuel");
      drafts[key] = { out: g(".rsg-out"), inn: g(".rsg-in"), fout: g(".rsg-fout"),
                      fret: g(".rsg-fret"), refuel: cb ? cb.checked : null };
    }
    return drafts;
  }

  function restoreHourDrafts(drafts) {
    if (!drafts) return;
    var rows = document.querySelectorAll(".rs-gen");
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var d = drafts[row.getAttribute("data-asset")];
      if (!d) continue;
      var put = function (sel, v) {
        var el = row.querySelector(sel);
        // Only restore a value the person actually typed; never blank a field
        // the redraw has just filled from the database.
        if (el && v != null && v !== "") el.value = v;
      };
      put(".rsg-out", d.out); put(".rsg-in", d.inn);
      put(".rsg-fout", d.fout); put(".rsg-fret", d.fret);
      var cb = row.querySelector(".rsg-refuel");
      if (cb && d.refuel != null && cb.checked !== d.refuel) {
        cb.checked = d.refuel;
        var txt = row.querySelector(".rsg-refuel-txt");
        if (txt) txt.textContent = d.refuel ? "Yes" : "No";
      }
    }
  }

  function reopenJobsheet(booking) {
    var holder = document.getElementById("jsEquipmentHolder") || document.getElementById("jsResourcingHolder");
    if (!holder) return;
    var drafts = captureHourDrafts();
    var r = renderResourcing(holder, booking);
    if (r && typeof r.then === "function") r.then(function () { restoreHourDrafts(drafts); });
    else restoreHourDrafts(drafts);
  }

  function parseGenSize(s) {
    if (!s) return null;
    var m = String(s).match(/(\d+(\.\d+)?)/);
    return m ? Number(m[1]) : null;
  }

  /* ---------- public API + router ---------- */
  /* Job Control: carry out one proposal a person has just approved. It is the
     same call the Allocate box makes (a new row for an open slot, a PATCH of
     the slot's own row for a swap), so the server's conflict and service
     rules still have the last word. A cross-hire opens the cross-hire sheet
     for the slot, where the supplier and cost are entered. Answers
     done({ ok, error?, opened? }) and never throws. */
  function applyProposal(booking, p, done) {
    done = done || function () {};
    if (!p) { done({ ok: false, error: "Nothing to apply." }); return; }
    if (!guardWrite()) { done({ ok: false, error: "Not signed in for changes.", cancelled: true }); return; }
    var st = (STATE.jobStatus || {})[booking.pipedriveDealId] || null;
    var slot = slotFor(st, Number(p.slot) - 1);
    if (p.kind === "cross_hire") {
      var existing = null;
      if (p.replace_allocation_id && STATE.jobsheet && STATE.jobsheet[booking.pipedriveDealId]) {
        (STATE.jobsheet[booking.pipedriveDealId].allocations || []).forEach(function (a) {
          if (String(a.allocation_id) === String(p.replace_allocation_id)) existing = a;
        });
      }
      openCrossHireSheet(booking, st, Number(p.slot) - 1, existing, p.replace_allocation_id || null);
      done({ ok: true, opened: true });
      return;
    }
    if (!p.asset_id) { done({ ok: false, error: "That proposal names no unit." }); return; }
    var payload = { pipedrive_deal_id: booking.pipedriveDealId, booking_title: booking.customer || "", asset_id: p.asset_id,
      hire_start: (slot && slot.start) || booking.startDate || null, hire_end: (slot && slot.end) || booking.endDate || null,
      override_note: null };
    var req = p.replace_allocation_id
      ? apiSend("PATCH", "/allocations?id=" + encodeURIComponent(p.replace_allocation_id), payload)
      : apiSend("POST", "/allocations", payload);
    req.then(function (r) {
      if (!r.body || !r.body.ok) { done({ ok: false, error: (r.body && r.body.error) || "The allocation was refused." }); return; }
      /* The feed still names the unit that was just swapped out until its
         next refresh, and the sheet would go on warning about a machine that
         is no longer on the job. Take it off this screen's copy now; the next
         feed read is the truth either way, and puts it back if Nexy did not
         take the change. */
      var gone = String(p.replaces || "").replace(/^#+/, "").trim();
      if (p.replace_allocation_id && gone && Array.isArray(booking.allocatedUnits)) {
        booking.allocatedUnits = booking.allocatedUnits.filter(function (u) {
          return String((u && u.fleetNumber) || "").replace(/^#+/, "").trim() !== gone;
        });
      }
      reopenJobsheet(booking);
      done({ ok: true });
    }).catch(function (e) { done({ ok: false, error: (e && e.message) || "The allocation could not be sent." }); });
  }

  window.NexusFleet = {
    renderFleetPage: renderFleetPage,
    renderResourcing: renderResourcing,
    setDispatchReady: setDispatchReady,
    applyProposal: applyProposal,
    ensureToken: ensureToken,
    authHeaders: authHeaders,
    writesEnabled: function () { return !!STATE.writesEnabled; },
    isFleetRoute: function () { return /#\/(fleet|rental-stock|fleet-control)/.test(location.hash); },
    hasToken: hasToken, setToken: setToken
  };

})();
