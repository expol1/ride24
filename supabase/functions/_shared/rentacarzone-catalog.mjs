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
});

// Customer-facing insurance wording approved by the owner. Never "full
// insurance" or "no excess".
export const RCZ_INSURANCE_TEXT = Object.freeze({
  pl: 'CDW w cenie – udział własny maks. 200 EUR dla szkód objętych ochroną.',
  en: 'CDW included – maximum excess of EUR 200 for covered damage.',
});

// Only free extras are sold until the partner explains what the paid
// FULL_INSURANCE extra covers (it must not suggest the CDW is missing).
export const RCZ_SELLABLE_EXTRAS = Object.freeze({
  BABY_SEAT: ['Fotelik niemowlęcy', 'Baby seat'],
  CHILD_SEAT: ['Fotelik dziecięcy', 'Child seat'],
});

const CLASS_CODES = Object.freeze({
  mini: 'A', economy: 'A', compact: 'B', family: 'B', standard: 'C', intermediate: 'C',
  midsize: 'C', suv: 'D', premium: 'E', luxury: 'E', van: 'F', minivan: 'F',
});

const PLACES = Object.freeze({
  ECN: {name: 'Ercan Airport (ECN)', city: 'Nicosia', region: 'Nicosia (Lefkoşa)', type: 'airport', iata: 'ECN'},
  ALSANCAK: {name: 'Alsancak – Rent a Car Zone office', city: 'Alsancak', region: 'Kyrenia (Girne)', type: 'office'},
  KYRENIA: {name: 'Kyrenia (Girne)', city: 'Kyrenia', region: 'Kyrenia (Girne)', type: 'city'},
  NICOSIA: {name: 'Nicosia (Lefkoşa)', city: 'Nicosia', region: 'Nicosia (Lefkoşa)', type: 'city'},
  FAMAGUSTA: {name: 'Famagusta (Gazimağusa)', city: 'Famagusta', region: 'Famagusta (Gazimağusa)', type: 'city'},
});
export const RCZ_COUNTRY = 'North Cyprus';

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
    const pickupFee = money(row.pickupFee) ? row.pickupFee : 0;
    const returnFee = money(row.returnFee) ? row.returnFee : 0;
    return [{
      external_id: code, country: RCZ_COUNTRY, region: known?.region ?? '', city: known?.city ?? (text(row.city, 80) || null),
      location_name: name, display_name: name, type: known?.type ?? (airport ? 'airport' : 'office'),
      iata_code: airport && known?.iata ? known.iata : null,
      // Supplier place fees are kept as reported; the shared pricing check
      // blocks API offers with location fees it cannot reprice.
      extra_fee: pickupFee > 0, extra_fee_amount: pickupFee, return_fee_amount: returnFee,
      active: true, return_only: false,
    }];
  });
}

export function rczGroupId(offer) {
  const car = offer?.car;
  const id = [car?.class?.code, car?.brand, car?.model, car?.transmission].map(slug).join('-');
  return /^[a-z0-9-]{5,160}$/.test(id) ? id : null;
}

function excessAmounts(insurance) {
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
  const insurance = text(offer?.insurance, 500);
  if (!insurance) issues.push('CDW_NOT_CONFIRMED');
  else {
    if (/\b(no|zero|nil|without)\s+excess\b|\bfull\s+insurance\b|\bexcess\s*:?\s*(€\s*)?0(\.00)?\b/i.test(insurance))
      issues.push('INSURANCE_CLAIMS_ZERO_EXCESS');
    else if (!/\bCDW\b|collision\s+damage/i.test(insurance)) issues.push('CDW_NOT_CONFIRMED');
    if (excessAmounts(insurance).some(n => n > RCZ_AGREED_TERMS.maxExcessEur)) issues.push('EXCESS_ABOVE_AGREED');
  }
  if ('mileageLimitKmPerDay' in (offer ?? {}) && offer.mileageLimitKmPerDay !== null) issues.push('MILEAGE_LIMITED');
  if (Number.isInteger(offer?.minDriverAge) && offer.minDriverAge > RCZ_AGREED_TERMS.minDriverAge) issues.push('MIN_AGE_ABOVE_AGREED');
  if (offer?.payAtPickup !== RCZ_AGREED_TERMS.payAtPickup) issues.push('NOT_PAY_AT_PICKUP');
  return issues;
}

// Issues that only mean "the supplier sent null instead of the agreed value".
// In the TEST environment, and only with an explicit server flag, they may be
// tolerated so the booking journey can be exercised. The offer then carries
// the supplier's null values unchanged and claims neither CDW nor a zero deposit.
const UNCONFIRMED_ONLY = new Set(['DEPOSIT_NOT_CONFIRMED', 'CDW_NOT_CONFIRMED']);
export function rczOfferPublishable(offer, environmentName, env) {
  const issues = rczComplianceIssues(offer);
  if (!issues.length) return {publishable: true, issues, confirmedTerms: true};
  const tolerate = environmentName === 'test' && env?.('RENTACARZONE_TEST_ALLOW_UNCONFIRMED_TERMS') === 'true'
    && issues.every(issue => UNCONFIRMED_ONLY.has(issue));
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
/** @param {any} payload @param {{environment?: string, env?: (k: string) => string | undefined, query?: any, report?: any[] | null}} [options] */
export function rczGroups(payload, {environment = 'test', env, query = null, report = null} = {}) {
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
      bags: Number.isInteger(car.bags) && car.bags >= 0 ? car.bags : null,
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
  const items = [];
  for (const line of Array.isArray(quote.extras) ? quote.extras : []) {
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

// POST /bookings body. expectedTotal is the total the customer accepted.
export function rczBookingRequest({offerId, partnerReference, expectedTotal, driver, extras = [], reservationCode = null,
  pickupAt, language = 'en', flightNumber = null}) {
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
  return {
    offerId, partnerReference, expectedTotal: cents(expectedTotal) / 100,
    driver: {firstName, lastName, email: driver.email.trim(), phone, dateOfBirth: driver.date_of_birth},
    extras: cleanExtras,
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
  const compatible = row.currency === 'EUR' && cents(row.total) === cents(expected.expectedTotal) &&
    row.pickupLocation === expected.query.pickupLocation && row.returnLocation === expected.query.returnLocation &&
    row.pickupAt === expected.query.pickupAt && row.returnAt === expected.query.returnAt;
  // active/completed/no_show first seen by the dispatcher, or any mismatch,
  // goes to manual review: never an automatic voucher or refund.
  return {reference: ref, status: row.status, supplier_status: row.status,
    needs_manual_review: !compatible || !['pending', 'confirmed'].includes(row.status)};
}
