// Rent a Car Zone API 1.0 (8.12.2026): driver age (driverAge) instead of the date of birth.
// Manual only (never in CI). TEST key only: every booking is test=true with a T- number,
// fake drivers (@example.invalid), and every booking made here is cancelled.
// No Stripe, no database, no e-mail. The key is never printed.
//   RENTACARZONE_API_TEST_KEY=rcz_test_... node tests/rentacarzone-driverage-test.mjs
import {randomUUID} from 'node:crypto';
import {rczClient, RczError} from '../supabase/functions/_shared/rentacarzone-client.mjs';
import {RCZ_PARTNER_ID, rczEnvironment, assertRczIdentity, rczPartnerReference} from '../supabase/functions/_shared/rentacarzone-environment.mjs';
import {rczGroups, rczSearchQuery, rczBookingRequest, rczAdditionalDriverOffered} from '../supabase/functions/_shared/rentacarzone-catalog.mjs';
import {rczFreshQuote, createRcz, readRcz, cancelRcz} from '../supabase/functions/_shared/rentacarzone-fulfillment.mjs';

const key = process.env.RENTACARZONE_API_TEST_KEY;
if (!key?.startsWith('rcz_test_')) { console.error('RENTACARZONE_API_TEST_KEY (rcz_test_...) required'); process.exit(2); }
const scrub = s => String(s).split(key).join('[key]');
const env = name => process.env[name];
const environment = rczEnvironment({partner_id: RCZ_PARTNER_ID, rentacarzone_environment: 'test'}, env);
const api = rczClient(environment);
const results = [], made = new Set();
const ok = (cond, msg) => { if (!cond) throw Error(msg); };
async function check(id, name, fn) {
  try { results.push({id, name, result: 'PASS', note: scrub((await fn()) ?? '')}); }
  catch (e) { results.push({id, name, result: 'FAIL', note: scrub(e instanceof RczError ? `${e.status} ${e.code} ${e.message ?? ''}` : e?.message ?? e)}); }
}
async function refused(promise, code) {
  try { await promise; } catch (e) {
    ok(e instanceof RczError, 'not an API refusal: ' + (e?.message ?? e));
    ok(e.code === code, `got ${e.status} ${e.code}`); return `${e.status} ${e.code}`;
  }
  throw Error(`accepted (expected ${code})`);
}

// 1. Stop before anything else unless the key is the Ride24 TEST key.
let ping;
await check(1, 'GET /ping: Ride24, mode=test', async () => {
  ping = (await api.ping()).data; assertRczIdentity(ping, environment);
  ok(ping.mode === 'test', 'mode=' + ping.mode); return `partner=${ping.partner} mode=${ping.mode} api=${ping.apiVersion}`;
});
if (results[0].result !== 'PASS') { console.log(JSON.stringify(results, null, 1)); process.exit(1); }

const day = d => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
const query = rczSearchQuery({pickup_location_id: 'ECN', pickup_date: day(45), pickup_time: '10:00', return_date: day(52), return_time: '10:00', driver_age: 30});
const seats = [{code: 'CHILD_SEAT', quantity: 1}, {code: 'BABY_SEAT', quantity: 1}];
let journey, offerTotalCents;
await check(2, 'search + quote with child and baby seat, driverAge 30: seats free, quote = offer total', async () => {
  const offers = (await api.offers(query)).data;
  const groups = rczGroups(offers, {environment: 'test', env, query});
  ok(groups.length, 'no offer passes the agreed-terms check');
  const accepted = {group: groups[0].external_id, query, extras: seats, driverAge: 30};
  journey = {accepted, ...(await rczFreshQuote(api, accepted, 'test', env))};
  offerTotalCents = Math.round(groups[0].provider_quote_data.total * 100);
  ok(journey.priced.items.filter(i => i.kind === 'extra').every(i => i.total_cents === 0), 'a seat is charged');
  ok(journey.priced.totalCents === offerTotalCents, `quote ${journey.priced.totalCents / 100} vs offer ${offerTotalCents / 100}`);
  return `${accepted.group}: ${journey.priced.totalCents / 100} EUR, seats 0`;
});
const terms = (await api.terms()).data;
await check(3, 'terms: free additional driver allowed, youngest driver 25', async () => {
  ok(rczAdditionalDriverOffered(terms), 'driver.additionalDriver=' + JSON.stringify(terms.driver?.additionalDriver));
  const min = terms.driver?.minAge ?? terms.minAge;
  ok(min === 25, 'minAge=' + min); return 'additionalDriver free, minAge 25';
});

// Booking built by the production adapter: driverAge only, never dateOfBirth.
const prepared = (mainAge, second = null) => {
  const id = randomUUID();
  const request = rczBookingRequest({offerId: journey.offerId, partnerReference: rczPartnerReference(environment, id),
    expectedTotal: journey.priced.totalCents / 100,
    driver: {name: 'Test Ride24', email: 'rcz-test@example.invalid', phone: '+48500000000', age: mainAge},
    extras: seats, reservationCode: 'TEST-' + id.slice(0, 8), language: 'en', additionalDriver: second});
  ok(!JSON.stringify(request).includes('dateOfBirth'), 'dateOfBirth in the request');
  ok(request.driver.driverAge === mainAge, 'driver.driverAge');
  return {provider: environment.provider, environment: 'test', ride24_booking_id: id, group: journey.accepted.group, query, driver_age: mainAge, request};
};
async function book(p) {
  const r = await createRcz(api, p, env);
  ok(r.reference?.startsWith('T-'), 'number ' + r.reference); made.add(r.reference);
  return r;
}
async function verify(r, p, secondName) {
  const raw = (await api.booking(r.reference)).data;
  ok(raw.test === true, 'test=' + raw.test);
  ok(Math.round(raw.total * 100) === journey.priced.totalCents, `total ${raw.total} vs expectedTotal ${journey.priced.totalCents / 100}`);
  ok((raw.additionalDriverName ?? null) === secondName, 'additionalDriverName=' + raw.additionalDriverName);
  ok(raw.deposit === 0, 'deposit ' + raw.deposit);
  ok((raw.extras ?? []).every(x => x.total === 0), 'extras ' + JSON.stringify(raw.extras));
  const receipt = await readRcz(api, r.reference, p);
  ok(receipt.needs_manual_review === false, 'receipt check: manual review');
  return `${r.reference} ${raw.status} test=${raw.test} total=${raw.total} extras=${(raw.extras ?? []).map(x => x.name + ':' + x.total).join(',')}`;
}

let a, aPrep;
await check(4, 'booking: main driver 30, no date of birth, seats → test=true, T-, total = expectedTotal', async () => {
  aPrep = prepared(30); a = await book(aPrep); return verify(a, aPrep, null);
});
await check(5, 'same partnerReference again → same booking', async () => {
  const again = await createRcz(api, aPrep, env); ok(again.reference === a.reference, again.reference); return again.reference;
});
await check(6, 'booking: main 30 + additional driver 30 (free), no date of birth, total unchanged', async () => {
  const p = prepared(30, {first_name: 'Jan', last_name: 'Testowy', age: 30});
  ok(p.request.additionalDriver.driverAge === 30 && !('dateOfBirth' in p.request.additionalDriver), 'additionalDriver body');
  return verify(await book(p), p, 'Jan Testowy');
});
await check(7, 'boundary: main 25 + additional 25 accepted', async () => {
  const p = prepared(25, {first_name: 'Ewa', last_name: 'Graniczna', age: 25});
  return verify(await book(p), p, 'Ewa Graniczna');
});
await check(8, 'main driver 24 refused by Ride24 (adapter) and by the API (driver_too_young)', async () => {
  let local = '';
  try { prepared(24); } catch (e) { local = e.message; }
  ok(local === 'RCZ_DRIVER_TOO_YOUNG', 'adapter: ' + local);
  const p = prepared(30);
  return 'adapter RCZ_DRIVER_TOO_YOUNG; API ' + await refused(api.createBooking({...p.request, driver: {...p.request.driver, driverAge: 24}}), 'driver_too_young');
});
await check(9, 'additional driver 24 refused by Ride24 (adapter) and by the API (driver_too_young)', async () => {
  let local = '';
  try { prepared(30, {first_name: 'Jan', last_name: 'Mlody', age: 24}); } catch (e) { local = e.message; }
  ok(local === 'RCZ_ADDITIONAL_DRIVER_TOO_YOUNG', 'adapter: ' + local);
  const p = prepared(30);
  return 'adapter RCZ_ADDITIONAL_DRIVER_TOO_YOUNG; API ' + await refused(api.createBooking({...p.request,
    additionalDriver: {firstName: 'Jan', lastName: 'Mlody', driverAge: 24}}), 'driver_too_young');
});
await check(10, 'wrong expectedTotal → price_changed, nothing booked', async () => {
  const p = prepared(30); p.request.expectedTotal += 1;
  const r = await createRcz(api, p, env); ok(r.status === 'rejected' && r.supplier_reason === 'price_changed', JSON.stringify(r)); return r.supplier_reason;
});
await check(11, 'age is required: booking with neither driverAge nor dateOfBirth refused', async () => {
  const p = prepared(30); const {driverAge, ...noAge} = p.request.driver;
  try { await api.createBooking({...p.request, driver: noAge}); } catch (e) {
    ok(e instanceof RczError && e.status === 400, `${e.status} ${e.code}`); return `${e.status} ${e.code} field=${e.field ?? ''}`;
  }
  throw Error('accepted without any age');
});
await check(12, 'cancel every booking made here; cancel again is idempotent; read back cancelled', async () => {
  const out = [];
  for (const ref of [...made]) {
    const c = await cancelRcz(api, environment, ref); const again = await cancelRcz(api, environment, ref);
    const raw = (await api.booking(ref)).data;
    ok(c.status === 'cancelled' && again.status === 'cancelled' && raw.status === 'cancelled', ref + ' ' + JSON.stringify([c, again, raw.status]));
    made.delete(ref); out.push(ref);
  }
  return 'cancelled: ' + out.join(', ');
});
for (const ref of made) { try { await cancelRcz(api, environment, ref); } catch {} }
console.log(JSON.stringify(results, null, 1));
console.log(`${results.filter(r => r.result === 'PASS').length}/${results.length} PASS`);
process.exit(results.some(r => r.result === 'FAIL') ? 1 : 0);
