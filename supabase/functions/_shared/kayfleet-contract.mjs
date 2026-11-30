// KayFleet v1 booking contract. Offline-only preparation: no network calls or booking writes.
// This module NEVER authorizes supplier booking by itself; production fulfillment
// remains gated until test-key acceptance and Stripe/refund integration.
const fail = (code) => { throw new Error("PARTNER_API_ERROR:KAYFLEET_" + code); };
const rec = (v) => v && typeof v === "object" && !Array.isArray(v) ? v : null;
const clean = (v) => (typeof v === "string" ? v.trim() : "");
const euroCents = (v, code) => {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1e7) fail(code);
  const cents = Math.round(v * 100);
  if (Math.abs(cents / 100 - v) > 0.000001) fail(code);
  return cents;
};
const needed = (v, code) => {
  const s = clean(v);
  if (!s || s.length > 500) fail(code);
  return s;
};
function positiveInt(value, max, code) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > max)
    fail(code);
  return value;
}
// Compare instants, not textual UTC offsets; require explicit timezone on both.
export function kayfleetSameInstant(a,b) {
  const pattern=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
  return typeof a==="string"&&typeof b==="string"&&pattern.test(a)&&pattern.test(b)
    &&Number.isFinite(Date.parse(a))&&Date.parse(a)===Date.parse(b);
}
export const KAYFLEET_MIN_LEAD_HOURS=48;
export const KAYFLEET_MIN_LEAD_MESSAGE={
 pl:"Wybrana oferta wymaga rezerwacji z co najmniej 48-godzinnym wyprzedzeniem. Wybierz późniejszy termin odbioru.",
 en:"The selected offer requires at least 48 hours' advance notice. Choose a later pickup date and time."
};
export function kayfleetLeadTimeAllowed(date,time,now=Date.now()) {
  if(typeof date!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(date)||typeof time!=="string"||!/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(time))return false;
  const wall=date+"T"+(time.length===5?time+":00":time);
  const local=new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Nicosia",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
  const candidates=["+02:00","+03:00"].map(offset=>Date.parse(wall+offset)).filter(ms=>{
    if(!Number.isFinite(ms))return false;
    const p=Object.fromEntries(local.formatToParts(new Date(ms)).map(x=>[x.type,x.value]));
    return p.year+"-"+p.month+"-"+p.day+"T"+p.hour+":"+p.minute+":"+p.second===wall;
  });
  return candidates.length===1 && candidates[0]-now>=KAYFLEET_MIN_LEAD_HOURS*3600000;
}
export function kayfleetSelections(value) {
  const data = rec(value);
  if (!data) fail("INVALID_EXTRAS");
  return {
    car_seat_qty: positiveInt(data.car_seat_qty, 2, "CAR_SEAT_QTY"),
    booster_seat_qty: positiveInt(data.booster_seat_qty, 2, "BOOSTER_SEAT_QTY"),
    additional_drivers: positiveInt(data.additional_drivers, 5, "ADDITIONAL_DRIVERS"),
  };
}
function sameExtras(expected, actual) {
  const e = kayfleetSelections(expected), a = kayfleetSelections(actual);
  return e.car_seat_qty === a.car_seat_qty
    && e.booster_seat_qty === a.booster_seat_qty
    && e.additional_drivers === a.additional_drivers;
}
export function kayfleetLiability(row, { requireDeposit = true } = {}) {
  const x = rec(row);
  if (!x || x.full_insurance !== true || x.insurance_excess !== 0)
    fail("FULL_INSURANCE_REQUIRED");
  if (requireDeposit && x.deposit_amount !== 0)
    fail("ZERO_DEPOSIT_REQUIRED");
  if (!requireDeposit && x.deposit_amount != null && x.deposit_amount !== 0)
    fail("ZERO_DEPOSIT_REQUIRED");
  return true;
}
export function kayfleetClassifyQuoteError(status, code) {
  if (status !== 409) return null;
  if (!["quote_expired", "quote_already_used", "quote_mismatch"].includes(code))
    return null;
  // A fresh quote is required. Never replay the same provider booking and
  // never accept a changed amount/extras without renewed customer approval.
  return { action: "requote", code, repeat_booking: false, customer_reapproval_required: true };
}
// Assemble a booking-only request from a server-persisted, user-approved quote.
// Caller must bind an idempotency key to Ride24's immutable booking ID.
export function kayfleetBookingRequest(input) {
  const i = rec(input); if (!i) fail("INVALID_BOOKING");
  const q = rec(i.quote); if (!q) fail("QUOTE_REQUIRED");
  const expiresAt = Date.parse(needed(q.quote_expires_at, "QUOTE_EXPIRY"));
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now() + 30_000)
    fail("QUOTE_EXPIRED");
  const quoteRef = needed(q.quote_reference, "QUOTE_REFERENCE");
  const groupId = needed(i.group_id, "GROUP_REQUIRED");
  if (q.group_id !== groupId) fail("GROUP_MISMATCH");
  if (q.currency !== "EUR") fail("CURRENCY_MISMATCH");
  const price = euroCents(q.grand_total, "PRICE");
  if (price <= 0 || price !== euroCents(i.approved_partner_total, "ACCEPTED_PRICE"))
    fail("PRICE_MISMATCH");
  // Only a fully protected, zero-excess and zero-deposit contract may be booked.
  kayfleetLiability(q, { requireDeposit: true });
  const approvedExtras = kayfleetSelections(i.approved_extras);
  const quotedExtras = kayfleetSelections(i.quoted_extras);
  if (!sameExtras(approvedExtras, quotedExtras)) fail("EXTRAS_CHANGED");
  const pickupDatetime = needed(i.pickup_datetime, "PICKUP_REQUIRED");
  const returnDatetime = needed(i.return_datetime, "RETURN_REQUIRED");
  if (!/(Z|[+-]\d{2}:\d{2})$/.test(pickupDatetime)
    || !/(Z|[+-]\d{2}:\d{2})$/.test(returnDatetime)
    || !(Date.parse(returnDatetime) > Date.parse(pickupDatetime))) fail("TIME_MISMATCH");
  const pickupName = needed(i.pickup_location, "PICKUP_LOCATION");
  const dropoffName = needed(i.dropoff_location, "DROPOFF_LOCATION");
  const customer = rec(i.customer);
  if (!customer) fail("CUSTOMER_REQUIRED");
  const idempotencyKey = needed(i.idempotency_key, "IDEMPOTENCY_REQUIRED");
  const partnerRef = needed(i.partner_ref, "PARTNER_REF_REQUIRED");
  return {
    path: "/api/partner/bookings",
    headers: { "Idempotency-Key": idempotencyKey },
    body: {
      group_id: groupId, quote_reference: quoteRef,
      pickup_datetime: pickupDatetime, return_datetime: returnDatetime,
      pickup_location: pickupName, dropoff_location: dropoffName,
      customer: {
        full_name: needed(customer.full_name, "CUSTOMER_NAME"),
        email: needed(customer.email, "CUSTOMER_EMAIL"),
        phone: needed(customer.phone, "CUSTOMER_PHONE"),
      },
      full_insurance: true,
      ...approvedExtras,
      partner_ref: partnerRef,
    },
  };
}
export function verifyKayfleetBookingSnapshot(response, accepted, {allowPending = false} = {}) {
  const r = rec(response), a = rec(accepted);
  if (!r || !a) fail("STATUS_NOT_VERIFIED");
  if (r.status !== "confirmed" && !(allowPending && r.status === "pending")) fail("NOT_CONFIRMED");
  kayfleetLiability(r, { requireDeposit: true });
  if (r.currency !== "EUR" || r.quote_reference !== a.quote_reference
    || r.partner_ref !== a.partner_ref || !kayfleetSameInstant(r.pickup_datetime,a.pickup_datetime)
    || !kayfleetSameInstant(r.return_datetime,a.return_datetime)
    || r.pickup_location !== a.pickup_location
    || r.dropoff_location !== a.dropoff_location
    || (a.group_name && r.group_name !== a.group_name)
    || euroCents(r.grand_total, "STATUS_TOTAL") !== euroCents(a.grand_total, "ACCEPTED_TOTAL"))
      fail("STATUS_MISMATCH");
  if (!sameExtras(r.extras, a.extras)) fail("STATUS_EXTRAS_CHANGED");
  const subtotal = ["rental_price", "insurance_fee", "delivery_fee",
    "equipment_fee", "additional_driver_fee"]
    .reduce((acc, key) => acc + euroCents(r[key], "STATUS_COMPONENT_" + key.toUpperCase()), 0);
  if (subtotal !== euroCents(r.grand_total, "STATUS_TOTAL"))
    fail("STATUS_PRICE_BREAKDOWN");
  return { confirmed: r.status === "confirmed", reference: needed(r.reference, "REFERENCE"),
    booking_number: needed(r.booking_number, "BOOKING_NUMBER"),
    total_eur: r.grand_total };
}
