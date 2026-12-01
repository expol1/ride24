import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { voucherSupplierReference, kayfleetBookingNumber } from "../../supabase/functions/_shared/voucher-supplier-reference.mjs";

const UUID = "9a64528c-c313-4ad1-b72f-8551bea56dc5";
// Shape of the real FAST/KayFleet response stored for R24-1F6A28 (sanitised).
const fastResponse = {
  status: "confirmed", reference: UUID, booking_reference: UUID,
  provider_payload: { status: "confirmed", reference: UUID, booking_number: "FR-9A6452",
    partner_ref: "R24-1F6A28", currency: "EUR", grand_total: 135 },
};

test("FAST/KayFleet: voucher shows booking_number, never the UUID", () => {
  assert.equal(voucherSupplierReference({ provider: "kayfleet", apiBookingReference: UUID, providerResponse: fastResponse }), "FR-9A6452");
});

test("FAST/KayFleet: missing, foreign, test or UUID-like number -> no line", () => {
  const p = (payload) => ({ provider_payload: payload });
  for (const r of [null, {}, p({ reference: UUID }), p({ reference: "other", booking_number: "FR-1" }),
    p({ reference: UUID, booking_number: UUID }), p({ reference: UUID, booking_number: "TEST-1" }),
    p({ reference: UUID, booking_number: "fr 1<x>" })]) {
    assert.equal(voucherSupplierReference({ provider: "kayfleet", apiBookingReference: UUID, providerResponse: r }), null);
  }
  assert.equal(kayfleetBookingNumber({ reference: UUID, booking_number: "fr-1" }, UUID), "FR-1");
});

test("Arvent and other providers unchanged", () => {
  assert.equal(voucherSupplierReference({ provider: "arvent_kolaycar", apiBookingReference: "17BFDD4513E6" }), "17BFDD4513E6");
  assert.equal(voucherSupplierReference({ provider: "caravel", apiBookingReference: UUID }), UUID);
  assert.equal(voucherSupplierReference({ provider: "renteon_aggregator", apiBookingReference: null }), null);
});

test("generate-voucher prints the display reference and keeps the internal one", async () => {
  const src = await readFile(new URL("../../supabase/functions/generate-voucher/index.ts", import.meta.url), "utf8");
  assert.match(src, /Supplier ref \/ Nr wypożyczalni: \$\{supplierDisplayRef\}/);
  assert.doesNotMatch(src, /Nr wypożyczalni: \$\{booking\.api_booking_reference\}/);
  assert.match(src, /booked\?\.api_provider==="kayfleet"/);
  assert.match(src, /w\.provider_reference===booked\.api_booking_reference/);
  // internal API guard still binds the voucher to the internal reference
  assert.match(src, /apiGuard\.api_booking_reference!==w\.provider_reference/);
});

test("regeneration: single-use token, same file, no e-mail, no status change", async () => {
  const src = await readFile(new URL("../../supabase/functions/generate-voucher/index.ts", import.meta.url), "utf8");
  const regen = src.slice(src.indexOf("async function regenerateExistingVoucher"), src.indexOf("async function queueConfirmationEmail"));
  assert.ok(regen.length > 100);
  assert.doesNotMatch(regen, /queueConfirmationEmail|email_logs|insert\(/);
  assert.match(regen, /status !== "ready"/);
  assert.match(regen, /upsert: true/);
  assert.doesNotMatch(regen, /status: "/);
  assert.match(src, /\.is\("consumed_at", null\)/);
  assert.match(src, /\.gt\("expires_at"/);
  // without a token the internal secret is still mandatory
  assert.match(src, /} else \{\s+requireSecret\(req, "x-internal-secret", "RIDE24_INTERNAL_SECRET"\);/);
  const mig = await readFile(new URL("../../supabase/migrations/20261201080000_voucher_regeneration_requests.sql", import.meta.url), "utf8");
  assert.match(mig, /enable row level security/);
  assert.match(mig, /revoke all on public\.voucher_regeneration_requests from anon, authenticated/);
});
