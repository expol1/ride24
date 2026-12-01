// Fast Rent a Car Cyprus — KayFleet Partner API v1.
// Read-only sandbox preparation. Booking creation is intentionally blocked until
// quote binding, deposits, payment conditions and extras are certified.
import {
  partnerApiRequest,
  type ApiLocation,
  type ApiVehicleGroup,
  type PartnerApiCredentials,
} from "./partner-api.ts";

type Json = Record<string, unknown>;
type Window = {
  pickup_location_id: string;
  dropoff_location_id: string;
  pickup_date: string;
  return_date: string;
  pickup_time?: string | null;
  return_time?: string | null;
  currency?: string | null;
};

function obj(value: unknown): Json {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("PARTNER_API_ERROR:KAYFLEET_INVALID_RESPONSE");
  }
  return value as Json;
}
function rows(value: unknown, key: string): Json[] {
  const items = obj(value)[key];
  if (!Array.isArray(items)) throw new Error("PARTNER_API_ERROR:KAYFLEET_INVALID_RESPONSE");
  return items.slice(0, 100).map(obj);
}
function txt(value: unknown, max = 200): string {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return String(value).trim().slice(0, max);
}
function money(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)
    || value < 0 || value > 10_000_000) {
    throw new Error("PARTNER_API_ERROR:KAYFLEET_INVALID_" + label);
  }
  return value;
}
function positive(value: unknown, label: string): number {
  const n = money(value, label);
  if (n <= 0) throw new Error("PARTNER_API_ERROR:KAYFLEET_INVALID_" + label);
  return n;
}
function imageUrl(value: unknown): string | null {
  const source = txt(value, 2000);
  if (!source) return null;
  try {
    const u = new URL(source);
    if (u.protocol !== "https:" || u.username || u.password) return null;
    return u.toString();
  } catch { return null; }
}
// Ride24's EXISTING class definitions (not supplier alphabetical positions):
// A Economy, B Compact, C Sedan, D SUV, E Premium, F Van/Family.
// Supplier group_id is always preserved in external_id for quote/booking.
const kayfleetGroupClasses: Record<string, {code:string;pl:string;en:string}> = {
  mini: {code:"A",pl:"Mini",en:"Mini"},
  economy: {code:"A",pl:"Ekonomiczny",en:"Economy"},
  "compact-hybrid": {code:"B",pl:"Kompakt hybrydowy",en:"Compact hybrid"},
  midsize: {code:"C",pl:"Klasa średnia",en:"Mid-size"},
  "standard-suv": {code:"D",pl:"SUV standardowy",en:"Standard SUV"},
  "full-size-suv": {code:"D",pl:"Duży SUV",en:"Full-size SUV"},
  luxury: {code:"E",pl:"Klasa premium",en:"Luxury"},
  "passenger-van": {code:"F",pl:"Van osobowy",en:"Passenger van"},
  van: {code:"F",pl:"Van",en:"Van"},
};
// Public fleet photos and published capacities: https://www.fastrentcarcy.com/
// /api/partner/vehicle-groups omits these metadata fields. These are illustrative
// models, never vehicle guarantees. The two unpublished photos use Ride24's
// existing example images, not a purported supplier vehicle photo.
const fleetPresentation: Record<string, {example:string;image:string;seats?:number;bags?:number;sourceConfirmed?:boolean}> = {
  mini: {example:"Suzuki Alto",image:"https://zwyerdeuvyzgkgwglowr.supabase.co/storage/v1/object/public/vehicle-images/b3cc022f-e116-4a3a-9778-18916a93b71f/1793197870994-Alto.jpg"},
  economy: {example:"Toyota Yaris",image:"https://www.fastrentcarcy.com/Economy.webp",seats:5,bags:2,sourceConfirmed:true},
  "compact-hybrid": {example:"Nissan Note e-POWER",image:"https://www.fastrentcarcy.com/Compact.webp",seats:5,bags:3},
  midsize: {example:"Toyota Corolla",image:"https://www.fastrentcarcy.com/Midsize.webp",seats:5,bags:3},
  "standard-suv": {example:"Nissan Qashqai",image:"https://www.fastrentcarcy.com/Standard-SUV.webp",seats:5,bags:3},
  "full-size-suv": {example:"Toyota RAV4",image:"https://www.fastrentcarcy.com/Fullsize-SUV.webp",seats:5,bags:4},
  luxury: {example:"Mercedes-Benz E-Class",image:"https://www.fastrentcarcy.com/Luxury.webp",seats:5,bags:3,sourceConfirmed:true},
  "passenger-van": {example:"Toyota Noah",image:"https://www.fastrentcarcy.com/Passenger-Van.webp",seats:7,bags:6},
  van: {example:"Hyundai Staria",image:"https://zwyerdeuvyzgkgwglowr.supabase.co/storage/v1/object/public/vehicle-images/b3cc022f-e116-4a3a-9778-18916a93b71f/1793198155360-staria.jpg"},
};
function groupCode(id: string): string {
  const match=kayfleetGroupClasses[id.toLowerCase()];
  if (!match) throw new Error("PARTNER_API_ERROR:KAYFLEET_GROUP_UNMAPPED");
  return match.code;
}
// Exactly six supplier IDs, two of which use Laima's existing public Ride24
// pickup identity. Never change external_id: KayFleet must receive its own ID.
const cyprusLocations: Record<string, {name:string;city:string;type:string;iata?:string}> = {
  "Larnaca Airport": {name:"Larnaca Airport (LCA)",city:"Larnaca",type:"airport",iata:"LCA"},
  "Paphos Airport": {name:"Paphos Airport (PFO)",city:"Paphos",type:"airport",iata:"PFO"},
  "Nicosia HQ": {name:"Nicosia HQ",city:"Nicosia",type:"office"},
  Limassol: {name:"Limassol",city:"Limassol",type:"city"},
  Protaras: {name:"Protaras",city:"Protaras",type:"city"},
  "Agia Napa": {name:"Agia Napa",city:"Agia Napa",type:"city"},
};

// Check both Cyprus UTC offsets against the actual IANA zone. Fail closed for
// missing/ambiguous wall-clock times during DST changes; never silently use UTC.
export function cyprusIso(date: string, time: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(time || "10:00");
  if (!m || !t) throw new Error("PARTNER_API_ERROR:KAYFLEET_INVALID_TIME");
  const [year, month, day, hour, minute, second] =
    [Number(m[1]), Number(m[2]), Number(m[3]), Number(t[1]), Number(t[2]), Number(t[3] || "0")];
  const utc = Date.UTC(year, month - 1, day, hour, minute, second);
  if (!Number.isFinite(utc) || new Date(utc).toISOString().slice(0, 10) !== date) {
    throw new Error("PARTNER_API_ERROR:KAYFLEET_INVALID_TIME");
  }
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Nicosia", hourCycle: "h23", year: "numeric",
    month: "2-digit", day: "2-digit", hour: "2-digit",
    minute: "2-digit", second: "2-digit",
  });
  const expected = date + "T" + [hour, minute, second].map((n) => String(n).padStart(2, "0")).join(":");
  const valid = [120, 180].filter((offset) => {
    const parts = Object.fromEntries(fmt.formatToParts(new Date(utc - offset * 60_000))
      .filter((p) => p.type !== "literal").map((p) => [p.type, p.value]));
    return parts.year + "-" + parts.month + "-" + parts.day + "T"
      + parts.hour + ":" + parts.minute + ":" + parts.second === expected;
  });
  if (valid.length !== 1) throw new Error("PARTNER_API_ERROR:KAYFLEET_AMBIGUOUS_TIME");
  return expected + (valid[0] === 120 ? "+02:00" : "+03:00");
}
function datetimes(window: Window) {
  if (!window.pickup_location_id || !window.dropoff_location_id) {
    throw new Error("PARTNER_API_ERROR:KAYFLEET_LOCATION_REQUIRED");
  }
  const pickup_datetime = cyprusIso(window.pickup_date, window.pickup_time);
  const return_datetime = cyprusIso(window.return_date, window.return_time);
  if (Date.parse(return_datetime) <= Date.parse(pickup_datetime)) {
    throw new Error("PARTNER_API_ERROR:KAYFLEET_INVALID_WINDOW");
  }
  return { pickup_datetime, return_datetime };
}
export function normalizeKayFleetLocations(payload: unknown): ApiLocation[] {
  return rows(payload, "locations").map((x) => {
    const id = txt(x.location_id);
    const name = txt(x.name);
    if (!id || !name || txt(x.currency).toUpperCase() !== "EUR") {
      throw new Error("PARTNER_API_ERROR:KAYFLEET_INVALID_LOCATION");
    }
    const canonical=cyprusLocations[id];
    if (!canonical) throw new Error("PARTNER_API_ERROR:KAYFLEET_LOCATION_UNMAPPED");
    const pickup=money(x.pickup_fee,"PICKUP_FEE");
    const dropoff=money(x.dropoff_fee,"DROPOFF_FEE");
    return {
      external_id:id,country:"Cyprus",region:"",city:canonical.city,
      location_name:canonical.name,display_name:canonical.name,
      type:canonical.type,iata_code:canonical.iata||undefined,
      extra_fee:pickup>0||dropoff>0,
      extra_fee_amount:pickup,return_fee_amount:dropoff,
      active:true,
    };
  });
}
export function normalizeKayFleetGroups(payload: unknown): ApiVehicleGroup[] {
  return rows(payload, "vehicle_groups").map((x) => {
    const id = txt(x.group_id);
    const name = txt(x.name);
    if (!id || !name || txt(x.currency).toUpperCase() !== "EUR") {
      throw new Error("PARTNER_API_ERROR:KAYFLEET_INVALID_GROUP");
    }
    // Metadata's daily_price_from is not a live offer; only quote is authoritative.
    const priceFrom = money(x.daily_price_from, "PRICE_FROM");
    const classCode = groupCode(id);
    const presentation = fleetPresentation[id.toLowerCase()];
    return {
      external_id: id, class_code: classCode, public_price: 0,
      currency: "EUR", model: presentation.example, example_model: presentation.example,
      description: presentation.example, seats: Number.isInteger(x.seats) ? Number(x.seats) : presentation.seats ?? null,
      bags: Number.isInteger(x.bags) ? Number(x.bags) : presentation.bags ?? null,
      transmission: "automatic",
      image: imageUrl(x.image_url) || presentation.image, deposit_amount: null,
      mileage_limit: null, active: true,
      features: {
        is_category:true,category_not_model:true,category_name:name,
        kayfleet_example_illustrative:!presentation.sourceConfirmed,
        kayfleet_group_id:id,kayfleet_category_name_pl:kayfleetGroupClasses[id.toLowerCase()].pl,
        kayfleet_category_name_en:kayfleetGroupClasses[id.toLowerCase()].en,
        kayfleet_price_from_eur:priceFrom,minimum_driver_age:25,
      },
    };
  });
}
export function normalizeKayFleetQuote(
  group: ApiVehicleGroup, availability: Json, value: unknown, window: Window,
): ApiVehicleGroup {
  const q = obj(value);
  const reference = txt(q.quote_reference);
  const expires = txt(q.quote_expires_at);
  const expiration = Date.parse(expires);
  if (!reference || !expires || !Number.isFinite(expiration) || expiration <= Date.now()
    || txt(q.currency).toUpperCase() !== "EUR"
    || txt(q.group_id) !== group.external_id
    || money(q.insurance_excess, "EXCESS") !== 0
    || q.deposit_amount !== 0
    || (q.full_insurance != null && q.full_insurance !== true)) {
    throw new Error("PARTNER_API_ERROR:KAYFLEET_QUOTE_UNVERIFIED");
  }
  if (q.pickup_location != null && txt(q.pickup_location)!==window.pickup_location_id)
    throw new Error("PARTNER_API_ERROR:KAYFLEET_ROUTE_MISMATCH");
  if (q.dropoff_location != null && txt(q.dropoff_location)!==window.dropoff_location_id)
    throw new Error("PARTNER_API_ERROR:KAYFLEET_ROUTE_MISMATCH");
  const expectedDates = datetimes(window);
  if (q.pickup_datetime != null && q.pickup_datetime !== expectedDates.pickup_datetime)
    throw new Error("PARTNER_API_ERROR:KAYFLEET_TIME_MISMATCH");
  if (q.return_datetime != null && q.return_datetime !== expectedDates.return_datetime)
    throw new Error("PARTNER_API_ERROR:KAYFLEET_TIME_MISMATCH");
  const days = positive(q.days, "DAYS");
  const parts = ["rental_total", "insurance_fee", "equipment_fee",
    "additional_driver_fee", "delivery_fee"].map((k) => money(q[k], k.toUpperCase()));
  const total = positive(q.grand_total, "GRAND_TOTAL");
  if (Math.abs(parts.reduce((a, b) => a + b, 0) - total) > 0.011) {
    throw new Error("PARTNER_API_ERROR:KAYFLEET_PRICE_MISMATCH");
  }
  if (availability.available !== true || money(availability.available_count, "COUNT") < 1) {
    throw new Error("PARTNER_API_ERROR:KAYFLEET_UNAVAILABLE");
  }
  return {
    ...group, deposit_amount: 0, public_price: total / days, price_is_total: true,
    public_price_total: total, quote_reference: reference, quote_expires_at: expires,
    location_external_ids: [...new Set([window.pickup_location_id, window.dropoff_location_id])],
    provider_quote_data: {
      kayfleet: true, quote: q, availability: {
        available_count: availability.available_count,
        rental_total: availability.rental_total,
      }, pickup_location: window.pickup_location_id,
      dropoff_location: window.dropoff_location_id,
      ...datetimes(window),
    },
  };
}
export async function kayfleetLocations(credentials: PartnerApiCredentials): Promise<ApiLocation[]> {
  const data = await partnerApiRequest<unknown>(credentials, "/api/partner/locations", { method: "GET" });
  return normalizeKayFleetLocations(data);
}
export async function kayfleetGroups(credentials: PartnerApiCredentials): Promise<ApiVehicleGroup[]> {
  const data = await partnerApiRequest<unknown>(credentials, "/api/partner/vehicle-groups", { method: "GET" });
  return normalizeKayFleetGroups(data);
}
// Fast Rent a Car only. Each available group needs its own /quote (the
// quote_reference is bound to that group). Quotes used to run strictly one
// after another (~1.5–2 s each, 15–23 s per search). Run them with a small,
// fixed concurrency; the number of requests is unchanged.
// KayFleet has not confirmed its rate limits: start with 2 concurrent quotes,
// configurable per environment (Edge secret KAYFLEET_QUOTE_CONCURRENCY, 1..4).
export const KAYFLEET_QUOTE_CONCURRENCY_DEFAULT = 2;
export function kayfleetQuoteConcurrency(): number {
  const raw = Number(typeof Deno !== "undefined" ? Deno.env.get("KAYFLEET_QUOTE_CONCURRENCY") : NaN);
  return Number.isInteger(raw) && raw >= 1 && raw <= 4 ? raw : KAYFLEET_QUOTE_CONCURRENCY_DEFAULT;
}
const KAYFLEET_MAX_RETRY_AFTER_S = 5;

async function kayfleetQuote(credentials: PartnerApiCredentials, path: string): Promise<unknown> {
  try {
    return await partnerApiRequest<unknown>(credentials, path, { method: "GET", retryAfterHint: true });
  } catch (error) {
    const m = /^PARTNER_API_ERROR:HTTP:429(?::RETRY_AFTER:(\d+))?$/.exec(String((error as { message?: unknown })?.message ?? ""));
    // One bounded retry after HTTP 429; never wait longer than 5 s inside a search.
    const wait = m ? Number(m[1] ?? 1) : NaN;
    if (!m || !(wait >= 0 && wait <= KAYFLEET_MAX_RETRY_AFTER_S)) throw error;
    await new Promise((resolve) => setTimeout(resolve, Math.max(wait, 1) * 1000));
    return await partnerApiRequest<unknown>(credentials, path, { method: "GET" });
  }
}

/** Run tasks with at most `limit` in flight; results keep the input order. */
export async function settledWithLimit<T, R>(
  items: T[], limit: number, task: (item: T) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      try { results[index] = { status: "fulfilled", value: await task(items[index]) }; }
      catch (reason) { results[index] = { status: "rejected", reason }; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker));
  return results;
}

export async function kayfleetSearch(
  credentials: PartnerApiCredentials, window: Window,
): Promise<ApiVehicleGroup[]> {
  if (window.currency && window.currency.toUpperCase() !== "EUR") {
    throw new Error("PARTNER_API_ERROR:KAYFLEET_CURRENCY");
  }
  const dates = datetimes(window);
  const [available, metadata] = await Promise.all([
    partnerApiRequest<unknown>(credentials,
      "/api/partner/availability?" + new URLSearchParams(dates).toString(), { method: "GET" }),
    kayfleetGroups(credentials),
  ]);
  const byId = new Map(metadata.map((g) => [g.external_id, g]));
  const matching = rows(available, "vehicle_groups").filter((x) => x.available === true
    && typeof x.available_count === "number" && x.available_count > 0);
  const tasks = matching.slice(0, 30).flatMap((row) => {
    const id = txt(row.group_id);
    const group = byId.get(id);
    if (!group) return [];
    const params = new URLSearchParams({
      ...dates, group_id: id, pickup_location: window.pickup_location_id,
      dropoff_location: window.dropoff_location_id, full_insurance: "true",
    });
    return [{ row, group, path: "/api/partner/quote?" + params.toString() }];
  });
  // Each settled result stays paired with its own group/row (and so its quote_reference).
  const settled = await settledWithLimit(tasks, kayfleetQuoteConcurrency(),
    (t) => kayfleetQuote(credentials, t.path));
  const results: ApiVehicleGroup[] = [];
  let failed: unknown = null;
  settled.forEach((outcome, index) => {
    if (outcome.status === "rejected") { failed ??= outcome.reason; return; }
    const { group, row } = tasks[index];
    try { results.push(normalizeKayFleetQuote(group, row, outcome.value, window)); }
    catch { /* A group's unsafe/expired quote must not become an offer. */ }
  });
  // Partial failure: keep the verified groups. Total failure keeps the old behaviour (error).
  if (failed && results.length === 0) throw failed;
  return results;
}
// Source-of-truth quote for optional equipment, never a local price calculation.
// KayFleet confirmed that all selected quantities are part of quote_reference.
export type KayfleetExtras = {
  car_seat_qty: number; booster_seat_qty: number; additional_drivers: number;
};
export async function kayfleetQuoteWithExtras(
  credentials: PartnerApiCredentials, window: Window, groupId: string, extras: KayfleetExtras,
): Promise<Record<string, unknown>> {
  if (!groupId || groupId.length>200
    || !Number.isInteger(extras.car_seat_qty) || extras.car_seat_qty<0 || extras.car_seat_qty>2
    || !Number.isInteger(extras.booster_seat_qty) || extras.booster_seat_qty<0 || extras.booster_seat_qty>2
    || !Number.isInteger(extras.additional_drivers) || extras.additional_drivers<0 || extras.additional_drivers>1)
    throw new Error("PARTNER_API_ERROR:KAYFLEET_INVALID_EXTRAS");
  const dates = datetimes(window);
  const params = new URLSearchParams({
    ...dates, group_id: groupId, pickup_location: window.pickup_location_id,
    dropoff_location: window.dropoff_location_id, full_insurance: "true",
    car_seat_qty: String(extras.car_seat_qty),
    booster_seat_qty: String(extras.booster_seat_qty),
    additional_drivers: String(extras.additional_drivers),
  });
  const raw = obj(await partnerApiRequest<unknown>(
    credentials, "/api/partner/quote?" + params.toString(), { method: "GET" }));
  // Same price/insurance/zero-deposit checks as the initial search quote.
  normalizeKayFleetQuote({ external_id: groupId } as ApiVehicleGroup,
    {available:true,available_count:1},raw,window);
  const supplierExtras = obj(raw.extras);
  if (supplierExtras.car_seat_qty !== extras.car_seat_qty
    || supplierExtras.booster_seat_qty !== extras.booster_seat_qty
    || supplierExtras.additional_drivers !== extras.additional_drivers)
    throw new Error("PARTNER_API_ERROR:KAYFLEET_EXTRAS_MISMATCH");
  if (money(raw.insurance_fee,"INSURANCE_FEE")<=0)
    throw new Error("PARTNER_API_ERROR:KAYFLEET_INSURANCE_REQUIRED");
  // GET /quote currently omits full_insurance, although the request has true.
  // Keep it distinct: this flag attests to OUR validated request, not a supplier field.
  return {...raw, requested_full_insurance:true};
}
export async function kayfleetBookingStatus(
  credentials: PartnerApiCredentials, reference: string,
): Promise<Record<string, unknown>> {
  if (!reference || reference.length > 200) throw new Error("PARTNER_API_ERROR:KAYFLEET_REFERENCE");
  const payload = await partnerApiRequest<unknown>(
    credentials, "/api/partner/bookings/" + encodeURIComponent(reference), { method: "GET" });
  const status = txt(obj(payload).status).toLowerCase();
  const resolved = status === "denied" ? "rejected"
    : status === "cancelled" ? "cancelled"
    : status === "confirmed" ? "confirmed" : "pending";
  if (!["pending", "confirmed", "denied", "active", "completed", "cancelled", "overdue"].includes(status)) {
    throw new Error("PARTNER_API_ERROR:KAYFLEET_INVALID_STATUS");
  }
  return { booking_reference: reference, reference, status: resolved,
    definitive_rejection: status === "denied",
    // The v1 document does not specify the priced status payload. Do not
    // authorize a paid voucher until this is validated on a sandbox.
    // Full insurance, zero excess and zero deposit MUST match the signed B2B terms.
    liability_verified: status === "confirmed" && obj(payload).full_insurance === true
      && obj(payload).insurance_excess === 0 && obj(payload).deposit_amount === 0,
    needs_manual_review: status === "confirmed" || ["active", "completed", "overdue"].includes(status),
    provider_payload: payload };
}
export async function kayfleetCancel(
  credentials: PartnerApiCredentials, reference: string, reason?: string,
): Promise<Record<string, unknown>> {
  if (!reference || reference.length > 200) throw new Error("PARTNER_API_ERROR:KAYFLEET_REFERENCE");
  const path = "/api/partner/bookings/" + encodeURIComponent(reference);
  // Idempotent: read the supplier state first. An already cancelled booking is
  // never cancelled twice; a rental in progress/finished is never cancelled.
  const current = obj(await partnerApiRequest<unknown>(credentials, path, { method: "GET" }));
  if (txt(current.reference) !== reference) throw new Error("PARTNER_API_ERROR:KAYFLEET_REFERENCE_MISMATCH");
  const before = txt(current.status).toLowerCase();
  if (before === "cancelled") {
    return { booking_reference: reference, reference, status: "cancelled", already_cancelled: true, provider_payload: current };
  }
  if (!["pending", "confirmed"].includes(before)) {
    throw new Error("PARTNER_API_ERROR:KAYFLEET_CANCEL_NOT_ALLOWED");
  }
  const payload = obj(await partnerApiRequest<unknown>(
    credentials, path + "/cancel",
    { method: "POST", body: reason ? { reason: reason.slice(0, 250) } : {} },
  ));
  if (txt(payload.reference) !== reference || txt(payload.status).toLowerCase() !== "cancelled") {
    throw new Error("PARTNER_API_ERROR:KAYFLEET_CANCEL_NOT_CONFIRMED");
  }
  return { booking_reference: reference, reference, status: "cancelled", provider_payload: payload };
}
export async function kayfleetCreateBooking(): Promise<never> {
  // Never create a paid booking before binding quote_reference to POST /bookings,
  // confirming full insurance/deposit and testing the booking status response.
  throw new Error("PARTNER_API_ERROR:KAYFLEET_BOOKING_NOT_CERTIFIED");
}
