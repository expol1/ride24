// Partner booking number printed on the Ride24 voucher ("Supplier ref /
// Nr wypożyczalni"). The internal provider reference stays in
// bookings.api_booking_reference for status sync and cancellation.
//
// - FAST / KayFleet: `reference` is a technical UUID; the number FAST uses
//   with customers is `booking_number` (e.g. "FR-9A6452") from the supplier's
//   booking response. It is printed only when that response belongs to the
//   same booking (payload.reference === internal reference). Otherwise the
//   line is omitted: never the UUID, never an invented number.
// - Every other provider (Arvent, Caravel, ...): unchanged behaviour.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KAYFLEET_NUMBER = /^[A-Z0-9][A-Z0-9-]{2,39}$/;

const text = (v) => (typeof v === "string" ? v.trim() : "");

export function kayfleetBookingNumber(providerResponse, internalReference) {
  const r = providerResponse && typeof providerResponse === "object" ? providerResponse : null;
  if (!r) return null;
  const payload = r.provider_payload && typeof r.provider_payload === "object" ? r.provider_payload : r;
  const ref = text(internalReference);
  if (!ref || text(payload.reference) !== ref) return null;
  const number = text(payload.booking_number).toUpperCase();
  if (!KAYFLEET_NUMBER.test(number) || UUID.test(number) || number.startsWith("TEST-")) return null;
  return number;
}

export function voucherSupplierReference({ provider, apiBookingReference, providerResponse }) {
  const ref = text(apiBookingReference);
  if (!ref) return null;
  if (provider === "kayfleet") return kayfleetBookingNumber(providerResponse, ref);
  return ref;
}

// FAST/KayFleet quotes one equipment_fee for child seats and boosters. The
// voucher names what was booked, with quantities from the supplier's stored
// booking response (same reference), and keeps the single combined amount.
// Missing or inconsistent counts -> the original generic line is kept.
const KAYFLEET_EQUIPMENT = [
  ["car_seat_qty", "Fotelik dziecięcy", "Child seat"],
  ["booster_seat_qty", "Podstawka dla dziecka", "Booster seat"],
];
export function kayfleetVoucherPricing(snapshot, providerResponse, internalReference) {
  if (!snapshot || !Array.isArray(snapshot.items)) return snapshot;
  const index = snapshot.items.findIndex((x) => x && x.id === "kayfleet:equipment");
  if (index < 0) return snapshot;
  const r = providerResponse && typeof providerResponse === "object" ? providerResponse : null;
  const payload = r && r.provider_payload && typeof r.provider_payload === "object" ? r.provider_payload : r;
  const ref = text(internalReference);
  if (!payload || !ref || text(payload.reference) !== ref || !payload.extras || typeof payload.extras !== "object") return snapshot;
  const booked = [];
  for (const [field, pl, en] of KAYFLEET_EQUIPMENT) {
    const n = payload.extras[field];
    if (!Number.isSafeInteger(n) || n < 0 || n > 2) return snapshot;
    if (n > 0) booked.push({ n, pl, en });
  }
  if (!booked.length) return snapshot;
  const items = snapshot.items.slice();
  items[index] = { ...items[index],
    name_pl: booked.map((x) => `${x.pl} x ${x.n}`).join(", "),
    name_en: booked.map((x) => `${x.en} x ${x.n}`).join(", "),
    quantity: 1 };
  return { ...snapshot, items };
}
