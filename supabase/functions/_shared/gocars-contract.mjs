// GoCars v2 contract helpers. No network calls, database writes or release switch.
// The shared Ride24 adapter must inject the existing partnerApiRequest transport.
// Values marked reviewed must be verified per tenant before publishing offers.
const fail = code => { throw new Error("GOCARS_" + code); };
function id(value) {
  if (!/^\d+$/.test(String(value ?? ""))) fail("ID_INVALID");
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1) fail("ID_INVALID");
  return n;
}
function text(value) {
  if (typeof value !== "string" || !value.trim()) fail("TEXT_INVALID");
  return value.trim();
}
function money(value) {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") fail("PRICE_INVALID");
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 1000000) fail("PRICE_INVALID");
  return n;
}
function datetime(date, time) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(time ?? "")) fail("DATETIME_INVALID");
  const iso = date + "T" + (time.length === 5 ? time + ":00" : time) + "Z";
  const parsed = new Date(iso);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) fail("DATETIME_INVALID");
  return iso.slice(0, 19).replace("T", " ");
}
export function gcGroupId(type, model) {
  return `${id(type)}:${id(model)}`;
}
export function gcSearchParams(input, ageGroupId) {
  const from = datetime(input.pickup_date, input.pickup_time);
  const to = datetime(input.return_date, input.return_time);
  if (to <= from) fail("PERIOD_INVALID");
  return { from, to, pickup_id: id(input.pickup_location_id), return_id: id(input.dropoff_location_id), age_group_id: id(ageGroupId) };
}
export function gcQuery(path, values) {
  const query = new URLSearchParams(Object.entries(values).map(([k,v]) => [k,String(v)]));
  return path + "?" + query.toString();
}
export async function gcList(request, path, params = {}) {
  const all = [];
  let total = null;
  for (let page = 1; page <= 50; page++) {
    const row = await request(gcQuery(path, { ...params, amount: 200, page }));
    if (!row || !Array.isArray(row.data) || row.page !== page || !Number.isSafeInteger(row.total) || row.total < 0 || row.total > 10000 || row.data.length > 200) fail("PAGE_INVALID");
    if (total !== null && total !== row.total) fail("PAGE_CHANGED");
    total = row.total;
    all.push(...row.data);
    if (all.length === total) return all;
    if (all.length > total || row.data.length === 0) fail("PAGE_INCOMPLETE");
  }
  fail("PAGE_LIMIT");
}
export function gcLocation(row, reviewed) {
  if (reviewed?.approved !== true || row.front_active !== "T" || row.status !== "T") return null;
  const external_id = String(id(row.id));
  if (String(reviewed.external_id) !== external_id) fail("LOCATION_MISMATCH");
  if (!["airport","city","office","hotel","port","other"].includes(reviewed.type)) fail("LOCATION_TYPE_INVALID");
  return { external_id, country: text(reviewed.country), region: text(reviewed.region),
    city: text(reviewed.city), location_name: text(reviewed.location_name), type: reviewed.type,
    iata_code: reviewed.iata_code ?? null, active: true };
}
export function gcCatalogGroup(row, reviewed) {
  if (reviewed?.approved !== true) return null;
  const external_id = gcGroupId(row.type_id, row.id);
  if (reviewed.external_id !== external_id || !/^[A-F]$/.test(reviewed.class_code)) fail("GROUP_MAPPING_INVALID");
  // Do not infer insurance, mileage, deposit or card requirements from a vehicle label.
  const label = [text(row.make),text(row.model)].join(" ");
  let image = null;
  try { const url = new URL(row.image_url); if (url.protocol === "https:" && !url.username && !url.password) image = url.href; } catch {}
  return { external_id, class_code: reviewed.class_code, public_price: 0, currency: text(reviewed.currency),
    example_model: label, model: label, image, active: true };
}
export function gcQuoteParams(search, typeId, modelId, extras) {
  if (!Array.isArray(extras) || extras.length > 30) fail("EXTRAS_INVALID");
  return { ...search, type_id: id(typeId), model_id: id(modelId), ...(extras.length ? { extras: extras.map(id).join(",") } : {}) };
}
export function gcPricedGroup(group, available, quote, search, reviewed, extras) {
  if (reviewed?.rental_terms_verified !== true || reviewed?.currency !== group.currency ||
      reviewed?.full_insurance !== true || reviewed?.deposit_amount !== 0 ||
      reviewed?.no_credit_card !== true || reviewed?.no_card_hold !== true || reviewed?.unlimited_mileage !== true) fail("TERMS_UNVERIFIED");
  if (!Number.isSafeInteger(available.available_vehicles) || available.available_vehicles < 1 ||
      gcGroupId(available.type_id, available.model_id) !== group.external_id ||
      id(quote.type_id) !== id(available.type_id) || quote.from !== search.from || quote.to !== search.to) fail("QUOTE_MISMATCH");
  const total = money(quote.total_price);
  const days = Number(quote.real_rental_days);
  if (total <= 0 || !Number.isFinite(days) || days <= 0 || days > 366) fail("PRICE_INVALID");
  if (!Array.isArray(extras) || !Array.isArray(reviewed.required_insurance_ids) || !reviewed.required_insurance_ids.length ||
      !reviewed.required_insurance_ids.every(x=>extras.map(id).includes(id(x)))) fail("INSURANCE_UNVERIFIED");
  const expected = new Map(), actual = new Map();
  for (const x of extras) expected.set(id(x), (expected.get(id(x)) ?? 0) + 1);
  if (!Array.isArray(quote.extras)) fail("EXTRAS_INVALID");
  for (const x of quote.extras) {
    const k = id(x.extra_id), qty = Number(x.quantity);
    if (!Number.isSafeInteger(qty) || qty < 1 || actual.has(k)) fail("EXTRAS_INVALID");
    actual.set(k,qty);
  }
  if (expected.size !== actual.size || [...expected].some(([k,v])=>actual.get(k)!==v)) fail("EXTRAS_MISMATCH");
  const fees = Object.fromEntries(["car_rental_fee","age_fee","location_fee","out_of_hours_fee","extra_price","insurance"].map(k=>[k,money(quote[k])]));
  // The documented total (not a locally reconstructed fee) is authoritative.
  return { ...group, public_price: total / days, price_is_total: true, public_price_total: total,
    deposit_amount: 0, mileage_limit: 0, features: { fullInsurance: true, noCreditCard: true, noCardHold: true },
    provider_quote_data: { type_id: id(available.type_id), model_id: id(available.model_id), ...search,
      extras: extras.map(id), total_price: total, fees } };
}
export function gcBookingStatus(row, expectedId) {
  if (id(row.id) !== id(expectedId)) fail("REFERENCE_MISMATCH");
  const status = String(row.status ?? "").toLowerCase();
  if (!["pending","confirmed","cancelled","rejected"].includes(status)) fail("STATUS_UNMAPPED");
  return { reference: String(id(row.id)), booking_reference: String(id(row.id)), status };
}
// Booking creation is intentionally not exposed yet. GoCars explicitly
// documents no per-car double-booking check on the registration path.
// Require model_based tenant mode, pending-status semantics, idempotency/recovery,
// approved customer fields, price reconciliation and supplier test approval.
