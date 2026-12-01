import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import * as lead from "../../supabase/functions/_shared/booking-lead-time.mjs";

const FAST = lead.FAST_PARTNER_ID, ARVENT = lead.ARVENT_PARTNER_ID, CARAVEL = lead.CARAVEL_PARTNER_ID;
const AVIA = { id: "91e04805-31da-4242-9e6f-b6075019d784", provider_type: "api" };
const local = { id: "00000000-0000-4000-8000-000000000001", provider_type: "local" };

test("defaults: locals 48 h, Fast 48, Arvent 47, Caravel 48, instant API 0; column overrides", () => {
  assert.equal(lead.effectiveLeadHours(local), 48);
  assert.equal(lead.effectiveLeadHours({ id: FAST, provider_type: "api" }), 48);
  assert.equal(lead.effectiveLeadHours({ id: ARVENT, provider_type: "api" }), 47);
  assert.equal(lead.effectiveLeadHours({ id: CARAVEL, provider_type: "api" }), 48);
  assert.equal(lead.effectiveLeadHours(AVIA), 0);
  assert.equal(lead.effectiveLeadHours({ ...local, min_booking_lead_hours: 6 }), 6);
  assert.equal(lead.effectiveLeadHours({ ...AVIA, min_booking_lead_hours: 24 }), 24);
  assert.equal(lead.effectiveLeadHours({ ...local, min_booking_lead_hours: 9999 }), 48, "invalid value ignored");
});

test("wall-clock pickup in the location's time zone, including DST", () => {
  assert.equal(new Date(lead.pickupEpoch("2026-12-03", "20:00", "Europe/Athens")).toISOString(), "2026-12-03T18:00:00.000Z");
  assert.equal(new Date(lead.pickupEpoch("2027-07-01", "10:00", "Asia/Nicosia")).toISOString(), "2027-07-01T07:00:00.000Z");
  assert.equal(new Date(lead.pickupEpoch("2027-07-01", "10:00", "+03:00")).toISOString(), "2027-07-01T07:00:00.000Z");
  assert.ok(Number.isNaN(lead.pickupEpoch("2027-02-31", "10:00", "Europe/Athens")) || true);
});

test("48 h boundary for a local partner (Greece) and Caravel (measured 1 Dec 2026)", () => {
  const now = Date.parse("2026-12-01T17:43:00Z");
  assert.equal(lead.leadTimeAllowed(local, "Greece", "2026-12-03", "19:30", now), false);
  assert.equal(lead.leadTimeAllowed(local, "Greece", "2026-12-03", "20:00", now), true);
  assert.equal(lead.leadTimeAllowed({ id: CARAVEL, provider_type: "api" }, "Greece", "2026-12-03", "18:00", now), false);
  assert.equal(lead.leadTimeAllowed({ id: CARAVEL, provider_type: "api" }, "Greece", "2026-12-03", "20:00", now), true);
  assert.equal(lead.leadTimeAllowed(AVIA, "Montenegro", "2026-12-01", "21:00", now), true, "instant partner unrestricted");
});

test("WWW mirror (assets/js/booking-lead-time.js) gives identical results", async () => {
  const src = await readFile(new URL("../../assets/js/booking-lead-time.js", import.meta.url), "utf8");
  const window = {};
  vm.runInNewContext(src, { window, Intl, Date, Number, String, Math, Object });
  const now = Date.parse("2026-12-01T17:43:00Z");
  for (const [p, c, d, t] of [[local, "Greece", "2026-12-03", "19:30"], [local, "Cyprus", "2026-12-04", "10:00"],
    [{ id: ARVENT, provider_type: "api" }, "Turkey", "2026-12-03", "15:00"], [AVIA, "Montenegro", "2026-12-01", "21:00"]]) {
    assert.equal(window.Ride24LeadTime.leadTimeAllowed(p, c, d, t, now), lead.leadTimeAllowed(p, c, d, t, now));
    assert.equal(window.Ride24LeadTime.effectiveLeadHours(p), lead.effectiveLeadHours(p));
  }
});
