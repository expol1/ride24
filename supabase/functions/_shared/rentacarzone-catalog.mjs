// Rent a Car Zone: mapping of supplier data to the Ride24 model, and the
// check of every offer against the commercial terms agreed with the partner.
// Supplier data is never overwritten: an offer that does not confirm the
// agreed terms is withheld, not "corrected".

export const RCZ_AGREED_TERMS = Object.freeze({
  currency: 'EUR',
  deposit: 0,
  maxExcessEur: 200,
  minDriverAge: 25,
  minRentalDays: 3,
  unlimitedMileage: true,
  payAtPickup: true,
  freeCancellationHours: 24,
  additionalDriverFree: true,
});

// Customer-facing insurance wording approved by the owner. Never "full
// insurance" or "no excess".
export const RCZ_INSURANCE_TEXT = Object.freeze({
  pl: 'CDW w cenie – udział własny maks. 200 EUR dla szkód objętych ochroną.',
  en: 'CDW included – maximum excess EUR 200 for covered damage.',
});

// Only free extras are sold. FULL_INSURANCE (agreed to be withdrawn) and any
// extra the partner lists as included in the price are never sent or charged.
export const RCZ_SELLABLE_EXTRAS = Object.freeze({
  BABY_SEAT: ['Fotelik niemowlęcy', 'Baby seat'],
  CHILD_SEAT: ['Fotelik dziecięcy', 'Child seat'],
});

const CLASS_CODES = Object.freeze({
  mini: 'A', economy: 'A', compact: 'B', family: 'B', standard: 'C', intermediate: 'C',
  midsize: 'C', suv: 'D', premium: 'E', luxury: 'E', van: 'F', minivan: 'F',
});

// Partner-confirmed (Cristian, 8.12.2026): ONE physical office (Alsancak); every other
// place is served by delivery and collection of the car. `name` stays the search key
// (matched against the Ride24 location autocomplete); pl/en are the client labels.
// Delivery points never get the office address (or any invented address/coordinates).
const PLACES = Object.freeze({
  ALSANCAK: {name: 'Alsancak – Rent a Car Zone office', city: 'Alsancak', region: 'Kyrenia (Girne)', type: 'office', service: 'office',
    pl: 'Alsancak – biuro Rent a Car Zone', en: 'Alsancak – Rent a Car Zone office',
    note_pl: 'Odbiór i zwrot w biurze wypożyczalni.', note_en: 'Pick-up and return at the rental office.'},
  ECN: {name: 'Ercan Airport (ECN)', city: 'Nicosia', region: 'Nicosia (Lefkoşa)', type: 'airport', iata: 'ECN', service: 'airport_delivery',
    pl: 'Lotnisko Ercan (ECN) – podstawienie auta', en: 'Ercan Airport (ECN) – car delivery',
    note_pl: 'Samochód zostanie podstawiony na lotnisko Ercan i tam odebrany po wynajmie.',
    note_en: 'The car is delivered to Ercan Airport and collected there after the rental.'},
  KYRENIA: {name: 'Kyrenia (Girne)', city: 'Kyrenia', region: 'Kyrenia (Girne)', type: 'city', service: 'city_delivery',
    pl: 'Kyrenia (Girne) – dostawa na terenie miasta', en: 'Kyrenia (Girne) – delivery within the city',
    note_pl: 'Dostawa i odbiór samochodu pod uzgodniony adres na terenie miasta.',
    note_en: 'The car is delivered to and collected from an agreed address within the city.'},
  NICOSIA: {name: 'Nicosia (Lefkoşa)', city: 'Nicosia', region: 'Nicosia (Lefkoşa)', type: 'city', service: 'city_delivery',
    pl: 'Nikozja (Lefkoşa) – dostawa na terenie miasta', en: 'Nicosia (Lefkoşa) – delivery within the city',
    note_pl: 'Dostawa i odbiór samochodu pod uzgodniony adres na terenie miasta.',
    note_en: 'The car is delivered to and collected from an agreed address within the city.'},
  FAMAGUSTA: {name: 'Famagusta (Gazimağusa)', city: 'Famagusta', region: 'Famagusta (Gazimağusa)', type: 'city', service: 'city_delivery',
    pl: 'Famagusta (Gazimağusa) – dostawa na terenie miasta', en: 'Famagusta (Gazimağusa) – delivery within the city',
    note_pl: 'Dostawa i odbiór samochodu pod uzgodniony adres na terenie miasta.',
    note_en: 'The car is delivered to and collected from an agreed address within the city.'},
});
export const RCZ_LOCATION_LABELS = Object.freeze(Object.fromEntries(Object.entries(PLACES).map(([code, p]) =>
  [code, Object.freeze({service: p.service, pl: p.pl, en: p.en, note_pl: p.note_pl, note_en: p.note_en})])));
export const RCZ_COUNTRY = 'North Cyprus';

// Extras the partner may never be asked for, even if still listed.
export const RCZ_NEVER_SOLD = Object.freeze(['FULL_INSURANCE', 'CDW', 'SCDW', 'TP', 'THEFT_PROTECTION']);

const cents = n => Math.round(Number(n) * 100);
const money = n => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const text = (v, max = 200) => typeof v === 'string' ? v.trim().slice(0, max) : '';
const slug = v => text(v, 80).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function rczLocalTime(date, time) {
  const value = String(date ?? '') + 'T' + String(time ?? '').slice(0, 5);
  if (!/^\d{4}-\d\d-\d\dT([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw Error('RCZ_LOCAL_TIME_INVALID');
  return value;
}

export function rczLocations(payload) {
  const rows = Array.isArray(payload?.locations) ? payload.locations : [];
  return rows.flatMap(row => {
    const code = text(row?.code, 40);
    if (!/^[A-Z0-9_-]{2,40}$/.test(code)) return [];
    const known = PLACES[code];
    const airport = row.kind === 'airport';
    const name = known?.name ?? (text(row.name, 120) || code);
    return [{
      external_id: code, country: RCZ_COUNTRY, region: known?.region ?? '', city: known?.city ?? (text(row.city, 80) || null),
      location_name: name, display_name: name, type: known?.type ?? (airport ? 'airport' : 'office'),
      iata_code: airport && known?.iata ? known.iata : null,
      // Agreed and documented (v1.117.0): place fees are already inside the
      // offer/quote total (price.locationFees). Never a second Ride24 location fee.
      extra_fee: false, extra_fee_amount: 0, return_fee_amount: 0,
      // City delivery: the client agrees the delivery address with the partner.
      contact_required: known?.service === 'city_delivery',
      active: true, return_only: false,
    }];
  });
}

// Address, hours and contact of each place as the partner reports them (null
// stays null; nothing is invented). Fees are informational: inside the total.
// Delivery points: no physical address (the partner's office address is never
// shown as one); an airport meeting point only if it is not the office address.
export function rczLocationDetails(payload) {
  const rows = Array.isArray(payload?.locations) ? payload.locations : [];
  const hour = v => /^([01]\d|2[0-3]):[0-5]\d$/.test(text(v, 5)) ? text(v, 5) : null;
  const coord = (v, lim) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= lim ? v : null;
  const office = rows.find(row => PLACES[text(row?.code, 40)]?.service === 'office');
  const officeAddress = text(office?.address, 200).toLowerCase();
  return Object.fromEntries(rows.flatMap(row => {
    const code = text(row?.code, 40);
    if (!/^[A-Z0-9_-]{2,40}$/.test(code)) return [];
    const known = PLACES[code];
    const delivery = known?.service === 'airport_delivery' || known?.service === 'city_delivery';
    const reported = text(row.address, 200) || null;
    const meeting = known?.service === 'airport_delivery' && reported && reported.toLowerCase() !== officeAddress ? reported : null;
    return [[code, {
      service: known?.service ?? null, name_pl: known?.pl ?? null, name_en: known?.en ?? null,
      note_pl: known?.note_pl ?? null, note_en: known?.note_en ?? null,
      address: delivery ? null : reported, meeting_point: meeting,
      city: known ? known.city : (text(row.city, 80) || null), postal_code: delivery ? null : (text(row.postalCode, 20) || null),
      latitude: delivery ? null : coord(row.latitude, 90), longitude: delivery ? null : coord(row.longitude, 180),
      phone: text(row.phone, 40) || null,
      open_24_hours: row.open24Hours === true, opens: hour(row.opens), closes: hour(row.closes),
      pickup_note: text(row.pickupNote, 500) || null, return_note: text(row.returnNote, 500) || null,
      pickup_fee_included: money(row.pickupFee) ? row.pickupFee : null, return_fee_included: money(row.returnFee) ? row.returnFee : null,
      return_allowed: row.returnAllowed !== false,
    }]];
  }));
}

// Fields the partner has still left empty (for the integration report).
// The office needs address, city and phone; delivery points need only hours
// (no own address, no coordinates). Coordinates are never required or invented.
export function rczLocationGaps(payload) {
  const details = rczLocationDetails(payload);
  return Object.entries(details).flatMap(([code, d]) => {
    const required = d.service === 'airport_delivery' || d.service === 'city_delivery' ? []
      : d.service === 'office' ? ['address', 'city', 'phone'] : ['address', 'city', 'phone', 'latitude', 'longitude'];
    const missing = required.filter(k => d[k] === null);
    if (!d.service) missing.push('unknown_location');
    if (!d.open_24_hours && (!d.opens || !d.closes)) missing.push('hours');
    return missing.length ? [{code, missing}] : [];
  });
}

export function rczGroupId(offer) {
  const car = offer?.car;
  const id = [car?.class?.code, car?.brand, car?.model, car?.transmission].map(slug).join('-');
  return /^[a-z0-9-]{5,160}$/.test(id) ? id : null;
}

function excessAmounts(insurance) {
  // "maximum excess EUR 200", "excess up to 200 EUR", "deductible: €200"
  insurance = insurance.replace(/(?:\bEUR|€)\s*(\d)/gi, '$1');
  const found = [];
  for (const m of insurance.matchAll(/(?:excess|deductible|udział)[^0-9]{0,30}(\d{1,5}(?:[.,]\d{1,2})?)/gi)) found.push(Number(m[1].replace(',', '.')));
  for (const m of insurance.matchAll(/(\d{1,5}(?:[.,]\d{1,2})?)\s*(?:€|eur)[^.]{0,30}(?:excess|deductible)/gi)) found.push(Number(m[1].replace(',', '.')));
  return found.filter(Number.isFinite);
}

// Returns the list of agreed terms this offer (or quote) does not confirm.
export function rczComplianceIssues(offer) {
  const issues = [];
  const price = offer?.price ?? offer;
  if ((price?.currency ?? offer?.currency) !== RCZ_AGREED_TERMS.currency) issues.push('CURRENCY_NOT_EUR');
  if (!money(price?.total) || price.total <= 0) issues.push('PRICE_INVALID');
  if (offer?.deposit === null || offer?.deposit === undefined) issues.push('DEPOSIT_NOT_CONFIRMED');
  else if (offer.deposit !== RCZ_AGREED_TERMS.deposit) issues.push('DEPOSIT_NOT_ZERO');
  // CDW with a maximum excess of EUR 200 must be stated by the partner, in the
  // insurance text or in includedExtras; never assumed, never "zero excess".
  const insurance = text(offer?.insurance, 500);
  const included = rczIncludedExtras(offer);
  const statements = [insurance, ...included.map(x => x.name)].filter(Boolean).join(' | ');
  const cdw = /\bCDW\b|collision\s+damage/i.test(statements) || included.some(x => /^CDW$/i.test(x.code));
  if (/\b(no|zero|nil|without)\s+excess\b|\bfull\s+insurance\b|\bexcess\s*:?\s*(€\s*)?0(\.00)?\b/i.test(statements))
    issues.push('INSURANCE_CLAIMS_ZERO_EXCESS');
  else if (!cdw) issues.push('CDW_NOT_CONFIRMED');
  const excess = excessAmounts(statements);
  if (excess.some(n => n > RCZ_AGREED_TERMS.maxExcessEur)) issues.push('EXCESS_ABOVE_AGREED');
  else if (cdw && !excess.length) issues.push('EXCESS_NOT_CONFIRMED');
  if (included.some(x => !/^CDW$/i.test(x.code) && !/\bCDW\b|collision\s+damage/i.test(x.name))) issues.push('INCLUDED_EXTRA_UNKNOWN');
  // VAT is agreed as included: taxesIncluded must say so (vat may then be null).
  if (price?.taxesIncluded === false) issues.push('TAXES_NOT_INCLUDED');
  else if (price?.taxesIncluded !== true) issues.push('TAXES_NOT_CONFIRMED');
  if ('mileageLimitKmPerDay' in (offer ?? {}) && offer.mileageLimitKmPerDay !== null) issues.push('MILEAGE_LIMITED');
  if (Number.isInteger(offer?.minDriverAge) && offer.minDriverAge > RCZ_AGREED_TERMS.minDriverAge) issues.push('MIN_AGE_ABOVE_AGREED');
  if (offer?.payAtPickup !== RCZ_AGREED_TERMS.payAtPickup) issues.push('NOT_PAY_AT_PICKUP');
  return issues;
}

// Issues that only mean "the supplier sent null instead of the agreed value".
// In the TEST environment, and only with an explicit server flag, they may be
// tolerated so the booking journey can be exercised. The offer then carries
// the supplier's null values unchanged and claims neither CDW nor a zero deposit.
export const RCZ_UNCONFIRMED_ONLY = new Set(['DEPOSIT_NOT_CONFIRMED', 'CDW_NOT_CONFIRMED', 'EXCESS_NOT_CONFIRMED', 'TAXES_NOT_CONFIRMED']);

// includedExtras as reported: inside the price, never sent, never charged again.
export function rczIncludedExtras(offer) {
  const rows = Array.isArray(offer?.includedExtras) ? offer.includedExtras : [];
  return rows.flatMap(x => text(x?.code, 40) ? [{code: text(x.code, 40), name: text(x.name, 200)}] : []);
}
export function rczOfferPublishable(offer, environmentName, env) {
  const issues = rczComplianceIssues(offer);
  if (!issues.length) return {publishable: true, issues, confirmedTerms: true};
  const tolerate = environmentName === 'test' && env?.('RENTACARZONE_TEST_ALLOW_UNCONFIRMED_TERMS') === 'true'
    && issues.every(issue => RCZ_UNCONFIRMED_ONLY.has(issue));
  return {publishable: tolerate, issues, confirmedTerms: false};
}

export function rczSearchQuery(input) {
  const pickupLocation = text(input.pickup_location_id, 40);
  const returnLocation = text(input.dropoff_location_id, 40) || pickupLocation;
  if (!/^[A-Z0-9_-]{2,40}$/.test(pickupLocation) || !/^[A-Z0-9_-]{2,40}$/.test(returnLocation))
    throw Error('RCZ_LOCATION_INVALID');
  const query = {pickupLocation, returnLocation,
    pickupAt: rczLocalTime(input.pickup_date, input.pickup_time || '10:00'),
    returnAt: rczLocalTime(input.return_date, input.return_time || '10:00'), lang: 'en'};
  if (Number.isInteger(input.driver_age) && input.driver_age >= 18 && input.driver_age <= 99) query.driverAge = input.driver_age;
  return query;
}

// Offers -> Ride24 vehicle groups (one per class+model+gearbox, cheapest).
// report collects withheld offers so non-compliance is visible, not silent.
/** @param {any} payload @param {{environment?: string, env?: (k: string) => string | undefined, query?: any, report?: any[] | null, terms?: any}} [options] */
export function rczGroups(payload, {environment = 'test', env, query = null, report = null, terms = null} = {}) {
  const classBags = new Map((Array.isArray(terms?.classes) ? terms.classes : [])
    .filter(c => Number.isInteger(c?.bags) && c.bags >= 0).map(c => [slug(c.classCode), c.bags]));
  const offers = Array.isArray(payload?.offers) ? payload.offers : [];
  const seen = new Set();
  const groups = [];
  for (const offer of offers) {
    const id = rczGroupId(offer);
    const car = offer?.car;
    const classCode = CLASS_CODES[slug(car?.class?.code)];
    if (!id || !classCode || seen.has(id)) continue;
    const price = offer.price;
    if (typeof offer.offerId !== 'string' || !offer.offerId || offer.offerId.length > 2000 ||
        !Number.isInteger(price?.days) || price.days < 1 || !money(price.total) || price.total <= 0 ||
        !Number.isInteger(offer.available) || offer.available < 1) continue;
    const verdict = rczOfferPublishable(offer, environment, env);
    if (!verdict.publishable) { report?.push({group: id, issues: verdict.issues}); continue; }
    seen.add(id);
    const photo = text(car.photoUrl, 1000);
    const brandModel = [text(car.brand, 60), text(car.model, 80)].filter(Boolean).join(' ');
    groups.push({
      external_id: id, class_code: classCode, currency: 'EUR',
      example_model: brandModel || null, model: text(car.model, 80) || null,
      transmission: ({automatic: 'Automatic', manual: 'Manual'})[slug(car.transmission)] ?? null,
      fuel_type: text(car.fuel, 40) || null,
      seats: Number.isInteger(car.seats) && car.seats > 0 ? car.seats : null,
      bags: Number.isInteger(car.bags) && car.bags >= 0 ? car.bags : (classBags.get(slug(car.class?.code)) ?? null),
      image: /^https:\/\//i.test(photo) ? photo : null,
      // Supplier values, unchanged: null stays null.
      deposit_amount: offer.deposit ?? null,
      mileage_limit: offer.mileageLimitKmPerDay ?? null,
      features: {
        category_name: text(car.class?.name, 60) || null, year: Number.isInteger(car.year) ? car.year : null,
        supplier_features: Array.isArray(car.features) ? car.features.filter(f => typeof f === 'string').slice(0, 20).map(f => f.slice(0, 60)) : [],
        unlimited_mileage: offer.mileageLimitKmPerDay === null,
        minimum_driver_age: Number.isInteger(offer.minDriverAge) ? offer.minDriverAge : RCZ_AGREED_TERMS.minDriverAge,
        noCreditCard: true, noCardHold: true, pay_at_pickup: true,
        ...(verdict.confirmedTerms ? {cdw_included: true, insurance_excess_max_eur: RCZ_AGREED_TERMS.maxExcessEur,
          insurance_text_pl: RCZ_INSURANCE_TEXT.pl, insurance_text_en: RCZ_INSURANCE_TEXT.en} : {terms_unconfirmed: verdict.issues}),
      },
      public_price: price.total / price.days, price_is_total: true, public_price_total: price.total,
      active: true, location_external_ids: query ? [query.pickupLocation, query.returnLocation] : null,
      quote_reference: offer.offerId.slice(0, 500), quote_expires_at: text(offer.expiresAtUtc, 40) || null,
      provider_quote_data: {
        provider: 'rentacarzone', environment, group: id, offer_id: offer.offerId,
        expires_at: text(offer.expiresAtUtc, 40) || null, query,
        car: {brand: text(car.brand, 60), model: text(car.model, 80), class_code: slug(car.class?.code)},
        days: price.days, daily_rate: price.dailyRate ?? null, rental: price.rental ?? null, total: price.total,
        young_driver_surcharge: price.youngDriverSurcharge ?? null, location_fees: price.locationFees ?? null,
        deposit: offer.deposit ?? null, insurance: offer.insurance ?? null,
        included_extras: rczIncludedExtras(offer), taxes_included: price.taxesIncluded === true, vat: price.vat ?? null,
        min_driver_age: offer.minDriverAge ?? null, mileage_limit_km_per_day: offer.mileageLimitKmPerDay ?? null,
        terms_confirmed: verdict.confirmedTerms,
      },
    });
  }
  return groups;
}

// Catalogue of groups without prices (daily sync of car_classes).
/** @param {any} payload @param {{environment?: string, env?: (k: string) => string | undefined, query?: any, report?: any[] | null}} [options] */
export function rczCatalogue(payload, options) {
  return rczGroups(payload, options).map(({quote_reference, quote_expires_at, provider_quote_data, public_price_total, price_is_total, ...group}) =>
    ({...group, public_price: 0, location_external_ids: null}));
}

// Free extras the customer may add, from the supplier list.
export function rczSellableExtras(payload) {
  const rows = Array.isArray(payload?.extras) ? payload.extras : [];
  return rows.flatMap(row => {
    if (!Object.hasOwn(RCZ_SELLABLE_EXTRAS, row?.code) || row.price !== 0 || row.chargeUnit !== 'free') return [];
    const [pl, en] = RCZ_SELLABLE_EXTRAS[row.code];
    return [{id: row.code, code: row.code, name_pl: pl, name_en: en, billing: 'rental', unit_customer_cents: 0, max_quantity: 3}];
  });
}

export function rczStaticExtras() {
  return Object.entries(RCZ_SELLABLE_EXTRAS).map(([code, [pl, en]]) =>
    ({id: code, code, name_pl: pl, name_en: en, billing: 'rental', unit_customer_cents: 0, max_quantity: 3}));
}

// Itemised supplier quote. The sum of the items must equal the supplier
// total exactly; anything else (e.g. an unknown charge) fails closed.
export function rczQuoteItems(quote, extrasCatalogue) {
  if (quote?.currency !== 'EUR' || !money(quote.total) || !money(quote.rental) || !Number.isInteger(quote.days) || quote.days < 1)
    throw Error('RCZ_QUOTE_INVALID');
  // Agreed: VAT inside the price (vat may be null then), no deposit. A null
  // deposit is "not stated", never 0.
  if (quote.taxesIncluded !== true) throw Error('RCZ_QUOTE_TAXES_NOT_INCLUDED');
  if (quote.deposit !== RCZ_AGREED_TERMS.deposit) throw Error('RCZ_QUOTE_DEPOSIT_NOT_ZERO');
  const included = new Set(rczIncludedExtras(quote).map(x => x.code));
  const items = [];
  for (const line of Array.isArray(quote.extras) ? quote.extras : []) {
    // CDW and anything else listed as included is inside the rental: a charged line for it is a double charge.
    if (included.has(line?.code) || RCZ_NEVER_SOLD.includes(line?.code)) throw Error('RCZ_EXTRA_DOUBLE_CHARGE');
    const entry = extrasCatalogue.find(e => e.code === line?.code);
    if (!entry || !Number.isInteger(line.quantity) || line.quantity < 1 || !money(line.total)) throw Error('RCZ_QUOTE_EXTRA_INVALID');
    // Agreed: child seats are free. A charged seat is not silently accepted.
    if (cents(line.total) !== entry.unit_customer_cents * line.quantity) throw Error('RCZ_EXTRA_NOT_FREE');
    items.push({code: line.code, name: entry.name_en, kind: 'extra', quantity: line.quantity, days: 1, billing: 'rental', total_cents: cents(line.total)});
  }
  const fee = (code, value, name) => {
    if (value === null || value === undefined) return;
    if (!money(value)) throw Error('RCZ_QUOTE_FEE_INVALID');
    if (value > 0) items.push({code, name, kind: 'fee', quantity: 1, days: 1, billing: 'rental', total_cents: cents(value)});
  };
  fee('rcz:location_fees', quote.locationFees, 'Location fees');
  fee('rcz:young_driver', quote.youngDriverSurcharge, 'Young driver surcharge');
  const rentalCents = cents(quote.rental);
  if (rentalCents + items.reduce((n, i) => n + i.total_cents, 0) !== cents(quote.total)) throw Error('RCZ_QUOTE_TOTAL_MISMATCH');
  return {rentalCents, items, totalCents: cents(quote.total)};
}

function names(full) {
  const parts = String(full ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) throw Error('RCZ_DRIVER_DETAILS_REQUIRED');
  return {firstName: parts.slice(0, -1).join(' ').slice(0, 100), lastName: parts.at(-1).slice(0, 100)};
}

function validDate(date) {
  return typeof date === 'string' && /^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().slice(0, 10) === date;
}

export function rczAgeAt(dateOfBirth, pickupAt) {
  const day = String(pickupAt ?? '').slice(0, 10);
  if (!validDate(dateOfBirth) || !validDate(day) || dateOfBirth >= day) throw Error('RCZ_DRIVER_BIRTH_DATE_INVALID');
  return Number(day.slice(0, 4)) - Number(dateOfBirth.slice(0, 4)) - Number(day.slice(5) < dateOfBirth.slice(5));
}

// Free second driver (agreed; GET terms: driver.additionalDriver {allowed, price 0}).
// Same age rule as the main driver. Returns null when none was entered.
const PERSON_NAME = /^[\p{L}][\p{L}\p{M} .'’-]{0,99}$/u;
export function rczAdditionalDriver(input, pickupAt) {
  if (input === null || input === undefined) return null;
  if (typeof input !== 'object' || Array.isArray(input)) throw Error('RCZ_ADDITIONAL_DRIVER_INVALID');
  const firstName = text(input.first_name ?? input.firstName, 100).replace(/\s+/g, ' ');
  const lastName = text(input.last_name ?? input.lastName, 100).replace(/\s+/g, ' ');
  const dateOfBirth = input.date_of_birth ?? input.dateOfBirth;
  const licence = text(input.licence_number ?? input.licenceNumber, 40).replace(/\s+/g, '');
  if (!firstName && !lastName && !dateOfBirth && !licence) return null;
  if (!PERSON_NAME.test(firstName) || !PERSON_NAME.test(lastName)) throw Error('RCZ_ADDITIONAL_DRIVER_INVALID');
  if (licence && !/^[A-Za-z0-9/-]{3,40}$/.test(licence)) throw Error('RCZ_ADDITIONAL_DRIVER_INVALID');
  let age;
  try { age = rczAgeAt(dateOfBirth, pickupAt); } catch { throw Error('RCZ_ADDITIONAL_DRIVER_INVALID'); }
  if (age > 99) throw Error('RCZ_ADDITIONAL_DRIVER_INVALID');
  if (age < RCZ_AGREED_TERMS.minDriverAge) throw Error('RCZ_ADDITIONAL_DRIVER_TOO_YOUNG');
  return {firstName, lastName, dateOfBirth, ...(licence ? {licenceNumber: licence} : {})};
}

// Only the partner's own free, allowed second driver is used.
export function rczAdditionalDriverOffered(terms) {
  const rule = terms?.driver?.additionalDriver;
  return rule?.allowed === true && rule.price === 0;
}

// POST /bookings body. expectedTotal is the total the customer accepted.
/** @param {{offerId: string, partnerReference: string, expectedTotal: number, driver: any, extras?: any[], reservationCode?: string | null,
 *   pickupAt: string, language?: string, flightNumber?: string | null, additionalDriver?: any}} args */
export function rczBookingRequest({offerId, partnerReference, expectedTotal, driver, extras = [], reservationCode = null,
  pickupAt, language = 'en', flightNumber = null, additionalDriver = null}) {
  const {firstName, lastName} = names(driver?.name);
  const phone = String(driver?.phone ?? '').replace(/[\s()-]/g, '');
  if (typeof driver?.email !== 'string' || !/^[^\s@]{1,64}@[^\s@]{1,255}$/.test(driver.email) || !/^\+[1-9]\d{6,14}$/.test(phone))
    throw Error('RCZ_DRIVER_DETAILS_REQUIRED');
  if (rczAgeAt(driver.date_of_birth, pickupAt) < RCZ_AGREED_TERMS.minDriverAge) throw Error('RCZ_DRIVER_TOO_YOUNG');
  if (!money(expectedTotal) || expectedTotal <= 0) throw Error('RCZ_EXPECTED_TOTAL_REQUIRED');
  if (typeof offerId !== 'string' || !offerId) throw Error('RCZ_OFFER_REQUIRED');
  const cleanExtras = extras.map(({code, quantity}) => {
    if (!Object.hasOwn(RCZ_SELLABLE_EXTRAS, code) || !Number.isInteger(quantity) || quantity < 1 || quantity > 3) throw Error('RCZ_EXTRA_INVALID');
    return {code, quantity};
  });
  const flight = text(flightNumber, 20).replace(/[^A-Za-z0-9 ]/g, '');
  const second = rczAdditionalDriver(additionalDriver, pickupAt);
  return {
    offerId, partnerReference, expectedTotal: cents(expectedTotal) / 100,
    driver: {firstName, lastName, email: driver.email.trim(), phone, dateOfBirth: driver.date_of_birth},
    extras: cleanExtras,
    ...(second ? {additionalDriver: second} : {}),
    ...(flight ? {flightNumber: flight} : {}),
    notes: ('Ride24 booking ' + (text(reservationCode, 40) || partnerReference)).slice(0, 1000),
    lang: ['pl', 'en'].includes(language) ? language : 'en',
  };
}

// Supplier status -> Ride24 workflow status.
export const RCZ_STATUSES = Object.freeze(['pending', 'confirmed', 'active', 'completed', 'cancelled', 'no_show']);

// Verifies that the supplier booking is the one Ride24 asked for (reference,
// mode, money, places, times) before any voucher or refund depends on it.
export function rczReceipt(row, expected) {
  const ref = text(row?.bookingNumber, 40);
  if (!ref || row?.partnerReference !== expected.partnerReference) throw Error('RCZ_REFERENCE_MISMATCH');
  if (row.test !== (expected.environment === 'test')) throw Error('RCZ_ENVIRONMENT_MISMATCH');
  if (expected.environment === 'test' && !ref.startsWith('T-')) throw Error('RCZ_TEST_NUMBER_INVALID');
  if (!RCZ_STATUSES.includes(row.status)) return {reference: ref, status: 'pending', supplier_status: String(row.status ?? ''), needs_manual_review: true};
  if (row.status === 'cancelled')
    return {reference: ref, status: 'rejected', supplier_status: row.status, definitive_rejection: true};
  // The second driver must be the one sent (name only: no other personal data is read back).
  const second = expected.additionalDriver;
  const fold = v => String(v ?? '').normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
  const driverOk = second ? fold(row.additionalDriverName) === fold(second.firstName + ' ' + second.lastName) : !text(row.additionalDriverName, 200);
  // A booking deposit other than the agreed 0 (null included: "not stated") is never accepted automatically.
  const compatible = driverOk && row.deposit === RCZ_AGREED_TERMS.deposit &&
    row.currency === 'EUR' && cents(row.total) === cents(expected.expectedTotal) &&
    row.pickupLocation === expected.query.pickupLocation && row.returnLocation === expected.query.returnLocation &&
    row.pickupAt === expected.query.pickupAt && row.returnAt === expected.query.returnAt;
  // active/completed/no_show first seen by the dispatcher, or any mismatch,
  // goes to manual review: never an automatic voucher or refund.
  return {reference: ref, status: row.status, supplier_status: row.status,
    needs_manual_review: !compatible || !['pending', 'confirmed'].includes(row.status)};
}
