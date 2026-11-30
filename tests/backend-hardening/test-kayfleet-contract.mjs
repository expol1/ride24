import test from "node:test";
import assert from "node:assert/strict";
import {
  kayfleetSelections, kayfleetLiability, kayfleetClassifyQuoteError,
  kayfleetBookingRequest, verifyKayfleetBookingSnapshot, kayfleetLeadTimeAllowed,
} from "../../supabase/functions/_shared/kayfleet-contract.mjs";

const extras = { car_seat_qty: 1, booster_seat_qty: 0, additional_drivers: 1 };
const quoted = {
  quote_reference: "quote-1", quote_expires_at: new Date(Date.now() + 25 * 60_000).toISOString(),
  group_id: "economy", currency: "EUR", grand_total: 317.23,
  full_insurance: true, insurance_excess: 0, deposit_amount: 0,
};
const booking = () => ({
  quote: structuredClone(quoted), group_id: "economy", approved_partner_total: 317.23,
  approved_extras: structuredClone(extras), quoted_extras: structuredClone(extras),
  pickup_datetime: "2026-12-02T10:00:00+02:00",
  return_datetime: "2026-12-09T10:00:00+02:00",
  pickup_location: "Larnaca Airport", dropoff_location: "Larnaca Airport",
  partner_ref: "R24-TEST-1", idempotency_key: "ride24:immutable-booking-1",
  customer: { full_name: "Example Person", email: "customer@example.invalid", phone: "+35710000000" },
});
const confirmation = () => ({
  reference: "external-test-1", booking_number: "FR-TEST-001",
  quote_reference: "quote-1", partner_ref: "R24-TEST-1", status: "confirmed",
  group_name: "Economy",
  pickup_datetime: "2026-12-02T10:00:00+02:00",
  return_datetime: "2026-12-09T10:00:00+02:00",
  pickup_location: "Larnaca Airport", dropoff_location: "Larnaca Airport",
  currency: "EUR", rental_price: 183.23, insurance_fee: 84, delivery_fee: 10,
  equipment_fee: 15, additional_driver_fee: 25, grand_total: 317.23,
  full_insurance: true, insurance_excess: 0, deposit_amount: 0,
  extras: structuredClone(extras),
});
function accepted() {
  return {
    quote_reference: "quote-1", partner_ref: "R24-TEST-1",
    pickup_datetime: "2026-12-02T10:00:00+02:00",
    return_datetime: "2026-12-09T10:00:00+02:00",
    pickup_location: "Larnaca Airport", dropoff_location: "Larnaca Airport",
    group_name: "Economy", grand_total: 317.23, extras: structuredClone(extras),
  };
}
test("KayFleet POST body binds the exact accepted quote, extras, route and idempotency", () => {
  const output = kayfleetBookingRequest(booking());
  assert.equal(output.path, "/api/partner/bookings");
  assert.equal(output.headers["Idempotency-Key"], "ride24:immutable-booking-1");
  assert.equal(output.body.quote_reference, "quote-1");
  assert.equal(output.body.partner_ref, "R24-TEST-1");
  assert.equal(output.body.full_insurance, true);
  assert.deepEqual({
    car_seat_qty: output.body.car_seat_qty,
    booster_seat_qty: output.body.booster_seat_qty,
    additional_drivers: output.body.additional_drivers,
  }, extras);
  for (const name of ["grand_total", "approved_partner_total", "platform_margin", "online_payment_pln"]) {
    assert.equal(name in output.body, false, "Never send Ride24 fees or client totals");
  }
});
test("KayFleet extras enforce the documented per-field quantity limits", () => {
  assert.deepEqual(kayfleetSelections({ car_seat_qty: 2, booster_seat_qty: 2, additional_drivers: 5 }),
    { car_seat_qty: 2, booster_seat_qty: 2, additional_drivers: 5 });
  for (const value of [
    { ...extras, car_seat_qty: -1 }, { ...extras, car_seat_qty: 3 },
    { ...extras, booster_seat_qty: 3 }, { ...extras, additional_drivers: 6 },
    { ...extras, additional_drivers: "1" }, { ...extras, booster_seat_qty: 0.5 },
  ]) assert.throws(() => kayfleetSelections(value), /KAYFLEET_/);
});
test("KayFleet only assembles quotes with zero deposit, full insurance and exact approved total", () => {
  for (const mutation of [
    b => b.quote.deposit_amount = 300,
    b => b.quote.deposit_amount = undefined,
    b => b.quote.insurance_excess = 100,
    b => b.quote.full_insurance = false,
    b => b.quote.grand_total = 381,
    b => b.quote.quote_expires_at = "2020-01-01T00:00:00Z",
    b => b.quoted_extras.additional_drivers = 2,
    b => b.quote.group_id = "other",
    b => b.quote.currency = "USD",
  ]) {
    const b = booking();mutation(b);
    assert.throws(() => kayfleetBookingRequest(b), /KAYFLEET_/);
  }
  assert.equal(kayfleetLiability({ full_insurance: true, insurance_excess: 0, deposit_amount: 0 }), true);
});
test("KayFleet 409 quote conflicts require a fresh customer-approved quote, not booking replay", () => {
  for (const code of ["quote_expired", "quote_already_used", "quote_mismatch"]) {
    assert.deepEqual(kayfleetClassifyQuoteError(409, code),
      { action: "requote", code, repeat_booking: false, customer_reapproval_required: true });
  }
  assert.equal(kayfleetClassifyQuoteError(409, "unknown"), null);
  assert.equal(kayfleetClassifyQuoteError(500, "quote_expired"), null);
});
test("KayFleet full confirmed snapshot verifies complete amounts and matching extras", () => {
  assert.deepEqual(verifyKayfleetBookingSnapshot(confirmation(), accepted()),
    { confirmed: true, reference: "external-test-1", booking_number: "FR-TEST-001", total_eur: 317.23 });
});
test("KayFleet nonzero deposit in a confirmed response is refused", () => {
  const row = confirmation();row.deposit_amount = 300;
  assert.throws(() => verifyKayfleetBookingSnapshot(row, accepted()), /ZERO_DEPOSIT_REQUIRED/);
});
test("KayFleet confirmed payload with changed price, route, extras or insurance requires review", () => {
  for (const mutation of [
    r => r.grand_total = 318,
    r => r.rental_price = 184,
    r => r.pickup_location = "Paphos City",
    r => r.quote_reference = "another-quote",
    r => r.extras.additional_drivers = 2,
    r => r.insurance_excess = 50,
    r => r.full_insurance = false,
    r => r.status = "pending",
  ]) {
    const r = confirmation(); mutation(r);
    assert.throws(() => verifyKayfleetBookingSnapshot(r, accepted()), /KAYFLEET_/);
  }
});
test("FAST UTC reply verifies the same pickup/return instant, never a changed time",()=>{
 const row=confirmation();row.pickup_datetime="2026-12-02T08:00:00+00:00";row.return_datetime="2026-12-09T08:00:00Z";row.status="pending";
 assert.equal(verifyKayfleetBookingSnapshot(row,accepted(),{allowPending:true}).confirmed,false);
 row.pickup_datetime="2026-12-02T09:00:00Z";assert.throws(()=>verifyKayfleetBookingSnapshot(row,accepted(),{allowPending:true}),/STATUS_MISMATCH/);
 row.pickup_datetime="2026-12-02T08:00:00";assert.throws(()=>verifyKayfleetBookingSnapshot(row,accepted(),{allowPending:true}),/STATUS_MISMATCH/);
});
test("FAST 48-hour lead time uses actual Cyprus winter/summer time and rejects ambiguous time",()=>{
 const now=Date.parse("2026-11-30T10:00:00Z");
 assert.equal(kayfleetLeadTimeAllowed("2026-12-02","12:00",now),true);
 assert.equal(kayfleetLeadTimeAllowed("2026-12-02","11:59",now),false);
 assert.equal(kayfleetLeadTimeAllowed("2027-07-03","13:00",Date.parse("2027-07-01T10:00:00Z")),true);
 assert.equal(kayfleetLeadTimeAllowed("2027-07-03","12:59",Date.parse("2027-07-01T10:00:00Z")),false);
 assert.equal(kayfleetLeadTimeAllowed("2027-03-28","03:30",now),false);
 assert.equal(kayfleetLeadTimeAllowed("2027-02-30","12:00",now),false);
});
