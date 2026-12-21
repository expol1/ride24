import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";
import { makeSearchMissHandler, normalizeSearchMiss } from "../../supabase/functions/_shared/search-miss-handler.mjs";
const { JSDOM } = await import(process.env.JSDOM_MODULE || "jsdom");
const root = new URL("../../", import.meta.url);
const adminHtml = await readFile(new URL("admin/index.html", root), "utf8");
const adminCode = await readFile(new URL("assets/js/admin-smart-search.js", root), "utf8");
const missCode = await readFile(new URL("assets/js/search-miss.js", root), "utf8");
const home = await readFile(new URL("index.html", root), "utf8");
const snapshot = JSON.parse(await readFile(new URL("maintenance/backups/smart-search-20261020/database-before.json", root)));

function adminFixture({ locations = [], dictionary = [], logs = [] } = {}) {
  const dom = new JSDOM(adminHtml, { url: "https://ride24.pl/admin/", runScripts: "outside-only" });
  const w = dom.window;
  w.HTMLElement.prototype.scrollIntoView = function () {};
  w.confirm = () => true;
  const data = { partner_locations: locations, locations_dictionary: dictionary, smart_search_dismissals: [] };
  const writes = [];
  w.supabaseClient = {
    from(table) {
      let first = 0, last = Infinity, deleting = false;
      const filters = [];
      const chain = {
        select() {
          if (deleting) {
            const deleted = data[table].filter(row => filters.every(fn => fn(row)));
            data[table] = data[table].filter(row => !deleted.includes(row));
            writes.push({ table, action: "delete", deleted });
            return Promise.resolve({ data: structuredClone(deleted), error: null });
          }
          return chain;
        },
        eq(key, value) { filters.push(row => row[key] === value); return chain; },
        delete() { deleting = true; return chain; },
        order() { return chain; },
        range(a, b) { first = a; last = b; return chain; },
        insert(row) {
          const newRow = { ...row, id: String(data[table].length + 1000) };
          if (data[table].some(existing => existing.kind === row.kind && existing.entry_key === row.entry_key))
            return Promise.resolve({ error: { code: "23505" } });
          data[table].push(newRow);
          writes.push({ table, action: "insert", row: newRow });
          return Promise.resolve({ error: null });
        },
        upsert(rows, options) {
          writes.push({ table, rows, options });
          for (const row of rows) {
            const index = data[table].findIndex(old => old.id === row.id);
            if (index < 0) data[table].push(row); else data[table][index] = row;
          }
          return Promise.resolve({ error: null });
        },
        then(resolve, reject) { return Promise.resolve({ data: structuredClone((data[table] || []).filter(row => filters.every(fn => fn(row))).slice(first, last + 1)), error: null }).then(resolve, reject); }
      };
      return chain;
    },
    async rpc(name) { assert.equal(name, "get_top_searches"); return { data: logs, error: null }; }
  };
  w.eval(adminCode);
  return { dom, w, data, writes, el: id => w.document.getElementById(id), close: () => w.close() };
}

test("Every new geographic component and exact pickup name is queued; translated entries are omitted", () => {
  const s = adminFixture();
  const rows = [{ country: "Italy", region: "Lazio", city: "Rome", location_name: "Rome Airport (FCO)" }];
  const queue = s.w.Ride24SmartSearchAdmin.buildQueue(rows, []);
  assert.deepEqual(Array.from(queue, row => row.type).sort(), ["city", "country", "location", "region"]);
  const translated = queue.map((row, index) => ({ id: String(index), category: row.type, name_en: row.name, name_pl: "PL" }));
  assert.equal(s.w.Ride24SmartSearchAdmin.buildQueue(rows, translated).length, 0);
  s.close();
});

test("Categories, countries and missing Polish values do not conceal untranslated names", () => {
  const s = adminFixture();
  const rows = [{ country: "Italy", region: "Rome", city: "Rome", location_name: "Rome - Office" }];
  const dictionary = [{ category: "country", name_en: "Italy", name_pl: "Włochy" },
    { category: "city", name_en: "Rome", name_pl: "Rzym", parent_country_en: "Italy" },
    { category: "region", name_en: "Rome", name_pl: "" }];
  const queue = s.w.Ride24SmartSearchAdmin.buildQueue(rows, dictionary);
  assert.deepEqual(Array.from(queue, row => row.type).sort(), ["location", "region"]);
  assert.equal(s.w.Ride24SmartSearchAdmin.findEntry(dictionary, "Rome", "city", { country: "USA" }), null);
  s.close();
});

test("Partner duplicates create one mapping task, including apostrophes and HTML-shaped names", async () => {
  const s = adminFixture({ locations: [{ city: "Sant'Agata", location_name: '<img src=x onerror="alert(1)">' },
    { city: "Sant'Agata", location_name: '<img src=x onerror="alert(1)">' }] });
  await s.w.loadUnmappedLocations();
  assert.equal(s.el("unmapped-count").textContent, "2");
  assert.equal(s.el("unmapped-locations-tbody").querySelectorAll("img,[onclick]").length, 0);
  const row = [...s.el("unmapped-locations-tbody").rows].find(row => row.textContent.includes("Sant'Agata"));
  row.querySelector("button").click();
  assert.equal(s.el("dict-city-en").value, "Sant'Agata");
  assert.equal(s.el("dict-city-en").readOnly, true);
  s.close();
});

test("Loading all pages finds partner locations beyond the first thousand rows", async () => {
  const s = adminFixture({ locations: Array.from({ length: 1001 }, (_, i) => ({ id: String(i), city: "City " + i })) });
  await s.w.loadUnmappedLocations();
  assert.equal(s.el("unmapped-count").textContent, "1001");
  assert(s.el("unmapped-locations-tbody").textContent.includes("City 1000"));
  s.close();
});

test("Rome → Rzym saves only dictionary data, leaves partner originals intact and clears that queue task", async () => {
  const locations = [{ city: "Rome", location_name: "Rome Airport (FCO)" }];
  const before = JSON.stringify(locations), s = adminFixture({ locations });
  await s.w.loadUnmappedLocations();
  [...s.el("unmapped-locations-tbody").rows].find(row => row.cells[0].textContent === "Rome").querySelector("button").click();
  s.el("dict-city-pl").value = "Rzym"; s.el("dict-keywords").value = "rzim";
  await s.w.addDictionary();
  assert.equal(s.writes.length, 1); assert.equal(s.writes[0].table, "locations_dictionary");
  assert.equal(s.writes[0].rows[0].name_en, "Rome"); assert.equal(s.writes[0].rows[0].name_pl, "Rzym");
  assert.equal(s.el("unmapped-count").textContent, "1");
  assert.equal(JSON.stringify(locations), before);
  s.close();
});

test("Assigning a miss to an existing name updates it and keeps existing aliases and slug", async () => {
  const s = adminFixture({ dictionary: [{ id: "existing", category: "city", name_en: "Rome", name_pl: "Rzym",
    keywords: "eternal city", slug: "rome", parent_country_en: "Italy" }], logs: [{ query: "rzim", count: 4 }] });
  await Promise.all([s.w.loadUnmappedLocations(), s.w.loadSearchLogs()]);
  s.el("search-logs-tbody").querySelector("button").click();
  s.el("dict-existing").value = "existing"; s.w.editSmartDictionary();
  assert.equal(s.el("dict-keywords").value, "eternal city, rzim");
  await s.w.addDictionary();
  assert.equal(s.data.locations_dictionary.length, 1);
  assert.equal(s.writes[0].options.onConflict, "id");
  assert.equal(s.writes[0].rows[0].id, "existing");
  assert.equal(s.writes[0].rows[0].slug, "rome");
  assert.equal(s.writes[0].rows[0].keywords, "eternal city, rzim");
  s.close();
});

test("Admin can dismiss a partner mapping and restore it without editing partner locations", async () => {
  const locations = [{ id: "partner-location", city: "Rome" }];
  const s = adminFixture({ locations });
  await s.w.loadUnmappedLocations();
  const row = [...s.el("unmapped-locations-tbody").rows].find(row => row.cells[0].textContent === "Rome");
  row.querySelectorAll("button")[1].click();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(s.el("unmapped-count").textContent, "0");
  assert.equal(s.data.smart_search_dismissals.length, 1);
  assert.equal(s.data.partner_locations.length, 1);
  assert.equal(s.el("smart-dismissed-count").textContent, "1");
  s.el("smart-dismissed-tbody").querySelector("button").click();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(s.data.smart_search_dismissals.length, 0);
  assert.equal(s.el("unmapped-count").textContent, "1");
  s.close();
});

test("Admin can dismiss a noisy search query without deleting its logs", async () => {
  const logs = [{ query: "rzymmm", count: 8 }];
  const s = adminFixture({ logs });
  await s.w.loadSearchLogs();
  s.el("search-logs-tbody").querySelectorAll("button")[1].click();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(s.el("search-logs-tbody").textContent.includes("rzymmm"), false);
  assert.equal(s.data.smart_search_dismissals[0].kind, "search");
  assert.equal(logs.length, 1);
  s.close();
});

test("Main delete button removes only selected dictionary translation", async () => {
  const dictionary = [{ id: "dictionary-row", category: "city", name_en: "Rome", name_pl: "Rzym",
    keywords: "rzim", slug: "rome" }];
  const s = adminFixture({ locations: [{ id: "location", city: "Rome" }], dictionary });
  await s.w.loadUnmappedLocations();
  s.el("dict-existing").value = "dictionary-row";
  s.w.editSmartDictionary();
  assert.equal(s.el("dict-delete").disabled, false);
  await s.w.deleteSmartDictionary();
  assert.equal(s.data.locations_dictionary.length, 0);
  assert.equal(s.data.partner_locations.length, 1);
  assert.equal(s.el("unmapped-count").textContent, "1");
  assert.equal(s.el("dict-delete").disabled, true);
  s.close();
});

test("Incomplete form performs no writes and shows an actionable error", async () => {
  const s = adminFixture(); s.el("dict-city-en").value = "Rome";
  await s.w.addDictionary();
  assert.equal(s.writes.length, 0); assert.match(s.el("dict-status").textContent, /polskie tłumaczenie/);
  s.close();
});

function loggingFixture({ existing = false, dictionary = [], rateAllowed = true, fail = false } = {}) {
  const calls = [], writes = [];
  const handler = makeSearchMissHandler({ url: "https://example.supabase.co", serviceKey: "server-secret",
    internalSecret: "internal-secret", publicKeys: ["public-key"], fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      const path = new URL(url).pathname;
      if (fail) return new Response("down", { status: 503 });
      if (path.endsWith("/rpc/consume_rate_limit")) return Response.json(rateAllowed);
      if (path.endsWith("/locations_dictionary")) return Response.json(dictionary);
      if (path.endsWith("/partner_locations")) return Response.json(existing ? [{ id: "point" }] : []);
      if (path.endsWith("/search_logs")) { writes.push(JSON.parse(options.body)); return new Response(null, { status: 201 }); }
      throw new Error("Unexpected endpoint");
    }
  });
  function request(query, { origin = "https://ride24.pl", key = "public-key", method = "POST" } = {}) {
    return handler(new Request("https://example.supabase.co/functions/v1/record-search-miss", {
      method, headers: { Origin: origin, apikey: key, "Content-Type": "application/json", "x-forwarded-for": "192.0.2.1" },
      body: ["GET", "OPTIONS"].includes(method) ? undefined : JSON.stringify({ query })
    }));
  }
  return { calls, writes, request };
}

test("Server saves a genuine miss; logs contain the phrase only, without IP, account or credentials", async () => {
  const s = loggingFixture(); const response = await s.request("  Tiranna ");
  assert.equal(response.status, 202); assert.deepEqual(s.writes, [{ query: "tiranna" }]);
  assert.deepEqual(await response.json(), { logged: true });
  const rate = JSON.parse(s.calls[0].options.body);
  assert.match(rate.p_key, /^[0-9a-f]{64}$/); assert(!JSON.stringify(rate).includes("192.0.2.1"));
  assert.equal(rate.p_limit, 30);
});

test("Server rechecks active locations and skips valid names, including expanded dictionary aliases", async () => {
  const s = loggingFixture({ existing: true, dictionary: [{ name_en: "Rome", name_pl: "Rzym", keywords: "rzim, eternal city" }] });
  const response = await s.request("rzim");
  assert.equal(response.status, 200); assert.equal(s.writes.length, 0);
  const url = new URL(s.calls.find(call => call.url.includes("/partner_locations")).url);
  assert.equal(url.searchParams.get("active"), "eq.true");
  assert(url.searchParams.get("or").includes('city.ilike."%rome%"'));
  assert(url.searchParams.get("or").includes('country.ilike."%rzym%"'));
});

test("CORS, public API key and methods are enforced before touching the database", async () => {
  const s = loggingFixture();
  assert.equal((await s.request("tiranna", { key: "wrong" })).status, 401);
  assert.equal((await s.request("tiranna", { origin: "https://evil.example" })).status, 403);
  assert.equal((await s.request("tiranna", { method: "GET" })).status, 405);
  assert.equal((await s.request("tiranna", { method: "OPTIONS" })).status, 204);
  assert.equal(s.calls.length, 0);
});

test("Short inputs and probable personal contact details are not collected", async () => {
  const s = loggingFixture();
  for (const query of ["ab", "a".repeat(81), "person@example.com", "123456789", "+48 123456789", "<script>"]) {
    assert.equal(normalizeSearchMiss(query), null);
    assert.equal((await s.request(query)).status, 400);
  }
  assert.equal(s.calls.length, 0);
  assert.equal(normalizeSearchMiss("  CITTÀ   D’ITALIA "), "città d’italia");
});

test("Rate limits and technical failures never insert a failed-search log", async () => {
  const s = loggingFixture({ rateAllowed: false });
  assert.equal((await s.request("tiranna")).status, 429); assert.equal(s.calls.length, 1); assert.equal(s.writes.length, 0);
  const failed = loggingFixture({ fail: true });
  assert.equal((await failed.request("tiranna")).status, 503); assert.equal(failed.writes.length, 0);
});

test("Client waits for a settled query, cancels intermediate typing and deduplicates per session", async () => {
  const dom = new JSDOM('<input id="smart-search-pickup"><div id="box" class="show"></div>', {
    url: "https://ride24.pl/", runScripts: "outside-only"
  });
  const w = dom.window, timers = new Map(), invocations = [];
  let id = 0;
  w.setTimeout = callback => { timers.set(++id, callback); return id; };
  w.clearTimeout = key => timers.delete(key);
  w.supabaseClient = { functions: { async invoke(name, args) { invocations.push({ name, args }); return { data: { logged: true }, error: null }; } } };
  w.eval(missCode);
  const input = w.document.getElementById("smart-search-pickup"), box = w.document.getElementById("box");
  input.value = "tir"; w.Ride24SearchMiss.schedule("tir", "pickup", box);
  w.Ride24SearchMiss.cancel("pickup"); assert.equal(timers.size, 0);
  input.value = "tiranna"; w.Ride24SearchMiss.schedule("tiranna", "pickup", box);
  const callback = [...timers.values()][0]; timers.clear(); await callback();
  assert.equal(invocations.length, 1); assert.equal(invocations[0].name, "record-search-miss");
  w.Ride24SearchMiss.schedule("tiranna", "pickup", box); assert.equal(timers.size, 0);
  input.value = "varnaa"; w.Ride24SearchMiss.schedule("varnaa", "pickup", box);
  input.value = "varna"; await [...timers.values()][0](); assert.equal(invocations.length, 1);
  for (const query of ["cypr", "paphos", "varna", "Città", "a", "example@test.pl"])
    assert.equal(w.Ride24SearchMiss.normalize(query), normalizeSearchMiss(query));
  w.close();
});

test("Client logging failure does not escape into search flow", async () => {
  const dom = new JSDOM('<input id="smart-search-pickup" value="tiranna"><div id="box" class="show"></div>', { url: "https://ride24.pl/", runScripts: "outside-only" });
  const w = dom.window; let callback;
  w.setTimeout = fn => { callback = fn; return 1; }; w.clearTimeout = () => {};
  w.supabaseClient = { functions: { async invoke() { throw new Error("offline"); } } };
  w.eval(missCode); w.Ride24SearchMiss.schedule("tiranna", "pickup", w.document.getElementById("box"));
  await assert.doesNotReject(callback()); w.close();
});

test("All inline scripts still parse and integration keeps partner return filtering intact", () => {
  for (const [name, html] of [["admin", adminHtml], ["home", home]]) {
    let count = 0;
    for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      if (/\bsrc\s*=|application\/ld\+json|\btype\s*=\s*["']module/.test(match[1])) continue;
      new vm.Script(match[2], { filename: name + "-inline-" + (++count) });
    }
    assert(count > 0);
  }
  assert(home.includes(".in('partner_id', eligiblePickupPartnerIds)"));
  assert(home.includes('window.Ride24SearchMiss?.schedule(query, type, resultsBox)'));
  assert(home.includes("if (dictionaryError)"));
  assert(adminHtml.includes('id="dict-location-pl"'));
  assert.equal(snapshot.dictionary.length, 103);
});


test("Exact country search scopes results before limit and keeps ordinary location and return search", async () => {
  const dictionary = [
    { category: "country", name_en: "Romania", name_pl: "Rumunia", keywords: "" },
    { category: "country", name_en: "Oman", name_pl: "Oman", keywords: "Muscat" },
    { category: "city", name_en: "Muscat", name_pl: "Maskat", keywords: "MCT" }
  ];
  const locations = [
    ...Array.from({ length: 105 }, (_, i) => ({ id: "ro" + i, partner_id: "ro", location_name: "Romania Airport " + i, country: "Romania", city: "City " + i, region: "Region", type: "airport", active: true })),
    { id: "mct", partner_id: "om", location_name: "Muscat International Airport (MCT)", country: "Oman", city: "Muscat", region: "Muscat", type: "airport", active: true },
    { id: "sll", partner_id: "om", location_name: "Salalah International Airport (SLL)", country: "Oman", city: "Salalah", region: "Salalah", type: "airport", active: true },
    { id: "inactive", partner_id: "om", location_name: "Inactive Airport", country: "Oman", city: "Muscat", type: "airport", active: false }
  ];
  const source = home.slice(home.indexOf("    async function fetchSmartLocations("), home.indexOf("    function renderSmartResults("));
  assert(source.includes("async function fetchSmartLocations"));
  let rendered = [];
  const calls = [];
  const db = {
    from(table) {
      let rows = table === "locations_dictionary" ? dictionary : locations;
      const chain = {
        select() { return chain; },
        or(filter) {
          calls.push({ table, filter });
          const conditions = filter.split(",").map(clause => {
            const match = clause.match(/^([a-z_]+)\.ilike\.(.+)$/);
            assert(match, clause);
            const pattern = JSON.parse(match[2]).toLowerCase();
            return row => {
              const value = String(row[match[1]] || "").toLowerCase();
              return pattern.startsWith("%") && pattern.endsWith("%") ? value.includes(pattern.slice(1, -1)) : value === pattern;
            };
          });
          rows = rows.filter(row => conditions.some(fn => fn(row)));
          return chain;
        },
        eq(key, value) { rows = rows.filter(row => row[key] === value); return chain; },
        in(key, values) { rows = rows.filter(row => values.includes(row[key])); return chain; },
        limit(n) { rows = rows.slice(0, n); return chain; },
        then(resolve, reject) { return Promise.resolve({ data: rows, error: null }).then(resolve, reject); }
      };
      return chain;
    }
  };
  const ctx = vm.createContext({
    window: { supabaseClient: db, Ride24LocationNames: { loadDictionary: async () => {}, displayName: item => item.location_name } },
    localStorage: { getItem: () => "pl" },
    lastQueryId: 1, SELECTED_PICKUP: null, console,
    renderSmartResults: rows => { rendered = Array.from(rows); }
  });
  vm.runInContext(source, ctx);
  const box = { innerHTML: "", classList: { add() {}, remove() {} } };
  async function search(query, type = "pickup") {
    rendered = [];
    await ctx.fetchSmartLocations(query, box, type);
    return rendered.map(row => row.id);
  }
  assert.deepEqual((await search("oman")).sort(), ["mct", "sll"]);
  assert.equal(calls.find(call => call.table === "partner_locations").filter, 'country.ilike."Oman"');
  assert((await search("romania")).every(id => id.startsWith("ro")));
  assert((await search("rumunia")).every(id => id.startsWith("ro")));
  assert.deepEqual(await search("mct"), ["mct"]);
  assert.deepEqual(await search("salal"), ["sll"]);
  ctx.SELECTED_PICKUP = locations.find(row => row.id === "mct");
  assert.deepEqual((await search("oman", "drop")).sort(), ["mct", "sll"]);
  assert.deepEqual(await search("romania", "drop"), []);
});


// Exercise actual homepage code with its real DOM, without any production network calls.
function returnSwitchFixture() {
  const dom = new JSDOM(home, { url: "https://ride24.pl/", runScripts: "outside-only" });
  const w = dom.window, el = id => w.document.getElementById(id);
  const notices = [], cancelled = [], timers = new Map();
  let timerId = 0;
  w.showToast = (message) => notices.push(message);
  w.Ride24SearchMiss = { cancel: type => cancelled.push(type) };
  w.Ride24LocationNames = { displayName: item => item.name };
  w.Ride24RentalDuration = { calculate() {} };
  w.closeWorldMap = () => {};
  w.getRide24LocationType = () => "airport";
  w.setTimeout = (fn, delay) => { timers.set(++timerId, { fn, delay }); return timerId; };
  w.clearTimeout = id => timers.delete(id);
  const start = home.indexOf("    let SELECTED_PICKUP = null;");
  const end = home.indexOf('    document.addEventListener("DOMContentLoaded", async () => {', start);
  const mapStart = home.indexOf("    function selectWorldLocation(location)");
  const mapEnd = home.indexOf('    document.addEventListener("DOMContentLoaded", () => {', mapStart);
  assert(start >= 0 && end > start && mapStart >= 0 && mapEnd > mapStart);
  w.eval(home.slice(start, end) + "\n" + home.slice(mapStart, mapEnd) + `
    setupSmartSearch("smart-search-pickup", "pickup-results", "pickup");
    setupSmartSearch("smart-search-drop", "drop-results", "drop");
    setupReturnLocationSwitch();
    window.returnSwitchTest = {
      choose: applySearch, map: selectWorldLocation,
      current: () => ({ pickup: SELECTED_PICKUP, drop: SELECTED_DROP, query: lastQueryId }),
      enable: differentReturnEnabled
    };
  `);
  const pickupDate = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const dropDate = new Date(Date.now() + 35 * 86400000).toISOString().slice(0, 10);
  el("pickup-date").value = pickupDate;
  el("drop-date").value = dropDate;
  for (const id of ["pickup-time", "drop-time"]) {
    const option = w.document.createElement("option");
    option.value = "10:00"; option.textContent = "10:00";
    el(id).append(option); el(id).value = "10:00";
  }
  const point = (id, name) => ({ id, name, location_name: name, city: name, country: "Cyprus", partner_id: "p1", region: "Cyprus", type: "airport" });
  const a = point("a", "Larnaca Airport (LCA)"), b = point("b", "Paphos Airport (PFO)");
  const api = w.returnSwitchTest;
  const toggle = () => el("r24-different-return").click();
  const type = (id, value) => { el(id).value = value; el(id).dispatchEvent(new w.Event("input", { bubbles: true })); };
  // The real search handler awaits the desk-hours check before saving the payload.
  const submit = async () => {
    el("searchBtn").click();
    await new Promise(resolve => setImmediate(resolve));
  };
  const payload = () => JSON.parse(w.localStorage.getItem("searchParams"));
  return { w, el, a, b, api, toggle, type, submit, payload, notices, cancelled, timers, close: () => w.close() };
}
test("Return switch defaults to same location, keeps payload shape and does not search for hidden drop", async () => {
  const s = returnSwitchFixture();
  try {
    assert.equal(s.api.enable(), false);
    assert.equal(s.el("r24-return-switch-row").hidden, false);
    assert.equal(s.el("r24-return-location-group").hidden, true);
    assert.equal(s.el("smart-search-drop").disabled, true);
    s.api.choose(s.a, "pickup");
    assert.equal(s.api.current().drop.id, s.a.id);
    const before = s.api.current().query;
    s.type("smart-search-drop", "Paphos");
    assert.equal(s.api.current().query, before);
    await s.submit();
    assert.equal(s.payload().pickup_location.id, s.a.id);
    assert.deepEqual(s.payload().drop_location, s.payload().pickup_location);
    assert.deepEqual(Object.keys(s.payload()).sort(), ["drop_date", "drop_location", "drop_time", "pickup_date", "pickup_location", "pickup_time"]);
  } finally { s.close(); }
});
test("Different return requires a real selection and sends the selected point", async () => {
  const s = returnSwitchFixture();
  try {
    s.api.choose(s.a, "pickup"); s.toggle();
    assert.equal(s.el("r24-return-location-group").hidden, false);
    assert.equal(s.el("smart-search-drop").disabled, false);
    assert.equal(s.api.current().drop, null);
    await s.submit(); assert.equal(s.payload(), null); assert.equal(s.notices.length, 1);
    s.type("smart-search-drop", "Paphos");
    await s.submit(); assert.equal(s.payload(), null);
    s.api.choose(s.b, "drop"); await s.submit();
    assert.equal(s.payload().pickup_location.id, s.a.id);
    assert.equal(s.payload().drop_location.id, s.b.id);
  } finally { s.close(); }
});
test("Switching off cancels stale drop lookup and restores same-location; reopening discards stale point", () => {
  const s = returnSwitchFixture();
  try {
    s.api.choose(s.a, "pickup"); s.toggle();
    s.type("smart-search-drop", "Paphos"); const pending = s.api.current().query;
    s.toggle(); assert(s.api.current().query > pending);
    assert.equal(s.api.current().drop.id, s.a.id);
    assert.equal(s.el("drop-results").classList.contains("show"), false);
    s.toggle(); assert.equal(s.api.current().drop, null);
    s.api.choose(s.b, "drop"); s.toggle(); s.toggle();
    assert.equal(s.api.current().drop, null);
  } finally { s.close(); }
});
test("Changing pickup invalidates another return; map selection preserves mode without synthetic searches", () => {
  const s = returnSwitchFixture();
  try {
    s.api.choose(s.a, "pickup"); s.toggle(); s.api.choose(s.b, "drop");
    s.type("smart-search-pickup", "Larnaca");
    assert.equal(s.api.current().pickup, null); assert.equal(s.api.current().drop, null);
    s.api.map(s.a);
    assert.equal(s.api.current().pickup.id, s.a.id);
    assert.equal(s.api.current().drop, null);
    assert.equal(s.api.enable(), true);
    assert.equal(s.el("smart-search-pickup").value, s.a.name);
    s.toggle(); s.api.map(s.b);
    assert.deepEqual(s.api.current().pickup, s.api.current().drop);
    assert.equal(s.el("smart-search-drop").value, s.b.name);
  } finally { s.close(); }
});
test("Toggling return does not invalidate a pending pickup search", () => {
  const s = returnSwitchFixture();
  try {
    s.type("smart-search-pickup", "Larnaca"); const pending = s.api.current().query;
    s.toggle(); s.toggle(); assert.equal(s.api.current().query, pending);
  } finally { s.close(); }
});
