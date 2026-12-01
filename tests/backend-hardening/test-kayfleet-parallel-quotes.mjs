import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import ts from "typescript";

// Fast Rent a Car: bounded parallel /quote calls (PR perf/fast-parallel-quotes).
const code = ts.transpileModule(await readFile(
  new URL("../../supabase/functions/_shared/kayfleet-adapter.ts", import.meta.url), "utf8"),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
const window = { pickup_location_id: "Paphos Airport", dropoff_location_id: "Larnaca Airport",
  pickup_date: "2027-07-01", return_date: "2027-07-06", pickup_time: "10:00", return_time: "10:00", currency: "EUR" };
const ids = ["mini", "economy", "compact-hybrid", "midsize", "standard-suv", "full-size-suv", "luxury", "passenger-van", "van"];
const availability = { vehicle_groups: ids.map((id) => ({ group_id: id, name: id, available: true,
  available_count: 2, daily_rate: 37.05, rental_total: 185.25, days: 5 })) };
const groups = { vehicle_groups: ids.map((id) => ({ group_id: id, name: "Group " + id, seats: 5, bags: 2,
  currency: "EUR", daily_price_from: 35, insurance_excess: 500, premium_protection_daily: 15,
  image_url: "https://example.invalid/" + id + ".jpg" })) };
const quote = (id) => ({ quote_reference: "q-" + id, quote_expires_at: new Date(Date.now() + 900000).toISOString(),
  group_id: id, group_name: "Group " + id, currency: "EUR", days: 5, daily_rate: 37.05, rental_total: 185.25,
  insurance_fee: 87.5, insurance_excess: 0, deposit_amount: 0, full_insurance: true, equipment_fee: 0,
  additional_driver_fee: 0, delivery_fee: 25, grand_total: 297.75 });

function setup(onQuote, concurrency) {
  const stats = { inFlight: 0, maxInFlight: 0, quotes: 0, calls: [] };
  const sandbox = { exports: {}, URL, URLSearchParams, Intl, Date, console, setTimeout, Promise, Array, Number,
    Deno: { env: { get: (k) => (k === "KAYFLEET_QUOTE_CONCURRENCY" ? concurrency : undefined) } },
    require: (name) => {
      if (!name.includes("partner-api")) throw Error("Unexpected module " + name);
      return { partnerApiRequest: async (_c, path, request) => {
        stats.calls.push({ path, request });
        if (path.startsWith("/api/partner/availability?")) return availability;
        if (path === "/api/partner/vehicle-groups") return groups;
        const id = new URLSearchParams(path.split("?")[1]).get("group_id");
        stats.quotes++; stats.inFlight++; stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
        try { return await onQuote(id, stats); } finally { stats.inFlight--; }
      } };
    } };
  vm.runInNewContext(code, sandbox);
  return { ...sandbox.exports, stats };
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

test("9 Fast quotes run at most 2 at a time by default (configurable 1..4), keep the group's own quote_reference", async () => {
  const a = setup(async (id) => { await delay(120); return quote(id); });
  const started = Date.now();
  const result = await a.kayfleetSearch({}, window);
  const elapsed = Date.now() - started;
  assert.equal(a.KAYFLEET_QUOTE_CONCURRENCY_DEFAULT, 2);
  assert.equal(a.stats.maxInFlight, 2);
  assert.equal(a.stats.quotes, 9, "no extra supplier requests");
  // Each offer carries exactly its own group's reference (no cross-assignment under concurrency).
  for (const r of result) assert.equal(r.quote_reference, "q-" + r.external_id);
  assert.deepEqual(JSON.parse(JSON.stringify(result.map((r) => r.quote_reference))), ids.map((id) => "q-" + id));
  assert.ok(elapsed < 9 * 120 * 0.75, "parallel: " + elapsed + " ms vs sequential ~1080 ms");
});

test("KAYFLEET_QUOTE_CONCURRENCY=4 is honoured; invalid values fall back to 2", async () => {
  for (const [value, expected] of [["4", 4], ["1", 1], ["9", 2], ["x", 2]]) {
    const a = setup(async (id) => { await delay(30); return quote(id); }, value);
    await a.kayfleetSearch({}, window);
    assert.equal(a.stats.maxInFlight, expected, "env=" + value);
  }
});

test("a failed or invalid group quote drops only that group", async () => {
  const a = setup(async (id) => {
    if (id === "compact-hybrid") throw new Error("PARTNER_API_ERROR:TIMEOUT");
    if (id === "midsize") return { ...quote(id), quote_reference: "" };
    return quote(id);
  });
  const result = await a.kayfleetSearch({}, window);
  assert.deepEqual(JSON.parse(JSON.stringify(result.map((r) => r.quote_reference))), ids.filter((x) => x !== "compact-hybrid" && x !== "midsize").map((id) => "q-" + id));
});

test("if every quote fails the search still fails (unchanged behaviour)", async () => {
  const a = setup(async () => { throw new Error("PARTNER_API_ERROR:HTTP:503"); });
  await assert.rejects(() => a.kayfleetSearch({}, window), /HTTP:503/);
});

test("HTTP 429 honours Retry-After once (<= 5 s) and asks for the hint only on quotes", async () => {
  const seen = new Map();
  const a = setup(async (id) => {
    seen.set(id, (seen.get(id) ?? 0) + 1);
    if (id === "economy" && seen.get(id) === 1) throw new Error("PARTNER_API_ERROR:HTTP:429:RETRY_AFTER:1");
    return quote(id);
  });
  const result = await a.kayfleetSearch({}, window);
  assert.equal(seen.get("economy"), 2, JSON.stringify([...seen]));
  assert.equal(result.length, 9, JSON.stringify(result.map((r) => r.quote_reference)));
  assert.equal(a.stats.calls.find((c) => c.path.includes("availability")).request.retryAfterHint, undefined);
  assert.equal(a.stats.calls.find((c) => c.path.includes("/quote?")).request.retryAfterHint, true);
});

test("Retry-After above 5 s is not waited for inside a search", async () => {
  const a = setup(async (id) => { if (id === "mini") throw new Error("PARTNER_API_ERROR:HTTP:429:RETRY_AFTER:30"); return quote(id); });
  const result = await a.kayfleetSearch({}, window);
  assert.equal(result.length, 8);
});
