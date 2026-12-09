// Rent a Car Zone adapter: contract tests with a fake transport. No network,
// no Stripe, no database, no secrets. Fixtures are real TEST API answers
// (7 Dec 2026) with offer ids replaced.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import {webcrypto} from 'node:crypto';
import {
  RCZ_PARTNER_ID, rczEnvironment, assertRczIdentity, rczEnabled, rczSalesOpen, rczFulfillmentAllowed, rczTestCheckoutAllowed, rczTestDeployment, rczOffersVisible,
  assertRczPreparedEnvironment, rczPartnerReference, rczReferenceEnvironment,
} from '../supabase/functions/_shared/rentacarzone-environment.mjs';
import {rczClient, rczRateLimiter, RczError} from '../supabase/functions/_shared/rentacarzone-client.mjs';
import {
  rczComplianceIssues, rczOfferPublishable, rczGroups, rczCatalogue, rczLocations, rczSearchQuery, rczQuoteItems,
  rczStaticExtras, rczBookingRequest, rczReceipt, rczDriverAge, RCZ_INSURANCE_TEXT, RCZ_NEVER_SOLD,
  rczLocationDetails, rczLocationGaps, rczAdditionalDriver, rczAdditionalDriverOffered, RCZ_LOCATION_LABELS,
} from '../supabase/functions/_shared/rentacarzone-catalog.mjs';
import {prepareRcz, createRcz, readRcz, cancelRcz} from '../supabase/functions/_shared/rentacarzone-fulfillment.mjs';
import {verifyRczWebhook, rczSignature} from '../supabase/functions/_shared/rentacarzone-webhook.mjs';
import {rczPendingConfig, rczPendingDeadline, rczPickupMs, advanceRczPendingTimeout} from '../supabase/functions/_shared/rentacarzone-deadline.mjs';
import {advanceApiPayment} from '../supabase/functions/_shared/api-payment-flow.mjs';

if (!globalThis.crypto?.subtle) globalThis.crypto = webcrypto;
const fixture = name => JSON.parse(readFileSync(new URL('./fixtures/rentacarzone/' + name, import.meta.url), 'utf8'));
const OFFERS = fixture('offers-ecn-2027-03.json');
const TEST_KEY = 'rcz_test_' + 'A'.repeat(32);
const LIVE_KEY = 'rcz_live_' + 'B'.repeat(32);
const envOf = vars => k => vars[k];
const creds = (environment) => ({partner_id: RCZ_PARTNER_ID, rentacarzone_environment: environment});
// SIMULATION of an offer with every agreed term stated by the partner.
const compliant = offer => ({...offer, deposit: 0, insurance: 'CDW included, excess max EUR 200 for covered damage',
  price: {...offer.price, taxesIncluded: true}});
// Real TEST API responses captured on 2026-12-07 after the partner's v1.117.0 release (offerIds replaced).
const OFFERS_V1117 = fixture('offers-ecn-v1117.json');
const BOOKING_ID = '0b9c8d7e-1234-4abc-8def-0123456789ab';

// ---------- environment and switches ----------
test('environment: TEST by default, key only from its own secret, never across modes', () => {
  const e = rczEnvironment(creds(undefined), envOf({RENTACARZONE_API_TEST_KEY: TEST_KEY}));
  assert.equal(e.name, 'test'); assert.equal(e.token, TEST_KEY); assert.equal(e.base, 'https://api.rentacarzone.com/partner/v1');
  assert.throws(() => rczEnvironment(creds('test'), envOf({})), /RCZ_TEST_API_KEY_REQUIRED/);
  assert.throws(() => rczEnvironment(creds('live'), envOf({RENTACARZONE_API_TEST_KEY: TEST_KEY})), /RCZ_LIVE_API_KEY_REQUIRED/);
  // A test key placed in the LIVE secret (or the other way) is refused.
  assert.throws(() => rczEnvironment(creds('live'), envOf({RENTACARZONE_API_LIVE_KEY: TEST_KEY})), /RCZ_API_KEY_ENVIRONMENT_MISMATCH/);
  assert.throws(() => rczEnvironment(creds('test'), envOf({RENTACARZONE_API_TEST_KEY: LIVE_KEY})), /RCZ_API_KEY_ENVIRONMENT_MISMATCH/);
  assert.throws(() => rczEnvironment(creds('test'), envOf({RENTACARZONE_API_TEST_KEY: TEST_KEY, RENTACARZONE_API_LIVE_KEY: TEST_KEY})), /REUSED/);
  assert.throws(() => rczEnvironment({partner_id: '510e5ce5-60e7-4c51-82d5-0308bcf9b446'}, envOf({RENTACARZONE_API_TEST_KEY: TEST_KEY})), /RCZ_PARTNER_MISMATCH/);
  assert.throws(() => rczEnvironment(creds('sandbox'), envOf({RENTACARZONE_API_TEST_KEY: TEST_KEY})), /RCZ_ENVIRONMENT_INVALID/);
  assert.equal(rczEnvironment(creds('live'), envOf({RENTACARZONE_API_LIVE_KEY: LIVE_KEY})).name, 'live');
});

test('ping identity: Ride24 in the same mode only', () => {
  const e = {name: 'test'};
  assert.deepEqual(assertRczIdentity({partner: 'Ride24', mode: 'test', apiVersion: '1.0'}, e), {partner: 'Ride24', mode: 'test', apiVersion: '1.0'});
  assert.throws(() => assertRczIdentity({partner: 'Other site', mode: 'test'}, e), /IDENTITY/);
  assert.throws(() => assertRczIdentity({partner: 'Ride24', mode: 'live'}, e), /RCZ_ENVIRONMENT_MISMATCH/);
});

test('kill switch: only this partner, off by default, closes sales at once', () => {
  assert.equal(rczEnabled(envOf({})), false);
  assert.equal(rczEnabled(envOf({RENTACARZONE_ENABLED: 'yes'})), false);
  const on = envOf({RENTACARZONE_ENABLED: 'true'});
  assert.equal(rczSalesOpen({api_enabled: true, active: true}, on), true);
  assert.equal(rczSalesOpen({api_enabled: false, active: true}, on), false, 'database sales flag still required');
  assert.equal(rczSalesOpen({api_enabled: true, active: true}, envOf({})), false, 'switch off closes sales');
  assert.equal(rczSalesOpen({api_enabled: true, active: false}, on), false);
});

test('offer visibility: TEST offers never on the production project; LIVE offers unaffected', () => {
  const test = rczEnvironment(creds('test'), envOf({RENTACARZONE_API_TEST_KEY: TEST_KEY}));
  const live = rczEnvironment(creds('live'), envOf({RENTACARZONE_API_LIVE_KEY: LIVE_KEY}));
  const prod = {SUPABASE_URL: 'https://zwyerdeuvyzgkgwglowr.supabase.co'};
  assert.equal(rczOffersVisible(test, envOf(prod)), false, 'production');
  assert.equal(rczOffersVisible(test, envOf({...prod, RIDE24_DEPLOYMENT_ENVIRONMENT: 'test'})), false, 'production even when marked test');
  assert.equal(rczOffersVisible(test, envOf({})), false, 'unknown deployment');
  assert.equal(rczOffersVisible(test, envOf({SUPABASE_URL: 'http://127.0.0.1:54321'})), true, 'local stack');
  assert.equal(rczOffersVisible(test, envOf({SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co'})), false, 'hosted, not declared test');
  assert.equal(rczOffersVisible(test, envOf({SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co', RIDE24_DEPLOYMENT_ENVIRONMENT: 'test'})), true);
  assert.equal(rczOffersVisible(live, envOf(prod)), true, 'LIVE offers on production');
  assert.equal(rczOffersVisible({...test, name: 'live'}, envOf(prod)), false, 'mixed environment object');
  assert.equal(rczOffersVisible(null, envOf(prod)), false);
});

test('paid fulfilment gates: TEST needs every TEST gate, LIVE needs approval + Stripe LIVE + public sales or controlled owner', () => {
  const t = {name: 'test', provider: 'rentacarzone_test', token: 'rcz_test_' + 'a'.repeat(32)}, l = {name: 'live'};
  const ok = {RENTACARZONE_ENABLED: 'true', RENTACARZONE_TEST_CHECKOUT_ENABLED: 'true', STRIPE_SECRET_KEY: 'sk_test_x', SUPABASE_URL: 'http://kong:8000'};
  assert.equal(rczFulfillmentAllowed(t, envOf(ok)), true, 'all TEST gates on a local stack');
  assert.equal(rczTestCheckoutAllowed(t, envOf(ok)), true);
  for (const host of ['http://127.0.0.1:54321', 'http://localhost:54321', 'http://host.docker.internal:54321'])
    assert.equal(rczTestCheckoutAllowed(t, envOf({...ok, SUPABASE_URL: host})), true, host);
  // Each gate alone blocks; defaults (absent values) block.
  for (const [k, v] of [['RENTACARZONE_ENABLED', undefined], ['RENTACARZONE_ENABLED', 'TRUE'], ['RENTACARZONE_TEST_CHECKOUT_ENABLED', undefined],
    ['RENTACARZONE_TEST_CHECKOUT_ENABLED', '1'], ['STRIPE_SECRET_KEY', 'sk_live_x'], ['STRIPE_SECRET_KEY', undefined], ['SUPABASE_URL', undefined],
    ['SUPABASE_URL', 'not a url']])
    assert.equal(rczTestCheckoutAllowed(t, envOf({...ok, [k]: v})), false, `${k}=${v}`);
  assert.equal(rczTestCheckoutAllowed({...t, token: 'rcz_live_' + 'a'.repeat(32)}, envOf(ok)), false, 'LIVE supplier key');
  assert.equal(rczTestCheckoutAllowed({...t, name: 'live'}, envOf(ok)), false, 'LIVE supplier environment');
  assert.equal(rczTestCheckoutAllowed(null, envOf(ok)), false, 'no supplier environment');
  // Production project: never, even with every flag and an explicit test declaration.
  const prod = {...ok, SUPABASE_URL: 'https://zwyerdeuvyzgkgwglowr.supabase.co', RIDE24_DEPLOYMENT_ENVIRONMENT: 'test'};
  assert.equal(rczTestDeployment(envOf(prod)), false);
  assert.equal(rczTestCheckoutAllowed(t, envOf(prod)), false);
  assert.equal(rczFulfillmentAllowed(t, envOf(prod)), false);
  // A hosted project other than production only when explicitly declared test.
  assert.equal(rczTestDeployment(envOf({SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co'})), false);
  assert.equal(rczTestDeployment(envOf({SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co', RIDE24_DEPLOYMENT_ENVIRONMENT: 'test'})), true);
  assert.equal(rczTestDeployment(envOf({SUPABASE_URL: 'https://example.com', RIDE24_DEPLOYMENT_ENVIRONMENT: 'test'})), false);
  assert.equal(rczFulfillmentAllowed(t, envOf({RENTACARZONE_TEST_CHECKOUT_ENABLED: 'true', STRIPE_SECRET_KEY: 'sk_test_x'})), false, 'master switch');
  assert.equal(rczFulfillmentAllowed(l, envOf({RENTACARZONE_ENABLED: 'true', STRIPE_SECRET_KEY: 'sk_live_x'})), false);
  assert.equal(rczFulfillmentAllowed(l, envOf({RENTACARZONE_ENABLED: 'true', RENTACARZONE_LIVE_FULFILLMENT_APPROVED: 'true', STRIPE_SECRET_KEY: 'sk_test_x'})), false);
  assert.equal(rczFulfillmentAllowed(l, envOf({RENTACARZONE_ENABLED: 'true', RENTACARZONE_LIVE_FULFILLMENT_APPROVED: 'true', STRIPE_SECRET_KEY: 'sk_live_x'})), false,
    'unpublished LIVE without the controlled owner');
  assert.equal(rczFulfillmentAllowed(l, envOf({RENTACARZONE_ENABLED: 'true', RENTACARZONE_LIVE_FULFILLMENT_APPROVED: 'true', STRIPE_SECRET_KEY: 'sk_live_x',
    RENTACARZONE_LIVE_PUBLIC_SALES: 'true'})), true, 'published LIVE');
});

test('references: unique per booking, environment-bound, switch protection', () => {
  const t = rczEnvironment(creds('test'), envOf({RENTACARZONE_API_TEST_KEY: TEST_KEY}));
  const l = rczEnvironment(creds('live'), envOf({RENTACARZONE_API_LIVE_KEY: LIVE_KEY}));
  assert.equal(rczPartnerReference(t, BOOKING_ID), 'R24-RCZT-' + BOOKING_ID);
  assert.equal(rczPartnerReference(l, BOOKING_ID), 'R24-RCZ-' + BOOKING_ID);
  assert.throws(() => rczPartnerReference(t, 'not-a-uuid'), /RCZ_BOOKING_ID_INVALID/);
  assert.equal(rczReferenceEnvironment('R24-RCZT-' + BOOKING_ID).name, 'test');
  assert.equal(rczReferenceEnvironment('R24-RCZ-' + BOOKING_ID).name, 'live');
  assert.equal(rczReferenceEnvironment('R24-PRM-' + BOOKING_ID), null);
  const prepared = {provider: 'rentacarzone_test', request: {partnerReference: 'R24-RCZT-' + BOOKING_ID}};
  assert.doesNotThrow(() => assertRczPreparedEnvironment(prepared, t));
  assert.throws(() => assertRczPreparedEnvironment(prepared, l), /RCZ_ENVIRONMENT_SWITCHED/);
});

// ---------- HTTP client ----------
function fakeTransport(handler) {
  const calls = [];
  const transport = async (url, init) => {
    calls.push({url: String(url), init});
    const r = await handler(String(url), init, calls.length);
    if (r instanceof Error) throw r;
    const {status = 200, body = {}, headers = {}} = r;
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), {status, headers});
  };
  return {transport, calls};
}
const noWait = {limiter: async () => {}, sleep: async () => {}};
const ENV = {base: 'https://api.rentacarzone.com/partner/v1', token: TEST_KEY, name: 'test', referencePrefix: 'R24-RCZT-', provider: 'rentacarzone_test'};

test('client: bearer key in header only, Content-Length on empty POST (supplier answers 411 otherwise)', async () => {
  const {transport, calls} = fakeTransport(() => ({body: {bookingNumber: 'T-ABC123', status: 'cancelled'}}));
  const api = rczClient(ENV, {transport, ...noWait});
  await api.cancel('T-ABC123');
  assert.equal(calls[0].url, 'https://api.rentacarzone.com/partner/v1/bookings/T-ABC123/cancel');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.body, '', 'empty body => Content-Length: 0');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer ' + TEST_KEY);
  assert.equal(calls[0].init.redirect, 'error');
  assert.ok(!calls[0].url.includes(TEST_KEY));
  assert.throws(() => api.booking('../ping'), /RCZ_BOOKING_NUMBER_INVALID/);
});

test('client: 429 honours a short Retry-After once, a long one is returned to the caller', async () => {
  let slept = 0;
  const short = fakeTransport((u, i, n) => n === 1 ? {status: 429, body: {error: {code: 'rate_limited'}}, headers: {'Retry-After': '2'}} : {body: {offers: []}});
  await rczClient(ENV, {transport: short.transport, limiter: async () => {}, sleep: async ms => { slept += ms; }}).offers({pickupLocation: 'ECN'});
  assert.equal(short.calls.length, 2); assert.equal(slept, 2000);
  const long = fakeTransport(() => ({status: 429, body: {error: {code: 'rate_limited'}}, headers: {'Retry-After': '40'}}));
  await assert.rejects(rczClient(ENV, {transport: long.transport, ...noWait}).offers({}), e => e instanceof RczError && e.code === 'rate_limited' && e.retryAfter === 40);
  assert.equal(long.calls.length, 1);
});

test('client: timeout/5xx retries the SAME booking body; a shaped 4xx refusal is never retried', async () => {
  const flaky = fakeTransport((u, i, n) => n === 1 ? new TypeError('timeout') : n === 2 ? {status: 502, body: '<html>'} : {status: 200, body: {bookingNumber: 'T-1', partnerReference: 'R'}});
  const body = {partnerReference: 'R24-RCZT-x', offerId: 'o'};
  const res = await rczClient(ENV, {transport: flaky.transport, ...noWait}).createBooking(body);
  assert.equal(res.data.bookingNumber, 'T-1');
  assert.equal(flaky.calls.length, 3);
  assert.ok(flaky.calls.every(c => c.init.body === JSON.stringify(body)), 'identical partnerReference on every retry');
  const refused = fakeTransport(() => ({status: 409, body: {error: {code: 'sold_out', field: 'offerId'}, traceId: 'T1'}}));
  await assert.rejects(rczClient(ENV, {transport: refused.transport, ...noWait}).createBooking(body), e => e.code === 'sold_out' && e.status === 409 && e.traceId === 'T1');
  assert.equal(refused.calls.length, 1);
  assert.throws(() => rczClient(ENV, {transport: refused.transport, ...noWait}).createBooking({}), /PARTNER_REFERENCE_REQUIRED/);
});

test('client: error objects never contain the key', async () => {
  const {transport} = fakeTransport(() => ({status: 401, body: {error: {code: 'invalid_key', message: 'bad'}}}));
  const error = await rczClient(ENV, {transport, ...noWait}).ping().catch(e => e);
  assert.equal(error.code, 'invalid_key');
  assert.ok(!JSON.stringify({...error, message: error.message, stack: error.stack}).includes(TEST_KEY));
});

test('rate limiter: stays under the supplier limits and waits instead of hitting 429', async () => {
  let now = 0; const waits = [];
  const acquire = rczRateLimiter({search: 2, booking: 1, other: 2}, () => now, async ms => { waits.push(ms); now += ms; });
  await acquire('search'); await acquire('search');
  await acquire('search', 70000);
  assert.equal(waits.length, 1); assert.ok(waits[0] > 59000);
  await acquire('booking');
  await assert.rejects(acquire('booking', 1000), e => e.code === 'rate_limited');
});

// ---------- terms compliance and mapping ----------
test('compliance: first real TEST offers (before v1.117.0) confirm neither deposit 0, CDW nor taxes => withheld', () => {
  for (const offer of OFFERS.offers) assert.deepEqual(rczComplianceIssues(offer), ['DEPOSIT_NOT_CONFIRMED', 'CDW_NOT_CONFIRMED', 'TAXES_NOT_CONFIRMED']);
  const report = [];
  assert.deepEqual(rczGroups(OFFERS, {environment: 'live', env: envOf({}), report}), []);
  assert.equal(report.length, 5);
});

test('compliance: wording that claims zero excess / full insurance or other terms is refused', () => {
  const base = compliant(OFFERS.offers[0]);
  assert.deepEqual(rczComplianceIssues(base), []);
  assert.ok(rczComplianceIssues({...base, insurance: 'Full insurance, no excess'}).includes('INSURANCE_CLAIMS_ZERO_EXCESS'));
  assert.ok(rczComplianceIssues({...base, insurance: 'CDW, excess EUR 500'}).includes('EXCESS_ABOVE_AGREED'));
  assert.ok(rczComplianceIssues({...base, deposit: 200}).includes('DEPOSIT_NOT_ZERO'));
  assert.ok(rczComplianceIssues({...base, mileageLimitKmPerDay: 250}).includes('MILEAGE_LIMITED'));
  assert.ok(rczComplianceIssues({...base, minDriverAge: 30}).includes('MIN_AGE_ABOVE_AGREED'));
  assert.ok(rczComplianceIssues({...base, payAtPickup: false}).includes('NOT_PAY_AT_PICKUP'));
  assert.ok(rczComplianceIssues({...base, price: {...base.price, currency: 'TRY'}}).includes('CURRENCY_NOT_EUR'));
});

test('TEST-only tolerance of null deposit/CDW never applies to LIVE nor masks the data', () => {
  const env = envOf({RENTACARZONE_TEST_ALLOW_UNCONFIRMED_TERMS: 'true'});
  assert.equal(rczOfferPublishable(OFFERS.offers[0], 'live', env).publishable, false);
  assert.equal(rczOfferPublishable(OFFERS.offers[0], 'test', envOf({})).publishable, false);
  assert.equal(rczOfferPublishable(OFFERS.offers[0], 'test', env).publishable, true);
  assert.equal(rczOfferPublishable({...OFFERS.offers[0], deposit: 200}, 'test', env).publishable, false);
  const groups = rczGroups(OFFERS, {environment: 'test', env});
  assert.equal(groups.length, 5);
  for (const g of groups) {
    assert.equal(g.deposit_amount, null, 'null stays null, never 0');
    assert.equal(g.features.cdw_included, undefined);
    assert.deepEqual(g.features.terms_unconfirmed, ['DEPOSIT_NOT_CONFIRMED', 'CDW_NOT_CONFIRMED', 'TAXES_NOT_CONFIRMED']);
  }
});

test('mapping: compliant offers -> Ride24 groups with total price, photo, gearbox, seats, unlimited km', () => {
  const query = rczSearchQuery({pickup_location_id: 'ECN', dropoff_location_id: 'ECN', pickup_date: '2027-03-10', return_date: '2027-03-17', pickup_time: '10:00:00', return_time: '10:00'});
  assert.deepEqual(query, {pickupLocation: 'ECN', returnLocation: 'ECN', pickupAt: '2027-03-10T10:00', returnAt: '2027-03-17T10:00', lang: 'en'});
  const groups = rczGroups({...OFFERS, offers: OFFERS.offers.map(compliant)}, {environment: 'live', env: envOf({}), query});
  assert.equal(groups.length, 5);
  const g = groups[0];
  assert.equal(g.external_id, 'economy-nissan-march-automatic');
  assert.equal(g.class_code, 'A'); assert.equal(g.example_model, 'Nissan March'); assert.equal(g.transmission, 'Automatic');
  assert.equal(g.seats, 5); assert.equal(g.bags, null, 'supplier gave no bags');
  assert.match(g.image, /^https:\/\//);
  assert.equal(g.price_is_total, true); assert.equal(g.public_price_total, 218.19); assert.equal(g.currency, 'EUR');
  assert.equal(Math.round(g.public_price * 7 * 100), 21819);
  assert.equal(g.mileage_limit, null); assert.equal(g.features.unlimited_mileage, true);
  assert.equal(g.deposit_amount, 0); assert.equal(g.features.cdw_included, true);
  assert.equal(g.features.insurance_text_pl, RCZ_INSURANCE_TEXT.pl);
  assert.equal(g.features.minimum_driver_age, 25);
  assert.equal(g.provider_quote_data.offer_id, 'CfDJ8-fixture-offer-1');
  assert.equal(groups.find(x => x.external_id === 'family-nissan-note-automatic').class_code, 'B');
  assert.ok(rczCatalogue({...OFFERS, offers: OFFERS.offers.map(compliant)}, {environment: 'live'}).every(c => !c.provider_quote_data && c.public_price === 0));
  assert.throws(() => rczSearchQuery({pickup_location_id: 'ECN; DROP', pickup_date: '2027-03-10', return_date: '2027-03-17'}), /RCZ_LOCATION_INVALID/);
});

test('locations: real codes kept (ECN, not ERC), North Cyprus, no invented fees', () => {
  const rows = rczLocations(fixture('locations.json'));
  assert.deepEqual(rows.map(r => r.external_id), ['ALSANCAK', 'ECN', 'KYRENIA', 'NICOSIA', 'FAMAGUSTA']);
  const ecn = rows.find(r => r.external_id === 'ECN');
  assert.equal(ecn.type, 'airport'); assert.equal(ecn.iata_code, 'ECN'); assert.equal(ecn.country, 'North Cyprus');
  assert.ok(rows.every(r => r.extra_fee === false && r.extra_fee_amount === 0 && r.return_fee_amount === 0));
});

test('quote: items must add up to the supplier total; charged seats and unknown charges fail closed', () => {
  const extras = rczStaticExtras();
  const q = {currency: 'EUR', days: 7, rental: 218.19, total: 218.19, locationFees: null, youngDriverSurcharge: null,
    taxesIncluded: true, vat: null, deposit: 0, includedExtras: [],
    extras: [{code: 'BABY_SEAT', quantity: 1, unitPrice: 0, total: 0}, {code: 'CHILD_SEAT', quantity: 2, unitPrice: 0, total: 0}]};
  assert.deepEqual(rczQuoteItems(q, extras).totalCents, 21819);
  assert.throws(() => rczQuoteItems({...q, extras: [{code: 'BABY_SEAT', quantity: 1, total: 5}], total: 223.19}, extras), /RCZ_EXTRA_NOT_FREE/);
  // FULL_INSURANCE (to be withdrawn by the partner) is refused before any pricing, as a forbidden insurance line.
  assert.throws(() => rczQuoteItems({...q, extras: [{code: 'FULL_INSURANCE', quantity: 1, total: 25.2}], total: 243.39}, extras), /RCZ_EXTRA_DOUBLE_CHARGE/);
  assert.throws(() => rczQuoteItems({...q, extras: [{code: 'GPS', quantity: 1, total: 0}]}, extras), /RCZ_QUOTE_EXTRA_INVALID/);
  assert.throws(() => rczQuoteItems({...q, total: 230}, extras), /RCZ_QUOTE_TOTAL_MISMATCH/);
  const withFee = rczQuoteItems({...q, locationFees: 10, total: 228.19}, extras);
  assert.equal(withFee.items.find(i => i.code === 'rcz:location_fees').total_cents, 1000);
});

test('booking request: driver details, minimum age 25, expectedTotal, free extras only', () => {
  const driver = {name: 'Anna Maria Kowalska', email: 'anna@example.invalid', phone: '+48 600 700 800', age: 36};
  const r = rczBookingRequest({offerId: 'o1', partnerReference: 'R24-RCZT-' + BOOKING_ID, expectedTotal: 218.19, driver,
    extras: [{code: 'BABY_SEAT', quantity: 1}], reservationCode: 'R24-ABC123', language: 'pl'});
  // API 1.0 (8.12.2026): the saved age is sent as driverAge; a date of birth is never sent.
  assert.deepEqual(r.driver, {firstName: 'Anna Maria', lastName: 'Kowalska', email: 'anna@example.invalid', phone: '+48600700800', driverAge: 36});
  assert.doesNotMatch(JSON.stringify(r), /dateOfBirth|date_of_birth/);
  assert.equal(r.expectedTotal, 218.19); assert.equal(r.notes, 'Ride24 booking R24-ABC123'); assert.equal(r.lang, 'pl');
  assert.equal(rczBookingRequest({offerId: 'o', partnerReference: 'p', expectedTotal: 1, driver: {...driver, age: 25}}).driver.driverAge, 25, 'boundary 25');
  assert.throws(() => rczBookingRequest({offerId: 'o', partnerReference: 'p', expectedTotal: 1, driver: {...driver, age: 24}}), /RCZ_DRIVER_TOO_YOUNG/);
  for (const bad of [undefined, null, '', 15, 101, 30.5, 'abc', NaN])
    assert.throws(() => rczBookingRequest({offerId: 'o', partnerReference: 'p', expectedTotal: 1, driver: {...driver, age: bad}}), /RCZ_DRIVER_AGE_INVALID/, String(bad));
  assert.throws(() => rczBookingRequest({offerId: 'o', partnerReference: 'p', expectedTotal: 1, driver: {...driver, age: undefined, date_of_birth: '1990-05-14'}}),
    /RCZ_DRIVER_AGE_INVALID/, 'a date of birth is not a substitute for the saved age');
  assert.equal(rczDriverAge(16), 16); assert.equal(rczDriverAge(100), 100); assert.equal(rczDriverAge('40'), 40);
  assert.throws(() => rczBookingRequest({offerId: 'o', partnerReference: 'p', expectedTotal: 1, driver: {...driver, phone: '600700800'}}), /DRIVER_DETAILS/);
  assert.throws(() => rczBookingRequest({offerId: 'o', partnerReference: 'p', expectedTotal: 1, driver: {...driver, name: 'Anna'}}), /DRIVER_DETAILS/);
  assert.throws(() => rczBookingRequest({offerId: 'o', partnerReference: 'p', expectedTotal: 1, driver, extras: [{code: 'FULL_INSURANCE', quantity: 1}]}), /RCZ_EXTRA_INVALID/);
});

const QUERY = {pickupLocation: 'ECN', returnLocation: 'ECN', pickupAt: '2027-03-10T10:00', returnAt: '2027-03-17T10:00', lang: 'en'};
const supplierBooking = (over = {}) => ({bookingNumber: 'T-HXT6K3', partnerReference: 'R24-RCZT-' + BOOKING_ID, status: 'pending', test: true,
  pickupLocation: 'ECN', returnLocation: 'ECN', pickupAt: '2027-03-10T10:00', returnAt: '2027-03-17T10:00', currency: 'EUR', total: 218.19,
  deposit: 0, payAtPickup: true, canCancel: true, cancelUntil: '2027-03-10T10:00', additionalDriverName: null, ...over});

test('statuses: pending/confirmed accepted, cancelled = definitive rejection, others or mismatches => manual review', () => {
  const expected = {partnerReference: 'R24-RCZT-' + BOOKING_ID, expectedTotal: 218.19, environment: 'test', query: QUERY};
  assert.deepEqual(rczReceipt(supplierBooking(), expected), {reference: 'T-HXT6K3', status: 'pending', supplier_status: 'pending', needs_manual_review: false});
  assert.equal(rczReceipt(supplierBooking({status: 'confirmed'}), expected).needs_manual_review, false);
  assert.deepEqual(rczReceipt(supplierBooking({status: 'cancelled'}), expected), {reference: 'T-HXT6K3', status: 'rejected', supplier_status: 'cancelled', definitive_rejection: true});
  for (const s of ['active', 'completed', 'no_show']) assert.equal(rczReceipt(supplierBooking({status: s}), expected).needs_manual_review, true, s);
  assert.equal(rczReceipt(supplierBooking({total: 300}), expected).needs_manual_review, true);
  assert.equal(rczReceipt(supplierBooking({deposit: null}), expected).needs_manual_review, true, 'deposit null is never read as 0');
  assert.equal(rczReceipt(supplierBooking({deposit: 150}), expected).needs_manual_review, true);
  assert.equal(rczReceipt(supplierBooking({additionalDriverName: 'Somebody Else'}), expected).needs_manual_review, true, 'no second driver was sent');
  assert.equal(rczReceipt(supplierBooking({status: 'weird'}), expected).needs_manual_review, true);
  assert.throws(() => rczReceipt(supplierBooking({partnerReference: 'R24-RCZT-other'}), expected), /REFERENCE_MISMATCH/);
  assert.throws(() => rczReceipt(supplierBooking({test: false}), expected), /ENVIRONMENT_MISMATCH/);
  assert.throws(() => rczReceipt(supplierBooking({bookingNumber: 'XSMF5Y'}), expected), /TEST_NUMBER_INVALID/);
});

// ---------- paid fulfilment with a fake supplier ----------
function fakeSupplier({offers = {...OFFERS, offers: OFFERS.offers.map(compliant)}, quoteTotal = 218.19, book} = {}) {
  const calls = [];
  const api = {
    offers: async q => { calls.push(['offers', q]); return {data: offers}; },
    quote: async b => { calls.push(['quote', b]); return {data: {currency: 'EUR', days: 7, rental: quoteTotal, total: quoteTotal, extras: (b.extras ?? []).map(e => ({...e, unitPrice: 0, total: 0})), locationFees: null, youngDriverSurcharge: null, deposit: 0, payAtPickup: true, taxesIncluded: true, vat: null, includedExtras: []}}; },
    createBooking: async b => { calls.push(['book', b]); return {data: await book(b, calls)}; },
    booking: async n => { calls.push(['get', n]); return {data: supplierBooking({bookingNumber: n})}; },
    cancel: async n => { calls.push(['cancel', n]); return {data: supplierBooking({bookingNumber: n, status: 'cancelled'})}; },
  };
  return {api, calls};
}
const TEST_ENV = rczEnvironment(creds('test'), envOf({RENTACARZONE_API_TEST_KEY: TEST_KEY}));
function acceptedFixture(over = {}) {
  const booking = {id: BOOKING_ID, partner_id: RCZ_PARTNER_ID, api_quote_id: 'q2', car_class_id: 'c1', partner_currency: 'EUR',
    partner_terms_snapshot: 't', partner_rules_snapshot: 'r', partners: {rental_terms_url: 't', rental_rules_url: 'r'},
    partner_net_price_snapshot: 218.19, online_payment_pln: 40.5, main_driver_name: 'Test Ride24', client_email: 'driver@example.invalid',
    client_phone: '+48600000000', reservation_code: 'R24-T0001', status: 'pending', client_id: 'u1', main_driver_age: 36, add_driver_name: null,
    add_driver_age: null, ...over.booking};
  const q = {id: 'q2', partner_id: RCZ_PARTNER_ID, booking_id: BOOKING_ID, car_class_id: 'c1', currency: 'EUR', external_group_id: 'economy-nissan-march-automatic',
    raw_response: {ride24_options: {snapshot: {partner_cents: 21819, online_pln_cents: 4050}},
      rentacarzone: {environment: 'test', group: 'economy-nissan-march-automatic', query: QUERY, extras: [{code: 'BABY_SEAT', quantity: 1}], driverAge: 36, lang: 'pl'}}, ...over.q};
  return {booking, q};
}

test('prepare: re-quotes the accepted group; a changed price stops before any booking', async () => {
  const {booking, q} = acceptedFixture();
  const ok = fakeSupplier({book: () => { throw Error('must not book'); }});
  const prepared = await prepareRcz(ok.api, booking, q, TEST_ENV, envOf({}));
  assert.equal(prepared.provider, 'rentacarzone_test');
  assert.equal(prepared.request.partnerReference, 'R24-RCZT-' + BOOKING_ID);
  assert.equal(prepared.request.expectedTotal, 218.19);
  assert.equal(prepared.request.offerId, 'CfDJ8-fixture-offer-1');
  assert.deepEqual(ok.calls.find(c => c[0] === 'quote')[1], {offerId: 'CfDJ8-fixture-offer-1', extras: [{code: 'BABY_SEAT', quantity: 1}], driverAge: 36});
  const moved = fakeSupplier({quoteTotal: 230});
  await assert.rejects(prepareRcz(moved.api, booking, q, TEST_ENV, envOf({})), /RCZ_PRICE_CHANGED/);
  const gone = fakeSupplier({offers: {offers: []}});
  await assert.rejects(prepareRcz(gone.api, booking, q, TEST_ENV, envOf({})), /RCZ_PROVIDER_UNAVAILABLE/);
  const real = acceptedFixture({booking: {client_email: 'customer@example.com'}});
  await assert.rejects(prepareRcz(ok.api, real.booking, real.q, TEST_ENV, envOf({})), /RCZ_TEST_DRIVER_REQUIRED/);
  const live = acceptedFixture({q: {raw_response: {...q.raw_response, rentacarzone: {...q.raw_response.rentacarzone, environment: 'live'}}}});
  await assert.rejects(prepareRcz(ok.api, live.booking, live.q, TEST_ENV, envOf({})), /ACCEPTED_QUOTE_MISMATCH/);
  const cancelled = acceptedFixture({booking: {cancelled_at: '2026-12-07T10:00:00Z'}});
  await assert.rejects(prepareRcz(ok.api, cancelled.booking, cancelled.q, TEST_ENV, envOf({})), /ACCEPTED_QUOTE_MISMATCH/);
});

test('create: booked once; replay returns the same booking; expired offer is re-quoted at the same total only', async () => {
  const {booking, q} = acceptedFixture();
  const s = fakeSupplier({book: () => supplierBooking()});
  const prepared = await prepareRcz(s.api, booking, q, TEST_ENV, envOf({}));
  assert.deepEqual(await createRcz(s.api, prepared, envOf({})), {reference: 'T-HXT6K3', status: 'pending', supplier_status: 'pending', needs_manual_review: false});

  const expired = fakeSupplier({book: (b, calls) => calls.filter(c => c[0] === 'book').length === 1
    ? Promise.reject(new RczError(409, {error: {code: 'offer_expired'}})) : supplierBooking()});
  const r = await createRcz(expired.api, prepared, envOf({}));
  assert.equal(r.reference, 'T-HXT6K3');
  const books = expired.calls.filter(c => c[0] === 'book').map(c => c[1]);
  assert.equal(books.length, 2);
  assert.equal(books[0].partnerReference, books[1].partnerReference, 'same reference on rebook');
  assert.equal(books[1].expectedTotal, 218.19);

  const dearer = fakeSupplier({quoteTotal: 240, book: () => Promise.reject(new RczError(409, {error: {code: 'offer_expired'}}))});
  assert.deepEqual(await createRcz(dearer.api, prepared, envOf({})), {status: 'rejected', definitive_rejection: true, supplier_reason: 'price_changed'});
  const sold = fakeSupplier({book: () => Promise.reject(new RczError(409, {error: {code: 'sold_out'}}))});
  assert.equal((await createRcz(sold.api, prepared, envOf({}))).supplier_reason, 'sold_out');
  const changed = fakeSupplier({book: () => Promise.reject(new RczError(409, {error: {code: 'price_changed'}}))});
  assert.equal((await createRcz(changed.api, prepared, envOf({}))).definitive_rejection, true);
  // An outage is NOT a rejection: the workflow retries later with the same reference.
  const down = fakeSupplier({book: () => Promise.reject(new RczError(503, null))});
  await assert.rejects(createRcz(down.api, prepared, envOf({})), e => e.status === 503);
  assert.equal((await readRcz(s.api, 'T-HXT6K3', prepared)).status, 'pending');
});

test('cancel: only a booking with this environment reference; already cancelled is idempotent', async () => {
  const s = fakeSupplier({});
  assert.deepEqual(await cancelRcz(s.api, TEST_ENV, 'T-HXT6K3'), {reference: 'T-HXT6K3', status: 'cancelled'});
  const live = rczEnvironment(creds('live'), envOf({RENTACARZONE_API_LIVE_KEY: LIVE_KEY}));
  await assert.rejects(cancelRcz(s.api, live, 'T-HXT6K3'), /RCZ_REFERENCE_MISMATCH/);
  const done = {...s.api, booking: async n => ({data: supplierBooking({bookingNumber: n, status: 'cancelled', canCancel: false})})};
  assert.equal((await cancelRcz(done, TEST_ENV, 'T-HXT6K3')).already, true);
  const late = {...s.api, booking: async n => ({data: supplierBooking({bookingNumber: n, status: 'confirmed', canCancel: false})})};
  await assert.rejects(cancelRcz(late, TEST_ENV, 'T-HXT6K3'), /RCZ_CANCELLATION_NOT_ALLOWED/);
});

// ---------- webhook ----------
const SECRET = 'whsec_' + 'k'.repeat(32);
async function signed(body, {ts = Math.floor(Date.now() / 1000), secret = SECRET, event = body.event, delivery = body.id} = {}) {
  const raw = new TextEncoder().encode(JSON.stringify(body));
  const sig = await rczSignature(secret, String(ts), raw);
  const headers = new Headers({'X-Rcz-Timestamp': String(ts), 'X-Rcz-Signature': 'sha256=' + sig, 'X-Rcz-Event': event, 'X-Rcz-Delivery': delivery});
  return {raw, headers};
}
const event = (over = {}) => ({id: '5f0c1d0e8a3b4c7f9d2e6a1b0c4d8e7f', event: 'booking.cancelled', createdAtUtc: '2027-06-20T14:03:11Z', attempt: 1,
  changedBy: 'supplier', booking: {bookingNumber: 'XSMF5Y', partnerReference: 'R24-RCZ-' + BOOKING_ID, status: 'cancelled', test: false}, ...over});

test('webhook: valid signature accepted; wrong secret, tampered body, old timestamp refused', async () => {
  const ok = await signed(event());
  const parsed = await verifyRczWebhook(SECRET, ok.headers, ok.raw);
  assert.equal(parsed.booking.ride24BookingId, BOOKING_ID); assert.equal(parsed.booking.environment, 'live');
  const wrong = await signed(event(), {secret: 'whsec_' + 'x'.repeat(32)});
  await assert.rejects(verifyRczWebhook(SECRET, wrong.headers, wrong.raw), e => e.status === 401);
  const tampered = new Uint8Array(ok.raw); tampered[tampered.length - 3] ^= 1;
  await assert.rejects(verifyRczWebhook(SECRET, ok.headers, tampered), e => e.status === 401);
  const old = await signed(event(), {ts: Math.floor(Date.now() / 1000) - 301});
  await assert.rejects(verifyRczWebhook(SECRET, old.headers, old.raw), e => e.status === 401, 'replay outside 5 minutes');
  const future = await signed(event(), {ts: Math.floor(Date.now() / 1000) + 301});
  await assert.rejects(verifyRczWebhook(SECRET, future.headers, future.raw), e => e.status === 401);
  await assert.rejects(verifyRczWebhook('', ok.headers, ok.raw), e => e.status === 503, 'no secret => fail closed');
  const badHeader = new Headers(ok.headers); badHeader.set('X-Rcz-Signature', 'sha256=zz');
  await assert.rejects(verifyRczWebhook(SECRET, badHeader, ok.raw), e => e.status === 401);
});

test('webhook: delivery id, event header, foreign reference and test/live mismatch are refused', async () => {
  const mismatch = await signed(event(), {delivery: 'another-delivery-id'});
  await assert.rejects(verifyRczWebhook(SECRET, mismatch.headers, mismatch.raw), /INVALID_DELIVERY_ID/);
  const eventHeader = await signed(event(), {event: 'booking.confirmed'});
  await assert.rejects(verifyRczWebhook(SECRET, eventHeader.headers, eventHeader.raw), /UNKNOWN_EVENT/);
  const foreign = await signed(event({booking: {...event().booking, partnerReference: 'R24-PRM-' + BOOKING_ID}}));
  await assert.rejects(verifyRczWebhook(SECRET, foreign.headers, foreign.raw), e => e.status === 422);
  const mode = await signed(event({booking: {...event().booking, test: true}}));
  await assert.rejects(verifyRczWebhook(SECRET, mode.headers, mode.raw), e => e.code === 'ENVIRONMENT_MISMATCH');
  const ping = await signed({id: 'ping-0000000001', event: 'ping', createdAtUtc: '2027-06-20T14:03:11Z', booking: null});
  assert.equal((await verifyRczWebhook(SECRET, ping.headers, ping.raw)).booking, null);
  for (const name of ['booking.created', 'booking.confirmed', 'booking.updated', 'booking.started', 'booking.completed', 'booking.no_show']) {
    const m = await signed(event({event: name}));
    assert.equal((await verifyRczWebhook(SECRET, m.headers, m.raw)).event, name);
  }
});

// ---------- wiring and isolation (source checks) ----------
test('wiring: Rent a Car Zone branches are guarded by its own partner id; other partners untouched', () => {
  const read = p => readFileSync(new URL('../supabase/functions/' + p, import.meta.url), 'utf8');
  const adapters = read('_shared/provider-adapters.ts');
  for (const fn of ['testProviderConnection', 'fetchProviderLocations', 'fetchProviderGroups', 'searchProvider', 'getProviderBookingStatus', 'cancelProviderBooking'])
    assert.match(adapters.slice(adapters.indexOf('export async function ' + fn)), /^[\s\S]{0,700}credentials\.partner_id === RCZ_ID/, fn);
  assert.match(adapters, /if \(!rczEnabled\(env\)\) return \[\];/);
  // TEST offers are hidden on production before any supplier search, and options refuse them.
  const visible = adapters.indexOf('if (!rczOffersVisible(environment, env)) return [];');
  assert.ok(visible > 0 && visible < adapters.indexOf('payload = (await api.offers(query)).data'), 'search visibility gate');
  assert.match(read('booking-options/index.ts'), /if\(!rczOffersVisible\(environment,env\)\) throw/);
  assert.match(read('_shared/partner-api.ts'), /normalizedPartnerId === "7fe075ea-60b1-44af-8f83-a18cd269e445"/);
  const fulfil = read('_shared/api-provider-fulfillment.ts');
  assert.match(fulfil, /if\(partnerId===RCZ_ID\) return rczPaymentPossible\(\);/);
  assert.match(read('create_checkout_session/index.ts'), /q\?\.raw_response\?\.rentacarzone\?\.environment==='live'/);
  // Public sales decision moved into rczEntryAllowed (public sales first, then the controlled owner).
  assert.match(read('booking-options/index.ts'), /rczEntryAllowed\(admin,sales,user\.id,env\)/);
  assert.match(read('_shared/rentacarzone-controlled-access.mjs'), /if \(rczSalesOpen\(partnerRow, env\)\) return true;/);
  assert.match(read('create-booking-request/index.ts'), /rentACarZoneClosed/);
  // Stripe checkout accepts a LIVE Rent a Car Zone quote with a snapshot; a TEST quote
  // only when rczTestCheckout (every TEST gate) is true; never a mixed or foreign quote.
  const checkout = read('create_checkout_session/index.ts');
  const expression = checkout.match(/const acceptedQuote=([\s\S]*?);\s*if\(qe\|\|q\?\.booking_id!==booking\.id\|\|!acceptedQuote\)/)?.[1];
  const accepts = (booking, q, testGate) => new Function('booking', 'q', 'premtimi', 'isCaravelBooking', 'rczTestCheckout',
    'return Boolean(' + expression + ')')(booking, q, false, () => false, testGate);
  const rcz = {partner_id: '7fe075ea-60b1-44af-8f83-a18cd269e445', partners: {api_provider: 'custom'}};
  const live = {rentacarzone: {environment: 'live'}, provider_quote_data: {provider: 'rentacarzone', environment: 'live'}, ride24_options: {snapshot: {partner_cents: 21819}}};
  const testQuote = {rentacarzone: {environment: 'test'}, provider_quote_data: {provider: 'rentacarzone', environment: 'test'}, ride24_options: {snapshot: {partner_cents: 21819}}};
  assert.equal(accepts(rcz, {raw_response: live}, false), true);
  for (const changed of [{rentacarzone: {environment: 'test'}}, {provider_quote_data: {provider: 'rentacarzone', environment: 'test'}},
    {provider_quote_data: {provider: 'premtimi', environment: 'live'}}, {ride24_options: {}}, {rentacarzone: undefined}])
    assert.equal(accepts(rcz, {raw_response: {...live, ...changed}}, false), false);
  assert.equal(accepts(rcz, {raw_response: testQuote}, false), false, 'TEST quote refused while any TEST gate is off');
  assert.equal(accepts(rcz, {raw_response: testQuote}, 'true'), false, 'only the boolean result of the gate counts');
  assert.equal(accepts(rcz, {raw_response: testQuote}, true), true, 'TEST quote with every TEST gate');
  for (const changed of [{rentacarzone: {environment: 'live'}}, {provider_quote_data: {provider: 'rentacarzone', environment: 'live'}},
    {provider_quote_data: {provider: 'premtimi', environment: 'test'}}, {ride24_options: {}}])
    assert.equal(accepts(rcz, {raw_response: {...testQuote, ...changed}}, true), false, JSON.stringify(changed));
  // The gate is computed from this partner's own credentials, before revalidation and the Stripe session.
  const gate = checkout.indexOf('rczTestCheckout=rczTestCheckoutAllowed(rczEnvironment(rczCredentials,');
  assert.ok(checkout.indexOf('let rczTestCheckout=false;') >= 0 && gate > 0 && gate < checkout.indexOf('await revalidatePaidProvider(rczCredentials,cart,quote)'));
  assert.ok(checkout.indexOf('await revalidatePaidProvider(rczCredentials,cart,quote)') < checkout.indexOf('const session = await stripe.checkout.sessions.create('));
  // The key is never part of the repository.
  for (const p of ['_shared/rentacarzone-environment.mjs', '_shared/rentacarzone-client.mjs', 'rentacarzone-webhook/index.ts'])
    assert.doesNotMatch(read(p), /rcz_(test|live)_[A-Za-z0-9]{16,}/);
});

// ---------- pending deadline (Rent a Car Zone only, off unless configured) ----------
const LOCAL = {SUPABASE_URL: 'http://127.0.0.1:54321'};
const PROD = {SUPABASE_URL: 'https://zwyerdeuvyzgkgwglowr.supabase.co'};
test('pending deadline config: off by default; production needs explicit approval; limits enforced', () => {
  assert.equal(rczPendingConfig(envOf({})), null);
  assert.equal(rczPendingConfig(envOf(LOCAL)), null, 'no hours = off');
  for (const bad of ['0', '73', '-1', 'abc', '24h', '1e2', ' '])
    assert.equal(rczPendingConfig(envOf({...LOCAL, RENTACARZONE_PENDING_DEADLINE_HOURS: bad})), null, bad);
  assert.deepEqual(rczPendingConfig(envOf({...LOCAL, RENTACARZONE_PENDING_DEADLINE_HOURS: '24'})), {hours: 24, marginHours: 2});
  assert.deepEqual(rczPendingConfig(envOf({...LOCAL, RENTACARZONE_PENDING_DEADLINE_HOURS: '12', RENTACARZONE_PENDING_PICKUP_MARGIN_HOURS: '6'})), {hours: 12, marginHours: 6});
  assert.equal(rczPendingConfig(envOf({...LOCAL, RENTACARZONE_PENDING_DEADLINE_HOURS: '24', RENTACARZONE_PENDING_PICKUP_MARGIN_HOURS: '99'})), null);
  assert.equal(rczPendingConfig(envOf({...PROD, RENTACARZONE_PENDING_DEADLINE_HOURS: '24'})), null, 'production without approval');
  assert.equal(rczPendingConfig(envOf({...PROD, RENTACARZONE_PENDING_DEADLINE_HOURS: '24', RENTACARZONE_PENDING_DEADLINE_APPROVED: 'yes'})), null);
  assert.deepEqual(rczPendingConfig(envOf({...PROD, RENTACARZONE_PENDING_DEADLINE_HOURS: '24', RENTACARZONE_PENDING_DEADLINE_APPROVED: 'true'})), {hours: 24, marginHours: 2});
});

test('pending deadline: 24h after payment, never later than the margin before pick-up (read as UTC+3)', () => {
  const cfg = {hours: 24, marginHours: 2};
  const paid = Date.parse('2027-03-01T10:00:00Z');
  const wf = pickupAt => ({paid_at: new Date(paid).toISOString(), prepared_quote: {provider: 'rentacarzone_test', query: {pickupAt}}});
  assert.equal(rczPickupMs({query: {pickupAt: '2027-03-10T10:00'}}), Date.parse('2027-03-10T07:00:00Z'));
  assert.equal(rczPendingDeadline(wf('2027-03-10T10:00'), cfg), paid + 24 * 3600000);
  assert.equal(rczPendingDeadline(wf('2027-03-01T20:00'), cfg), Date.parse('2027-03-01T15:00:00Z'), 'pick-up 17:00Z minus 2h');
  assert.equal(rczPendingDeadline(wf('2027-03-10T10:00'), null), null, 'off');
  assert.equal(rczPendingDeadline({...wf('2027-03-10T10:00'), prepared_quote: {provider: 'kayfleet'}}, cfg), null, 'other providers');
});

// In-memory workflow with compare-and-set moves, driven by the REAL advanceApiPayment.
function rczWorkflow({paidHoursAgo = 30, pickupInHours = 72, config = {hours: 24, marginHours: 2}, supplier = ['pending'], cancelResult = 'ok', provider = 'rentacarzone_test'} = {}) {
  const pickup = new Date(Date.now() + pickupInHours * 3600000 + 3 * 3600000).toISOString().slice(0, 16);
  const row = {booking_id: BOOKING_ID, state: 'provider_pending', paid_at: new Date(Date.now() - paidHoursAgo * 3600000).toISOString(),
    payment_intent: 'pi_test', provider_reference: 'T-DEAD01', amount_cents: 1936, last_error: null, updated_at: new Date().toISOString(),
    prepared_quote: {provider, query: {pickupAt: pickup}, request: {partnerReference: 'R24-RCZT-' + BOOKING_ID}}};
  const log = {status: 0, cancel: 0, refund: 0, finalize: 0, moves: []};
  let reads = [...supplier];
  const read = () => {
    log.status++;
    const s = reads.length > 1 ? reads.shift() : reads[0];
    if (s === 'fail') throw Error('network');
    if (s === 'cancelled') return {reference: row.provider_reference, status: 'rejected', definitive_rejection: true};
    if (s === 'other') return {reference: 'T-OTHER', status: 'pending'};
    return {reference: row.provider_reference, status: s, needs_manual_review: false};
  };
  const deps = {
    get: async () => ({...row}),
    move: async (_id, from, patch) => { if (row.state !== from) return null; Object.assign(row, patch); log.moves.push(from + '>' + patch.state + (patch.last_error ? ':' + patch.last_error : '')); return {...row}; },
    status: async () => read(),
    cancel: async () => { log.cancel++; if (cancelResult === 'fail') throw Error('network'); if (cancelResult === 'not_allowed') throw Error('RCZ_CANCELLATION_NOT_ALLOWED');
      reads = cancelResult === 'confirmed-meanwhile' ? ['confirmed'] : ['cancelled']; return {status: 'cancelled'}; },
    recover: async () => read(),
    finalize: async () => { log.finalize++; },
    refund: async () => { log.refund++; return {id: 're_1', status: 'succeeded'}; },
    refundNotice: async () => {},
    rczPendingTimeout: (w, helpers) => advanceRczPendingTimeout({w, config, ops: {status: x => deps.status(BOOKING_ID, x), cancel: x => deps.cancel(BOOKING_ID, x)}, helpers}),
  };
  return {row, log, deps, run: () => advanceApiPayment(deps, BOOKING_ID), setReads: r => { reads = r; }};
}

test('pending deadline: before the deadline nothing is cancelled; the normal status read continues', async () => {
  const t = rczWorkflow({paidHoursAgo: 1});
  assert.deepEqual(await t.run(), {state: 'provider_pending'});
  assert.equal(t.log.cancel, 0); assert.equal(t.row.state, 'provider_pending');
});

test('pending deadline: still pending after 24h -> one claim, one cancellation, refund only after the supplier shows cancelled', async () => {
  const t = rczWorkflow();
  assert.deepEqual(await t.run(), {state: 'refund_pending'});
  assert.equal(t.log.cancel, 1);
  assert.deepEqual(t.log.moves, ['provider_pending>unknown:RCZ_TIMEOUT_CANCELLING', 'unknown>refund_pending:RCZ_CONFIRMATION_TIMEOUT']);
  assert.deepEqual(await t.run(), {state: 'refunded'});
  for (let i = 0; i < 3; i++) await t.run();
  assert.equal(t.log.refund, 1, 'refund never repeated'); assert.equal(t.log.cancel, 1, 'cancellation never repeated');
});

test('pending deadline: confirmation at the deadline wins (no cancellation, no refund)', async () => {
  const t = rczWorkflow({supplier: ['confirmed']});
  assert.deepEqual(await t.run(), {state: 'confirmed'});
  assert.equal(t.log.cancel, 0); assert.equal(t.log.refund, 0); assert.equal(t.log.finalize, 1);
});

test('pending deadline: partner confirms while the cancellation is in progress -> confirmed, never cancelled or refunded', async () => {
  // First read (deadline check) pending, read after the claim confirmed.
  const t = rczWorkflow({supplier: ['pending', 'confirmed']});
  assert.deepEqual(await t.run(), {state: 'confirmed'});
  assert.equal(t.log.cancel, 0); assert.equal(t.log.refund, 0);
  // Confirmed between our read and our cancel request: the read-back decides.
  const u = rczWorkflow({cancelResult: 'confirmed-meanwhile'});
  assert.deepEqual(await u.run(), {state: 'confirmed'});
  assert.equal(u.log.refund, 0);
});

test('pending deadline: a failed status read never cancels', async () => {
  const t = rczWorkflow({supplier: ['fail']});
  assert.deepEqual(await t.run(), {state: 'provider_pending', retry: true});
  assert.equal(t.log.cancel, 0); assert.equal(t.row.state, 'provider_pending');
});

test('pending deadline: lost cancel answer -> no refund yet; next run reads cancelled and refunds once without a second cancel', async () => {
  const t = rczWorkflow({cancelResult: 'fail'});
  assert.deepEqual(await t.run(), {state: 'unknown'});
  assert.equal(t.row.last_error, 'RCZ_TIMEOUT_CANCEL_UNCONFIRMED'); assert.equal(t.log.refund, 0);
  t.setReads(['cancelled']);           // the cancellation had reached the supplier
  assert.deepEqual(await t.run(), {state: 'refund_pending'});
  assert.equal(t.log.cancel, 1, 'not sent again once the supplier shows cancelled');
  await t.run(); await t.run();
  assert.equal(t.log.refund, 1);
});

test('pending deadline: supplier refuses the cancellation or answers another booking -> manual review, no refund', async () => {
  const t = rczWorkflow({cancelResult: 'not_allowed'});
  assert.deepEqual(await t.run(), {state: 'unknown'});
  assert.equal(t.row.last_error, 'RCZ_RECONCILIATION_REQUIRED'); assert.equal(t.log.refund, 0);
  await t.run(); await t.run();
  assert.equal(t.log.cancel, 1, 'reconciliation state is never cancelled again automatically'); assert.equal(t.log.refund, 0);
  const u = rczWorkflow({supplier: ['other']});
  assert.deepEqual(await u.run(), {state: 'unknown'});
  assert.equal(u.row.last_error, 'RCZ_RECONCILIATION_REQUIRED'); assert.equal(u.log.cancel, 0);
});

test('pending deadline: parallel runs claim once (compare-and-set), one cancellation', async () => {
  const t = rczWorkflow();
  await Promise.all([t.run(), t.run(), t.run()]);
  assert.equal(t.log.cancel, 1);
  assert.equal(t.log.moves.filter(m => m.endsWith('RCZ_TIMEOUT_CANCELLING')).length, 1);
});

test('pending deadline: off when not configured; other providers never reach it', async () => {
  const t = rczWorkflow({config: null, paidHoursAgo: 500});
  assert.deepEqual(await t.run(), {state: 'provider_pending'});
  assert.equal(t.log.cancel, 0);
  let called = 0;
  const k = rczWorkflow({provider: 'premtimi_live'});
  k.deps.rczPendingTimeout = async () => { called++; return null; };
  await k.run();
  assert.equal(called, 0, 'hook is Rent a Car Zone only');
});

test('pending deadline wiring: runtime supplies the hook, cancellation only through this environment', () => {
  const read = p => readFileSync(new URL('../supabase/functions/' + p, import.meta.url), 'utf8');
  assert.match(read('_shared/api-payment-runtime.ts'), /rczPendingTimeout:async\(w:any,helpers:any\)=>\{\s*const m=await import\('\.\/rentacarzone-deadline\.mjs'\);/);
  const fulfil = read('_shared/api-provider-fulfillment.ts');
  const cancel = fulfil.slice(fulfil.indexOf('export async function cancelPaidProviderAfterTimeout'), fulfil.indexOf('export async function readPaidProviderStatus'));
  assert.match(cancel, /if\(RCZ_PROVIDERS\.includes\(prepared\?\.provider\)\) \{[\s\S]*?ops\.cancelRcz\(api,environment,reference\)/);
});

// ---------- v1.117.0 (partner release of 2026-12-07): real responses and new rules ----------
test('v1.117.0 real TEST offers: deposit 0 and taxesIncluded confirmed, vat null accepted; CDW/excess still not stated => withheld', () => {
  for (const offer of OFFERS_V1117.offers) {
    assert.equal(offer.deposit, 0); assert.equal(offer.price.taxesIncluded, true); assert.equal(offer.price.vat, null);
    assert.deepEqual(rczComplianceIssues(offer), ['CDW_NOT_CONFIRMED']);
  }
  const report = [];
  assert.deepEqual(rczGroups(OFFERS_V1117, {environment: 'live', env: envOf({}), report}), []);
  assert.ok(report.every(r => r.issues.join() === 'CDW_NOT_CONFIRMED'));
});

test('CDW + max excess EUR 200: stated in insurance or includedExtras; never assumed, never zero-excess', () => {
  const base = {...OFFERS_V1117.offers[0]};
  assert.deepEqual(rczComplianceIssues({...base, insurance: 'CDW included, maximum excess EUR 200'}), []);
  assert.deepEqual(rczComplianceIssues({...base, includedExtras: [{code: 'CDW', name: 'Collision Damage Waiver – maximum excess EUR 200'}]}), []);
  assert.deepEqual(rczComplianceIssues({...base, includedExtras: [{code: 'CDW', name: 'Collision Damage Waiver'}]}), ['EXCESS_NOT_CONFIRMED']);
  assert.deepEqual(rczComplianceIssues({...base, insurance: 'CDW included'}), ['EXCESS_NOT_CONFIRMED']);
  assert.ok(rczComplianceIssues({...base, insurance: 'CDW included, maximum excess EUR 350'}).includes('EXCESS_ABOVE_AGREED'));
  assert.ok(rczComplianceIssues({...base, insurance: 'CDW, zero excess'}).includes('INSURANCE_CLAIMS_ZERO_EXCESS'));
  assert.ok(rczComplianceIssues({...base, includedExtras: [{code: 'FULL_INSURANCE', name: 'Full insurance'}]}).includes('INSURANCE_CLAIMS_ZERO_EXCESS'));
  assert.ok(rczComplianceIssues({...base, insurance: 'CDW, excess EUR 200', includedExtras: [{code: 'GPS', name: 'GPS'}]}).includes('INCLUDED_EXTRA_UNKNOWN'));
  assert.ok(rczComplianceIssues({...base, insurance: 'CDW, excess EUR 200', price: {...base.price, taxesIncluded: false}}).includes('TAXES_NOT_INCLUDED'));
  assert.ok(rczComplianceIssues({...base, insurance: 'CDW, excess EUR 200', deposit: null}).includes('DEPOSIT_NOT_CONFIRMED'), 'deposit null is not 0');
  // Customer wording: exactly the approved sentences.
  assert.equal(RCZ_INSURANCE_TEXT.pl, 'CDW w cenie – udział własny maks. 200 EUR dla szkód objętych ochroną.');
  assert.equal(RCZ_INSURANCE_TEXT.en, 'CDW included – maximum excess EUR 200 for covered damage.');
  const g = rczGroups({...OFFERS_V1117, offers: [{...base, insurance: 'CDW included, maximum excess EUR 200'}]}, {environment: 'live', env: envOf({})})[0];
  assert.equal(g.features.cdw_included, true); assert.equal(g.features.insurance_excess_max_eur, 200);
  assert.equal(g.public_price_total, base.price.total, 'CDW already inside the total: nothing added');
  assert.equal(g.provider_quote_data.taxes_included, true); assert.equal(g.provider_quote_data.vat, null);
});

test('quote: CDW/taxes/location fees never added again; included or forbidden extras never charged; deposit must be 0', () => {
  const extras = rczStaticExtras();
  const q = {currency: 'EUR', days: 7, rental: 243.39, total: 253.39, locationFees: 10, youngDriverSurcharge: null, taxesIncluded: true, vat: null,
    deposit: 0, includedExtras: [{code: 'CDW', name: 'CDW, maximum excess EUR 200'}], extras: [{code: 'CHILD_SEAT', quantity: 1, total: 0}]};
  const priced = rczQuoteItems(q, extras);
  assert.equal(priced.totalCents, 25339, 'total = rental + location fees reported by the partner, nothing else');
  assert.deepEqual(priced.items.map(i => i.code), ['CHILD_SEAT', 'rcz:location_fees']);
  assert.throws(() => rczQuoteItems({...q, total: 253.39 + 25.2, extras: [{code: 'CDW', quantity: 1, total: 25.2}]}, extras), /RCZ_EXTRA_DOUBLE_CHARGE/);
  assert.throws(() => rczQuoteItems({...q, taxesIncluded: false}, extras), /RCZ_QUOTE_TAXES_NOT_INCLUDED/);
  assert.throws(() => rczQuoteItems({...q, deposit: null}, extras), /RCZ_QUOTE_DEPOSIT_NOT_ZERO/);
  assert.throws(() => rczQuoteItems({...q, deposit: 100}, extras), /RCZ_QUOTE_DEPOSIT_NOT_ZERO/);
  assert.throws(() => rczQuoteItems({...q, total: 263.39}, extras), /RCZ_QUOTE_TOTAL_MISMATCH/);
  assert.deepEqual(RCZ_NEVER_SOLD.includes('FULL_INSURANCE'), true);
});

test('locations v1.117.0: details mapped as reported (null stays null), fees inside the total, gaps reported', () => {
  const real = fixture('locations-v1117.json');
  // 7.12 capture: no address and no hours anywhere -> every place reported.
  assert.deepEqual(rczLocationGaps(real).map(g => g.code), ['ALSANCAK', 'ECN', 'KYRENIA', 'NICOSIA', 'FAMAGUSTA'], 'partner still sends no address/hours');
  const filled = {locations: [
    {code: 'ALSANCAK', name: 'MAIN OFFICE', address: 'Office street 1', city: 'Kyrenia', latitude: 35.35, longitude: 33.2,
      phone: '+905330000000', open24Hours: false, opens: '08:00', closes: '22:00', currency: 'EUR'},
    {code: 'ECN', kind: 'airport', name: 'Ercan Airport', address: 'Ercan Airport Arrivals', city: 'Nicosia', latitude: 35.15, longitude: 33.5,
      phone: null, open24Hours: false, opens: '08:00', closes: '22:00', pickupFee: 15, returnFee: 15, currency: 'EUR'}]};
  const details = rczLocationDetails(filled);
  assert.equal(details.ALSANCAK.address, 'Office street 1', 'the one physical office keeps its address');
  assert.equal(details.ALSANCAK.latitude, 35.35);
  assert.equal(details.ECN.address, null, 'delivery point: no physical address');
  assert.equal(details.ECN.meeting_point, 'Ercan Airport Arrivals', 'airport meeting point as reported');
  assert.equal(details.ECN.latitude, null, 'no coordinates for a delivery point');
  assert.equal(details.ECN.pickup_fee_included, 15, 'real API fee kept (informational, inside the total)');
  assert.deepEqual(rczLocationGaps(filled), []);
  const row = rczLocations(filled)[0];
  assert.equal(row.extra_fee, false); assert.equal(row.extra_fee_amount, 0); assert.equal(row.return_fee_amount, 0, 'never a second Ride24 location fee');
  assert.equal(rczLocationDetails({locations: [{code: 'ECN', opens: '25:99', latitude: 400}]}).ECN.opens, null);
});

test('bags: car.bags, else the class value from GET terms, else null (never invented)', () => {
  const offer = compliant(OFFERS_V1117.offers[0]);
  const terms = {classes: [{classCode: 'economy', bags: 2}]};
  assert.equal(rczGroups({offers: [offer]}, {environment: 'live', env: envOf({})})[0].bags, null);
  assert.equal(rczGroups({offers: [offer]}, {environment: 'live', env: envOf({}), terms})[0].bags, 2);
  assert.equal(rczGroups({offers: [{...offer, car: {...offer.car, bags: 3}}]}, {environment: 'live', env: envOf({}), terms})[0].bags, 3);
});

test('free additional driver: saved age (min. 25), sent as additionalDriver.driverAge, name checked in the answer', () => {
  const driver = {name: 'Anna Maria Kowalska', email: 'anna@example.invalid', phone: '+48 600 700 800', age: 36};
  assert.equal(rczAdditionalDriver(null), null);
  assert.equal(rczAdditionalDriver({first_name: ' ', last_name: '', age: ''}), null);
  assert.deepEqual(rczAdditionalDriver({first_name: 'Jan', last_name: 'Nowak-Wiśniewski', age: 38}),
    {firstName: 'Jan', lastName: 'Nowak-Wiśniewski', driverAge: 38});
  assert.equal(rczAdditionalDriver({first_name: 'Jan', last_name: 'Nowak', age: 38, licence_number: 'AB 12345'}).licenceNumber, 'AB12345');
  assert.throws(() => rczAdditionalDriver({first_name: 'Jan', last_name: 'Nowak', age: 24}), /RCZ_ADDITIONAL_DRIVER_TOO_YOUNG/);
  assert.equal(rczAdditionalDriver({first_name: 'Jan', last_name: 'Nowak', age: 25}).driverAge, 25, 'boundary 25');
  for (const bad of [{first_name: 'Jan', age: 38}, {first_name: 'Jan', last_name: 'N0wak', age: 38},
    {first_name: 'Jan', last_name: 'Nowak', age: 101}, {first_name: 'Jan', last_name: 'Nowak'},
    {first_name: 'Jan', last_name: 'Nowak', date_of_birth: '1988-02-02'}, {first_name: 'Jan', last_name: 'Nowak', age: 38, licence_number: '<x>'}, 'Jan Nowak'])
    assert.throws(() => rczAdditionalDriver(bad), /RCZ_ADDITIONAL_DRIVER_INVALID/, JSON.stringify(bad));
  const second = {first_name: 'Jan', last_name: 'Testowy', age: 38};
  const r = rczBookingRequest({offerId: 'o1', partnerReference: 'R24-RCZT-' + BOOKING_ID, expectedTotal: 218.19, driver, additionalDriver: second});
  assert.deepEqual(r.additionalDriver, {firstName: 'Jan', lastName: 'Testowy', driverAge: 38});
  assert.equal(r.expectedTotal, 218.19, 'free: the price does not change');
  assert.equal('additionalDriver' in rczBookingRequest({offerId: 'o1', partnerReference: 'p', expectedTotal: 218.19, driver}), false);
  const expected = {partnerReference: 'R24-RCZT-' + BOOKING_ID, expectedTotal: 218.19, environment: 'test', query: QUERY, additionalDriver: r.additionalDriver};
  assert.equal(rczReceipt(supplierBooking({additionalDriverName: 'Jan Testowy'}), expected).needs_manual_review, false);
  assert.equal(rczReceipt(supplierBooking({additionalDriverName: null}), expected).needs_manual_review, true, 'partner dropped the second driver');
  assert.equal(rczReceipt(supplierBooking({additionalDriverName: 'Jan Inny'}), expected).needs_manual_review, true);
  assert.equal(rczAdditionalDriverOffered(fixture('terms-v1117.json')), true, 'real GET terms: allowed, price 0');
  assert.equal(rczAdditionalDriverOffered({driver: {additionalDriver: {allowed: true, price: 5}}}), false);
});

test('free additional driver: prepare sends saved ages from the booking; booking path stores no date of birth, RCZ only, no personal data in logs', async () => {
  const {booking, q} = acceptedFixture({booking: {add_driver_name: 'Jan Testowy', add_driver_age: 38}});
  q.raw_response.rentacarzone.additionalDriver = {firstName: 'Jan', lastName: 'Testowy', driverAge: 38};
  const supplier = fakeSupplier({book: () => { throw Error('no'); }});
  const prepared = await prepareRcz(supplier.api, booking, q, TEST_ENV, envOf({}));
  assert.deepEqual(prepared.request.additionalDriver, {firstName: 'Jan', lastName: 'Testowy', driverAge: 38});
  assert.equal(prepared.request.driver.driverAge, 36);
  assert.equal(prepared.driver_age, 36);
  assert.doesNotMatch(JSON.stringify(prepared), /dateOfBirth|date_of_birth|birth/);
  // The ages are the ones bound into the Ride24 booking; any mismatch stops before the partner is called.
  for (const over of [{booking: {main_driver_age: 37, add_driver_name: 'Jan Testowy', add_driver_age: 38}},
    {booking: {add_driver_name: 'Jan Testowy', add_driver_age: 39}}, {booking: {add_driver_name: 'Ktoś Inny', add_driver_age: 38}}]) {
    const f = acceptedFixture(over); f.q.raw_response.rentacarzone.additionalDriver = {firstName: 'Jan', lastName: 'Testowy', driverAge: 38};
    await assert.rejects(prepareRcz(fakeSupplier({}).api, f.booking, f.q, TEST_ENV, envOf({})), /ACCEPTED_QUOTE_MISMATCH/, JSON.stringify(over));
  }
  const noSecond = acceptedFixture({booking: {add_driver_name: 'Jan Testowy', add_driver_age: 38}});
  await assert.rejects(prepareRcz(fakeSupplier({}).api, noSecond.booking, noSecond.q, TEST_ENV, envOf({})), /ACCEPTED_QUOTE_MISMATCH/);
  const young = acceptedFixture({booking: {main_driver_age: 24}, q: undefined}); young.q.raw_response.rentacarzone.driverAge = 24;
  await assert.rejects(prepareRcz(fakeSupplier({}).api, young.booking, young.q, TEST_ENV, envOf({})), /RCZ_DRIVER_TOO_YOUNG/);
  const read = p => readFileSync(new URL('../supabase/functions/' + p, import.meta.url), 'utf8');
  const cbr = read('create-booking-request/index.ts');
  const block = cbr.slice(cbr.indexOf("// The partner receives the drivers' saved ages"), cbr.indexOf('if(isArventBooking && pricingItemsSnapshot)'));
  assert.ok(block.length > 200, 'RCZ block found');
  assert.match(block, /rczAdditionalDriver\(\{first_name:parts\[0\],last_name:parts\.slice\(1\)\.join\(" "\),age:additionalDriverAge\}\)/);
  assert.match(block, /driver:\{name:mainDriverName,email:user\.email,phone:profilePhone,age:mainDriverAge\}/);
  assert.match(block, /rentacarzone:\{\.\.\.accepted,additionalDriver:second\}/);
  assert.doesNotMatch(block, /date_of_birth|dateOfBirth|birth_date|rczBirth|BirthDate/);
  assert.doesNotMatch(block, /console\./, 'no logging of driver data');
  // Typed second drivers (which carried a date of birth) are refused, never stored or sent.
  assert.match(cbr, /isRentACarZoneBooking && rczTypedAdditional\)[\s\S]{0,80}RCZ_ADDITIONAL_DRIVER_SAVED_REQUIRED/);
  assert.doesNotMatch(cbr, /rentacarzone_birth_date|RCZ_BIRTH_DATE_REQUIRED|RCZ_ADDITIONAL_DRIVER_BIRTH_DATE_REQUIRED|ageOnPickupDay/);
  assert.doesNotMatch(cbr, /\bbirth_date\b/, 'profiles/drivers.birth_date is not read (premtimi_birth_date is Premtimi only)');
  assert.match(cbr, /\.select\("name, phone, age, license_since"\)/);
  assert.match(cbr, /\.select\("id, user_id, name, age, license_since"\)/);
  // Saved drivers must belong to the signed-in customer.
  assert.match(cbr, /drivers\.some\(\(driver\) => driver\.user_id !== user\.id\)/);
  for (const f of ['_shared/rentacarzone-catalog.mjs', '_shared/rentacarzone-fulfillment.mjs', '_shared/rentacarzone-options.mjs']) {
    assert.doesNotMatch(read(f), /console\./, f);
    assert.doesNotMatch(read(f), /dateOfBirth|date_of_birth|rczAgeAt/, f);
  }
  assert.match(read('_shared/rentacarzone-options.mjs'), /birth_date_required: false/);
  // Chosen free seats and the free second driver are shown on the breakdown at 0.00 (priced before the fingerprint).
  const opts = read('_shared/rentacarzone-options.mjs');
  assert.match(opts, /if \(body\.additional_driver_id\) snapshot\.items\.push\(\{kind: 'additional_driver'[\s\S]*?partner_cents: 0, customer_cents: 0\}\)/);
  assert.match(opts, /for \(const x of extras\) if \(!snapshot\.items\.some/);
  assert.ok(opts.indexOf('snapshot.items.push') < opts.indexOf('priceFingerprint(snapshot'), 'zero lines added before the fingerprint');
  const ui = readFileSync(new URL('../assets/helper/bookingExtras.js', import.meta.url), 'utf8');
  // The extras window holds real extras only: no date of birth, no typed second driver.
  assert.doesNotMatch(ui, /rczSecond|rentacarzone_birth_date|rentacarzone_additional_driver|rcz-additional-driver/);
  assert.match(ui, /if \(quote\?\.premtimi && !birthDate\) throw/);
  assert.match(ui, /if\(quote\?\.rentacarzone&&typeof window!=='undefined'\)\s+window\.ride24RczDriverCheck\?\.\(\);/);
  // Booking window: the free second driver is a saved driver under the main driver; missing data -> Profile, payment blocked.
  const client = readFileSync(new URL('../klient.html', import.meta.url), 'utf8');
  const notice = client.indexOf('id="rczProfileDriverNotice"');
  assert.ok(client.indexOf('id="driverSelect"') < client.indexOf('id="additionalDriverSelect"') && client.indexOf('id="additionalDriverSelect"') < notice);
  assert.match(client, /id="rczAdditionalDriverInfo"[^>]*\n?[^>]*data-pl="Bezpłatnie\.[^"]*"\s+data-en="Free of charge\./);
  assert.match(client, /onclick="window\.ride24RczGoToProfile\(\)"\s+data-pl="Przejdź do profilu" data-en="Open profile"/);
  assert.match(client, /if \(window\.r24IsRczBooking\) \{\s+const rczProblem = window\.ride24RczDriverCheck\?\.\(\);\s+if \(rczProblem\) throw/);
  assert.match(client, /if\(confirm\) confirm\.disabled=!!problem\|\|!bookingExtras\.canSubmit\(\);/);
  assert.match(client, /window\.r24IsRczBooking = car\.partner_id === "7fe075ea-60b1-44af-8f83-a18cd269e445";/);
  // No date of birth anywhere in the client panel: the standard saved age is used.
  assert.doesNotMatch(client, /profile-birth-date|driver-birth-date|Ride24BirthDate|birth_date/);
  assert.match(client, /const ageMain=savedAge\(main\?\.age\);/);
  assert.match(client, /const ageExtra=savedAge\(extra\.age\);/);
  assert.ok(!existsSync(new URL('../assets/js/driver-birth-date.js', import.meta.url)), 'helper removed');
  assert.doesNotMatch(client, /localStorage[^\n]*birth_date|birth_date[^\n]*localStorage/, 'never stored in the browser');
});

test('webhook: HMAC on the raw body is verified before any JSON parsing and before any database work', async () => {
  const ts = String(Math.floor(Date.now() / 1000));
  const garbage = new TextEncoder().encode('{not json');
  const goodSig = 'sha256=' + await rczSignature(SECRET, ts, garbage);
  const headers = sig => new Headers({'X-Rcz-Timestamp': ts, 'X-Rcz-Signature': sig, 'X-Rcz-Event': 'ping', 'X-Rcz-Delivery': 'abcdefgh12'});
  const ok = await signed(event());
  const tampered = new Uint8Array([...ok.raw.slice(0, -1), 32]);
  const parse = JSON.parse; const seen = [];
  JSON.parse = (text, ...rest) => { seen.push(String(text).slice(0, 20)); return parse(text, ...rest); };
  let afterRefusals;
  try {
    await assert.rejects(verifyRczWebhook(SECRET, headers('sha256=' + '0'.repeat(64)), garbage), e => e.code === 'INVALID_SIGNATURE' && e.status === 401);
    await assert.rejects(verifyRczWebhook(SECRET, ok.headers, tampered), e => e.code === 'INVALID_SIGNATURE');
    afterRefusals = seen.filter(t => t.startsWith('{not json') || t.startsWith('{"id"')).length;
    await assert.rejects(verifyRczWebhook(SECRET, headers(goodSig), garbage), e => e.code === 'INVALID_JSON', 'parsed only after a valid signature');
  } finally { JSON.parse = parse; }
  assert.equal(afterRefusals, 0, 'an unsigned or tampered body is never parsed');
  assert.equal(seen.filter(t => t.startsWith('{not json')).length, 1, 'the signed body is parsed once');
  // The function: raw bytes read, verified, and only then the database client and RPC.
  const src = readFileSync(new URL('../supabase/functions/rentacarzone-webhook/index.ts', import.meta.url), 'utf8');
  const verifyAt = src.indexOf('await verifyRczWebhook(');
  assert.ok(verifyAt > 0 && verifyAt < src.indexOf('createClient(') && verifyAt < src.indexOf('.rpc('));
  assert.doesNotMatch(src, /req\.json\(|req\.text\(|JSON\.parse/, 'body read only as raw bytes');
  const handler = src.slice(src.indexOf('Deno.serve('), verifyAt);
  assert.ok(handler.length > 0);
  assert.doesNotMatch(handler, /createClient\(|\.rpc\(|wake\(|fetch\(/, 'no database or network call before the signature check');
});

test('admin activation: Rent a Car Zone cannot be published without LIVE, certification and every approval', () => {
  const src = readFileSync(new URL('../supabase/functions/api-partner-admin/index.ts', import.meta.url), 'utf8');
  const start = src.indexOf('async function activatePartner(');
  const gate = src.slice(start, src.indexOf('if (partner.api_provider === "kayfleet")', start));
  assert.match(gate, /partner\.id === "7fe075ea-60b1-44af-8f83-a18cd269e445"/);
  for (const rule of [/environmentName !== "live"/, /rentacarzone_certified === true/, /!rczEnabled\(\)/,
    /RENTACARZONE_LIVE_FULFILLMENT_APPROVED"\) !== "true"/, /RENTACARZONE_LIVE_PUBLIC_SALES"\) !== "true"/, /sk_live_/, /throw new Error\("Rent a Car Zone: aktywacja/])
    assert.match(gate, rule);
  assert.ok(src.indexOf('await activatePartner(admin, partner)') > 0);
});

test('admin: owner publication consent is an explicit alternative to certification, never a certification', () => {
  const src = readFileSync(new URL('../supabase/functions/api-partner-admin/index.ts', import.meta.url), 'utf8');
  const start = src.indexOf('async function activatePartner(');
  const gate = src.slice(start, src.indexOf('if (partner.api_provider === "kayfleet")', start));
  assert.match(gate, /scope === "publish_before_controlled_booking"/);
  assert.match(gate, /decided_by === "owner"/);
  assert.match(gate, /!\(certified \|\| ownerConsent\)/);
  // The consent never writes the certification marker.
  assert.doesNotMatch(src, /rentacarzone_certified\s*:\s*true/);
});

test('admin: test, sync, failure, activation and deactivation keep Rent a Car Zone api_settings (LIVE environment)', () => {
  const src = readFileSync(new URL('../supabase/functions/api-partner-admin/index.ts', import.meta.url), 'utf8');
  assert.match(src, /keepsApiSettings = \(partnerId: string\) =>\s*partnerId === PREMTIMI_PARTNER_ID \|\| partnerId === RENTACARZONE_PARTNER_ID/);
  assert.doesNotMatch(src, /partner\.id === PREMTIMI_PARTNER_ID && isRecord\(partner\.api_settings\)/);
  assert.doesNotMatch(src, /partnerId !== PREMTIMI_PARTNER_ID \? \{ api_settings/);
  assert.equal(src.split('keepsApiSettings(').length - 1, 5);
});

test('locations 8.12.2026 (real): one office, four delivery points; office address never shown for delivery; PL/EN labels', () => {
  const real = fixture('locations-20261208.json');
  const details = rczLocationDetails(real);
  const office = 'Karaoğlanoğlu Cad. 173/C';
  assert.equal(details.ALSANCAK.service, 'office');
  assert.equal(details.ALSANCAK.address, office);
  for (const code of ['ECN', 'KYRENIA', 'NICOSIA', 'FAMAGUSTA']) {
    assert.match(details[code].service, /_delivery$/, code);
    assert.equal(details[code].address, null, code + ': no physical address');
    assert.notEqual(details[code].meeting_point, office, code + ': office address never reused');
    assert.equal(details[code].latitude, null); assert.equal(details[code].longitude, null);
    assert.equal(details[code].postal_code, null, code + ': office postal code not reused');
  }
  assert.equal(details.NICOSIA.city, 'Nicosia', 'API city "Kyrenia" (office) not shown for Nicosia');
  assert.equal(details.FAMAGUSTA.city, 'Famagusta');
  assert.equal(details.ECN.city, 'Nicosia');
  assert.equal(details.ECN.meeting_point, 'Ercan Airport, arrivals hall');
  assert.equal(details.ECN.service, 'airport_delivery');
  assert.deepEqual([details.NICOSIA.name_pl, details.NICOSIA.name_en],
    ['Nikozja (Lefkoşa) – dostawa na terenie miasta', 'Nicosia (Lefkoşa) – delivery within the city']);
  assert.deepEqual([details.ECN.name_pl, details.ECN.name_en], ['Lotnisko Ercan (ECN) – podstawienie auta', 'Ercan Airport (ECN) – car delivery']);
  assert.deepEqual([details.ALSANCAK.name_pl, details.ALSANCAK.name_en], ['Alsancak – biuro Rent a Car Zone', 'Alsancak – Rent a Car Zone office']);
  assert.deepEqual(Object.keys(RCZ_LOCATION_LABELS), ['ALSANCAK', 'ECN', 'KYRENIA', 'NICOSIA', 'FAMAGUSTA']);
  // Fees: null from the API stays null (never 0 invented, never a second Ride24 fee).
  assert.ok(Object.values(details).every(d => d.pickup_fee_included === null && d.return_fee_included === null));
  const rows = rczLocations(real);
  assert.ok(rows.every(r => r.extra_fee === false && r.extra_fee_amount === 0 && r.return_fee_amount === 0));
  // Search keys unchanged (autocomplete matching); city delivery asks the client to agree the address.
  assert.deepEqual(rows.map(r => [r.external_id, r.location_name, r.type, r.contact_required]), [
    ['ALSANCAK', 'Alsancak – Rent a Car Zone office', 'office', false], ['ECN', 'Ercan Airport (ECN)', 'airport', false],
    ['KYRENIA', 'Kyrenia (Girne)', 'city', true], ['NICOSIA', 'Nicosia (Lefkoşa)', 'city', true], ['FAMAGUSTA', 'Famagusta (Gazimağusa)', 'city', true]]);
  // Office phone: the approved partner contact number covers it (not an office-specific number);
  // delivery points need no own address or coordinates -> nothing missing.
  assert.deepEqual(rczLocationGaps(real), []);
  assert.deepEqual([rczLocationDetails(real).ALSANCAK.phone, rczLocationDetails(real).ALSANCAK.contact_phone,
    rczLocationDetails(real).ALSANCAK.contact_phone_source], [null, '+90 533 885 55 33', 'partner'], 'API value kept as null');
});

test('booking summary: Rent a Car Zone has no extra terms block (same summary as every partner; terms stay in rental terms)', () => {
  const src = readFileSync(new URL('../assets/helper/bookingExtras.js', import.meta.url), 'utf8');
  const block = src.slice(src.indexOf('if (quote.rentacarzone) {'), src.indexOf("row(box, (isKayfleet"));
  for (const text of ['rcz.insurance', 'Bez kaucji', 'No deposit and no card hold', 'Bezpłatne anulowanie do 24 godzin', 'Free cancellation up to 24 hours',
    'Zakaz wjazdu na południową część Cypru', 'The car may not be taken to South Cyprus'])
    assert.ok(!block.includes(text), text);
});

test('results card standard (terms in booking summary and rental terms), North Cyprus on the map, no "full insurance" slogan', () => {
  const results = readFileSync(new URL('../results.html', import.meta.url), 'utf8');
  assert.doesNotMatch(results, /rczTermsHtml|rczPlaceHtml|rentacarzone_location|Rent a Car Zone/);
  const map = readFileSync(new URL('../assets/js/world-map-regions.js', import.meta.url), 'utf8');
  assert.match(map, /if \(country === 'North Cyprus'\) return 'CY-NORTH';/);
  const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(index, /"North Cyprus": \{ code: null, pl: "Cypr Północny", en: "Northern Cyprus"/);
  assert.doesNotMatch(index, /Pełne ubezpieczenie w cenie|Full insurance included|with Full Insurance|full insurance included/);
  assert.match(index, /data-pl="Ubezpieczenie w cenie – jasne warunki wynajmu" data-en="Insurance included – clear rental terms"/);
});

test('public labels: no partner name before booking (location names, map list, travel guide); North Cyprus flag', async () => {
  const vm = await import('node:vm');
  const ctx = {window: {}, localStorage: {getItem: () => 'pl'}};
  ctx.globalThis = ctx;
  vm.runInNewContext(readFileSync(new URL('../assets/js/location-names.js', import.meta.url), 'utf8'), ctx);
  const names = ctx.window.Ride24LocationNames || ctx.Ride24LocationNames;
  const stored = {country: 'North Cyprus', location_name: 'Alsancak – Rent a Car Zone office'};
  assert.equal(names.displayName(stored, 'pl'), 'Alsancak – biuro lokalnego partnera');
  assert.equal(names.displayName(stored, 'en'), 'Alsancak – local partner office');
  assert.equal(stored.location_name, 'Alsancak – Rent a Car Zone office', 'stored booking key unchanged');
  assert.equal(names.displayName({country: 'North Cyprus', location_name: 'Ercan Airport (ECN)'}, 'en'), 'Ercan Airport (ECN)');
  const map = readFileSync(new URL('../assets/js/world-map-regions.js', import.meta.url), 'utf8');
  assert.match(map, /area\.id === 'CY-NORTH' \? 'cy-north'/);
  assert.match(map, /item\.append\(element\('span', 'country-location-name', shown\(row\)\)\);/);
  assert.match(map, /sort\(\(a, b\) => shown\(a\)\.localeCompare\(shown\(b\), lang\(\)\)\)/);
  const flag = readFileSync(new URL('../assets/flags/cy-north.svg', import.meta.url), 'utf8');
  assert.match(flag, /^<svg [^>]*viewBox="0 0 640 480"/);
  assert.ok(readFileSync(new URL('../assets/flags/cy.svg', import.meta.url), 'utf8').includes('flag-icons-cy"'), 'Cyprus flag unchanged');
  const guide = readFileSync(new URL('../travel-guides/cyprpln.html', import.meta.url), 'utf8');
  assert.doesNotMatch(guide, /Rent a Car Zone/);
});

test('today search: lead time 3 h in North Cyprus local time, minimum 3 days, nearest valid dates proposed (PL/EN), never applied silently', async () => {
  const vm = await import('node:vm');
  const results = readFileSync(new URL('../results.html', import.meta.url), 'utf8');
  const block = results.slice(results.indexOf('const rczLead = '), results.indexOf('if (rczProposal) {'));
  const win = {};
  vm.runInNewContext(readFileSync(new URL('../assets/js/booking-lead-time.js', import.meta.url), 'utf8'), {window: win, Intl, Date, Number, Math, String, Object});
  vm.runInNewContext(readFileSync(new URL('../assets/js/rentalDuration.js', import.meta.url), 'utf8'), {window: win, Date, Number, Math, Object});
  const propose = (nowIso, notice, fullDays) => vm.runInNewContext(block + '; rczProposal', {
    window: win, Intl, Math, Number, Object, Array, RCZ_PARTNER_ID: '7fe075ea-60b1-44af-8f83-a18cd269e445',
    Date: class extends Date { static now() { return Date.parse(nowIso); } },
    loc: {country: 'North Cyprus'}, duration: {fullDays}, apiUnavailable: [notice]});
  const rcz = {partner_id: '7fe075ea-60b1-44af-8f83-a18cd269e445', provider: 'rentacarzone', reasons: ['min_rental_days', 'min_lead_time'],
    min_rental_days: 3, min_lead_hours: 3};
  // 15:20 in North Cyprus (winter, UTC+2): earliest pickup 18:20 -> next full hour 19:00; 1-day request -> 3 days.
  assert.deepEqual({...propose('2026-12-08T13:20:00Z', rcz, 1)},
    {pickup_date: '2026-12-08', pickup_time: '19:00', drop_date: '2026-12-11', drop_time: '19:00'});
  // Summer (UTC+3) and a longer request keeps its length.
  assert.deepEqual({...propose('2027-07-08T12:20:00Z', {...rcz, reasons: ['min_lead_time']}, 5)},
    {pickup_date: '2027-07-08', pickup_time: '19:00', drop_date: '2027-07-13', drop_time: '19:00'});
  // Late evening rolls over to the next day.
  assert.equal(propose('2026-12-08T21:30:00Z', rcz, 3).pickup_date, '2026-12-09');
  assert.equal(propose('2026-12-08T13:20:00Z', {...rcz, partner_id: 'other'}, 1), null, 'other partners unchanged');
  // Shown with the customer's language; applied only by the button.
  const ui = results.slice(results.indexOf('if (rczProposal) {'), results.indexOf('// A short rental is a restriction'));
  for (const text of ['Najbliższy możliwy termin: odbiór ', 'Nearest available dates: pick-up ', 'Ustaw ten termin i wyszukaj', 'Use these dates and search'])
    assert.ok(ui.includes(text), text);
  assert.match(ui, /adjust\.addEventListener\("click", \(\) => \{\s*localStorage\.setItem\("searchParams"/);
  assert.match(results, /n\?\.provider === "kayfleet" \|\| \(n\?\.partner_id === RCZ_PARTNER_ID && !rczProposal\)/, 'RCZ minimum uses the Fast notice');
  // Server: the same rule in search, booking and payment (shared module); RCZ minimum notice like Fast.
  const search = readFileSync(new URL('../supabase/functions/search-api/index.ts', import.meta.url), 'utf8');
  assert.match(search, /\} else if \(partnerId === RENTACARZONE_PARTNER_ID\) \{/);
  assert.match(search, /provider: "rentacarzone",\s*reasons: leadOk \? \["min_rental_days"\] : \["min_rental_days", "min_lead_time"\]/);
  for (const fn of ['create-booking-request', 'create_checkout_session', 'search-api'])
    assert.match(readFileSync(new URL(`../supabase/functions/${fn}/index.ts`, import.meta.url), 'utf8'), /from "\.\.\/_shared\/booking-lead-time\.mjs"/, fn);
});

test('search form (North Cyprus): pick-up corrected to 3 h local lead time and 3-day minimum before results; correct dates untouched; note shown once', async () => {
  const vm = await import('node:vm');
  const win = {};
  const ctx = {window: win, Intl, Date, Number, Math, String, Object, globalThis: win};
  for (const f of ['booking-lead-time.js', 'rentalDuration.js', 'pickup-lead-adjust.js'])
    vm.runInNewContext(readFileSync(new URL('../assets/js/' + f, import.meta.url), 'utf8'), ctx);
  const A = win.Ride24PickupAdjust;
  const rules = {leadHours: 3, minDays: 3, zone: win.Ride24LeadTime.zoneForCountry('North Cyprus')};
  const now = Date.parse('2026-12-08T15:31:00Z'); // 17:31 in North Cyprus, 16:31 in Poland
  // Form default "now + 1 h" in Polish time (17:30) is only 0 h ahead in Cyprus -> 20:31 -> 21:00, 3 days kept.
  assert.deepEqual({...A.adjust({pickup_date: '2026-12-08', pickup_time: '17:30', drop_date: '2026-12-11', drop_time: '17:30'}, rules, now)},
    {pickup_date: '2026-12-08', pickup_time: '21:00', drop_date: '2026-12-11', drop_time: '21:00', lead_changed: true, minimum_changed: false});
  // 1 day -> minimum 3 days.
  assert.deepEqual({...A.adjust({pickup_date: '2026-12-10', pickup_time: '10:00', drop_date: '2026-12-11', drop_time: '10:00'}, rules, now)},
    {pickup_date: '2026-12-10', pickup_time: '10:00', drop_date: '2026-12-13', drop_time: '10:00', lead_changed: false, minimum_changed: true});
  // Already valid (exactly 3 h, 3 days) -> no change, no notice.
  assert.equal(A.adjust({pickup_date: '2026-12-08', pickup_time: '20:31', drop_date: '2026-12-11', drop_time: '20:31'}, rules, now), null);
  assert.equal(A.adjust({pickup_date: '2026-12-09', pickup_time: '09:00', drop_date: '2026-12-14', drop_time: '09:00'}, rules, now), null);
  // Summer time (UTC+3).
  assert.equal(A.adjust({pickup_date: '2027-07-08', pickup_time: '15:00', drop_date: '2027-07-12', drop_time: '15:00'}, rules,
    Date.parse('2027-07-08T12:10:00Z')).pickup_time, '18:30');
  assert.match(A.message({pickup_date: '2026-12-08', pickup_time: '21:00', drop_date: '2026-12-11', drop_time: '21:00', lead_changed: true}, 'pl'),
    /^Termin dostosowano do minimalnego wyprzedzenia rezerwacji \(czas lokalny\): odbiór 2026-12-08 21:00, zwrot 2026-12-11 21:00\.$/);
  assert.match(A.message({pickup_date: 'a', pickup_time: 'b', drop_date: 'c', drop_time: 'd', minimum_changed: true}, 'en'), /^Dates adjusted to the minimum rental period: pick-up a b, return c d\.$/);
  const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(index, /window\.normalizeRide24Country\?\.\(SELECTED_PICKUP\?\.country\) === "North Cyprus"/, 'North Cyprus only');
  const results = readFileSync(new URL('../results.html', import.meta.url), 'utf8');
  assert.match(results, /delete filters\.pickup_adjusted;/, 'note never reused from an old search');
});
