import { canonicalApiLocation } from "./provider-normalization.mjs";
import { gcModelDisplay } from "./gocars-normalization.mjs";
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
  if (row.location_id!=null&&String(row.location_id)!==external_id) fail("LOCATION_MISMATCH");
  if (reviewed.supplier_name && String(row.location_name||"").trim()!==reviewed.supplier_name) fail("LOCATION_NAME_CHANGED");
  let type=reviewed.type==="port"?"seaport":reviewed.type==="other"?"custom":reviewed.type;
  if (!["airport","city","office","hotel","seaport","custom"].includes(type)) fail("LOCATION_TYPE_INVALID");
  if(type==="airport"&&!/^[A-Z]{3}$/.test(String(reviewed.iata_code||"")))fail("AIRPORT_IATA_UNVERIFIED");
  return canonicalApiLocation({ external_id, country: text(reviewed.country), region: text(reviewed.region),
    city: text(reviewed.city), location_name: text(reviewed.location_name), type,
    iata_code: reviewed.iata_code ?? null, active: true,
    // Quote already covers pickup/return; no local duplicate fee.
    extra_fee:false,extra_fee_amount:null,return_fee_amount:null,
    ...(typeof reviewed.return_only==="boolean"?{return_only:reviewed.return_only}:{}) });
}
export function gcCatalogGroup(row, reviewed, type=null,detail=null) {
  if (reviewed?.approved !== true) return null;
  const external_id = gcGroupId(row.type_id, row.id);
  if (reviewed.external_id !== external_id || !/^[A-F]$/.test(reviewed.class_code)) fail("GROUP_MAPPING_INVALID");
  if(reviewed.category_name&&type&&String(type.name||"").trim()!==reviewed.category_name)fail("CATEGORY_CHANGED");
  if(reviewed.model&&reviewed.model!==[text(row.make),text(row.model)].join(" "))fail("MODEL_CHANGED");
  const display=gcModelDisplay(row,type,detail,reviewed);
  return { external_id, ...display, public_price: 0, currency: text(reviewed.currency),active:true,driver_included:false };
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
    deposit_amount: 0, mileage_limit: 0, features: { ...group.features, fullInsurance: true, noCreditCard: true, noCardHold: true },
    provider_quote_data: { type_id: id(available.type_id), model_id: id(available.model_id), ...search,
      extras: extras.map(id), total_price: total, fees } };
}
export function gcBookingStatus(row, expectedId) {
  if (id(row.id) !== id(expectedId)) fail("REFERENCE_MISMATCH");
  const status = String(row.status ?? "").toLowerCase();
  if (!["pending","confirmed","cancelled","rejected"].includes(status)) fail("STATUS_UNMAPPED");
  return { reference: String(id(row.id)), booking_reference: String(id(row.id)), status };
}
// Production booking creation is deliberately not exposed. GoCars documents
// no per-car double-booking check on the registration path. Use model-based only.

// Driver age must match the actual live tenant's nonoverlapping age groups.
// Verified group-level minimum is enforced with Ride24's shared duration
// logic. Unknown commercial terms cannot be published as a one-day offer.
export function gcApprovedMinimumDays(reviewed) {
  const minimum=reviewed?.minimum_rental_days;
  return reviewed?.minimum_rental_days_verified===true&&Number.isInteger(minimum)&&minimum>=1&&minimum<=366?minimum:null;
}
export function gcAgeGroup(rows, age, config) {
  if(!Number.isSafeInteger(age)||!Number.isSafeInteger(config.minimum_age)||!Number.isSafeInteger(config.maximum_age)
    ||age<config.minimum_age||age>config.maximum_age)fail("DRIVER_AGE_NOT_ALLOWED");
  const matches=rows.filter(r=>{
    const range=String(r.age_range).match(/^(\d+)\s*-\s*(\d+)$/);
    return range&&age>=Number(range[1])&&age<=Number(range[2]);
  });
  if(matches.length!==1)fail("AGE_GROUP_UNVERIFIED");
  return id(matches[0].id);
}
// Terms must come from the commercial agreement plus explicit tenant certification;
// neither a name containing "full" nor a zero price is proof of coverage.
export function gcInsuranceIds(rows,reviewed,age) {
  if(reviewed?.rental_terms_verified!==true||reviewed?.insurance_terms_verified!==true
    ||reviewed?.insurance_age_verified!==true||reviewed?.no_card_hold!==true
    ||reviewed?.deposit_amount!==0||reviewed?.insurance_excess!==0
    ||!Number.isInteger(age)||!Array.isArray(reviewed.required_insurance_ids)
    ||!reviewed.required_insurance_ids.length)fail("INSURANCE_UNVERIFIED");
  const ids=reviewed.required_insurance_ids.map(id);
  if(new Set(ids).size!==ids.length)fail("INSURANCE_UNVERIFIED");
  for(const k of ids) {
    const r=rows.find(x=>Number(x.id)===k);
    // Exact supplier fields must be certified for the age; never interpret an
    // absent excess or preauthorization value as zero.
    if(!r||money(r.excess_price)!==0)fail("INSURANCE_UNVERIFIED");
    // Actual GoCars sandbox emits an explicit null, not 0. Keep it blocked
    // unless the technical team confirms that this exact representation
    // signifies no pre-authorisation and the reviewed tenant flags agree.
    if(r.preauth_price===null){
      if(reviewed.null_preauth_means_none_verified!==true||!Object.hasOwn(r,"preauth_price")||
        r.per_preauth!=="booking"||r.display_preauth_on_checkout!=="F")fail("INSURANCE_PREAUTH_UNVERIFIED");
    }else if(r.preauth_price===undefined||money(r.preauth_price)!==0)fail("INSURANCE_PREAUTH_UNVERIFIED");
  }
  return ids;
}
export function gcSelectedExtras(rows,reviewed,selections,additionalDriver,mandatory) {
  if(!Array.isArray(selections)||selections.length>20)fail("EXTRAS_INVALID");
  const list=[...mandatory], seen=new Set(mandatory);
  for(const item of selections) {
    const k=id(item.id);
    const approval=reviewed.extras?.find(x=>Number(x.id)===k&&x.approved===true);
    const actual=rows.find(x=>Number(x.id)===k);
    if(!actual||!approval||seen.has(k)||approval.code==="additional_driver"||
      !Number.isSafeInteger(item.quantity)||item.quantity<1||item.quantity>Math.min(Number(approval.max_quantity),Number(actual.max_number_of_extra),20)
      ||!Number.isFinite(Number(approval.max_quantity))||!Number.isFinite(Number(actual.max_number_of_extra)))fail("EXTRAS_INVALID");
    seen.add(k);
    for(let i=0;i<item.quantity;i++)list.push(k);
  }
  if(additionalDriver) {
    const k=id(reviewed.additional_driver_id);
    if(seen.has(k)||reviewed.additional_driver_free_verified!==true||!rows.some(x=>Number(x.id)===k))fail("DRIVER_EXTRA_UNVERIFIED");
    list.push(k);
  }
  if(list.length>30)fail("EXTRAS_INVALID");
  return list;
}
export function gcReservationRequest(prepared,config) {
  const p=prepared?.offer?.provider_quote_data;
  if(!p||config?.customer_fields_verified!==true||config?.model_based_verified!==true)fail("BOOKING_CONFIG_UNVERIFIED");
  const bookingId=String(prepared.ride24_booking_id||"");
  if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(bookingId))fail("IDEMPOTENCY_INVALID");
  const fields=config.customer_fields;
  if(!fields||new Set(Object.values(fields)).size!==4||!["first_name","last_name","email","phone"].every(k=>/^c_[a-z][a-z0-9_]{0,40}$/.test(fields[k])))fail("CUSTOMER_FIELDS_UNVERIFIED");
  const customer=prepared.customer;
  const body={from:p.from,to:p.to,pickup_id:id(p.pickup_id),return_id:id(p.return_id),
    age_group_id:id(p.age_group_id),type_id:id(p.type_id),model_id:id(p.model_id),
    extras:p.extras.map(id),status:"pending",idempotency_key:"ride24-"+bookingId};
  for(const key of ["first_name","last_name","email","phone"])body[fields[key]]=text(customer?.[key]);
  return body;
}
export function gcReceipt(row,reference,prepared) {
  const p=prepared?.offer?.provider_quote_data, status=gcBookingStatus(row,reference);
  if(!p||id(row.car_model_id)!==id(p.model_id)||id(row.car_type_id)!==id(p.type_id)
    ||id(row.pickup_location_id)!==id(p.pickup_id)||id(row.return_location_id)!==id(p.return_id)
    ||row.from!==p.from||row.to!==p.to||Math.round(money(row.total_price)*100)!==Math.round(money(p.total_price)*100))
    fail("BOOKING_RECEIPT_MISMATCH");
  if(!Array.isArray(row.extras))fail("EXTRAS_UNVERIFIED");
  const got=[];
  for(const x of row.extras) {
    const k=id(x.extra_id), n=Number(x.quantity);
    if(!Number.isSafeInteger(n)||n<1||n>30)fail("EXTRAS_UNVERIFIED");
    for(let i=0;i<n;i++)got.push(k);
  }
  if(JSON.stringify(got.sort((a,b)=>a-b))!==JSON.stringify(p.extras.map(id).sort((a,b)=>a-b)))fail("BOOKING_EXTRAS_MISMATCH");
  return status;
}
