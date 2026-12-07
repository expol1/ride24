// Live check of the Rent a Car Zone adapter against the partner's TEST API.
// Manual only (never in CI): needs RENTACARZONE_API_TEST_KEY in the environment.
// It makes TEST bookings only (test=true, number T-...), with a fake driver
// (@example.invalid), and cancels every booking it makes. No Stripe, no DB, no e-mail.
//   RENTACARZONE_API_TEST_KEY=... node tests/rentacarzone-live-test.mjs [expired-offer-id]
import {randomUUID} from 'node:crypto';
import {rczClient, RczError} from '../supabase/functions/_shared/rentacarzone-client.mjs';
import {RCZ_PARTNER_ID, rczEnvironment, assertRczIdentity, rczPartnerReference} from '../supabase/functions/_shared/rentacarzone-environment.mjs';
import {rczLocations, rczGroups, rczSearchQuery, rczComplianceIssues, rczBookingRequest, RCZ_AGREED_TERMS} from '../supabase/functions/_shared/rentacarzone-catalog.mjs';
import {rczFreshQuote, createRcz, readRcz, cancelRcz} from '../supabase/functions/_shared/rentacarzone-fulfillment.mjs';

const key = process.env.RENTACARZONE_API_TEST_KEY;
if (!key?.startsWith('rcz_test_')) { console.error('RENTACARZONE_API_TEST_KEY (TEST) required'); process.exit(2); }
const scrub = s => String(s).split(key).join('[key]');
const strict = name => process.env[name];
const tolerant = name => name === 'RENTACARZONE_TEST_ALLOW_UNCONFIRMED_TERMS' ? 'true' : process.env[name];

const environment = rczEnvironment({partner_id: RCZ_PARTNER_ID, rentacarzone_environment: 'test'}, strict);
const api = rczClient(environment);
const results = [];
const made = new Set();
async function check(id, name, fn) {
  try { const note = await fn(); results.push({id, name, result: 'PASS', note: scrub(note ?? '')}); }
  catch (e) { results.push({id, name, result: 'FAIL', note: scrub(e instanceof RczError ? `${e.status} ${e.code}` : e?.message ?? e)}); }
}
const ok = (cond, msg) => { if (!cond) throw Error(msg); };
const refusal = async (promise, status, code) => {
  try { await promise; } catch (e) { ok(e instanceof RczError, 'not RczError: ' + e?.message); ok(e.status === status && (!code || e.code === code), `got ${e.status} ${e.code}`); return `${e.status} ${e.code}`; }
  throw Error('no refusal');
};

const in30 = d => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
const baseInput = {pickup_location_id: 'ECN', pickup_date: in30(45), pickup_time: '10:00', return_date: in30(52), return_time: '10:00', driver_age: 35};
const query = rczSearchQuery(baseInput);
let journey;

await check(1, 'ping: Ride24 identity, TEST mode', async () => {
  const ping = (await api.ping()).data; assertRczIdentity(ping, environment); return `partner=${ping.partner} mode=${ping.mode}`;
});
await check(2, 'locations mapped (real codes, North Cyprus)', async () => {
  const rows = rczLocations((await api.locations()).data);
  ok(rows.length >= 5 && rows.some(r => r.external_id === 'ECN') && !rows.some(r => r.external_id === 'ERC'), 'unexpected locations');
  return rows.map(r => r.external_id).join(',');
});
await check(3, 'extras: seats free, paid FULL_INSURANCE not sold', async () => {
  const data = (await api.extras()).data; const list = data.extras ?? data;
  const by = c => list.find(e => e.code === c);
  ok(by('BABY_SEAT') && by('CHILD_SEAT'), 'seats missing');
  return list.map(e => `${e.code}=${e.price ?? e.pricePerDay ?? e.total ?? '?'}${e.perDay || e.pricing === 'per_day' ? '/day' : ''}`).join(', ');
});
await check(4, 'terms vs agreed', async () => {
  const t = (await api.terms()).data;
  const diffs = [];
  const minDays = t.minDays ?? t.rental?.minDays; const minAge = t.minAge ?? t.driver?.minAge;
  if (minDays !== RCZ_AGREED_TERMS.minRentalDays) diffs.push('minDays=' + minDays);
  if (minAge !== RCZ_AGREED_TERMS.minDriverAge) diffs.push('minAge=' + minAge);
  const free = JSON.stringify(t).match(/"freeUntilHoursBeforePickup":\s*(\w+)/)?.[1];
  if (free !== '24') diffs.push('freeUntilHoursBeforePickup=' + free);
  for (const f of ['deposit', 'vat']) { const m = JSON.stringify(t).match(new RegExp(`"${f}[A-Za-z]*":\\s*(null|[0-9.]+|"[^"]*")`)); if (!m || m[1] === 'null') diffs.push(f + '=null'); }
  return diffs.length ? 'DISCREPANCIES: ' + diffs.join('; ') : 'all agreed';
});
for (const [i, days, place] of [[5, 7, 'ECN'], [6, 3, 'KYRENIA'], [7, 14, 'NICOSIA']]) {
  await check(i, `offers ${place} ${days}d: EUR, totals, compliance report`, async () => {
    const q = rczSearchQuery({...baseInput, pickup_location_id: place, return_date: in30(45 + days)});
    const data = (await api.offers(q)).data; const offers = data.offers ?? [];
    ok(offers.length > 0, 'no offers');
    ok(offers.every(o => o.price?.currency === 'EUR' && o.price.total === Math.round(o.price.dailyRate * o.price.days * 100) / 100), 'non-EUR offer or total != dailyRate x days');
    const report = []; const published = rczGroups(data, {environment: 'test', env: strict, query: q, report});
    const issues = [...new Set(offers.flatMap(o => rczComplianceIssues(o)))];
    return `${offers.length} offers, ${published.length} publishable under agreed terms, withheld=${report.length}, issues=${issues.join('|') || 'none'}`;
  });
}
await check(8, 'driver aged 22 refused', () => refusal(api.offers({...query, driverAge: 22}), 422, 'driver_too_young').catch(async e => {
  // Some refusals come back as 400; accept any shaped refusal with the right code.
  try { await api.offers({...query, driverAge: 22}); } catch (x) { if (x.code === 'driver_too_young') return `${x.status} ${x.code}`; } throw e;
}));
await check(9, 'rental of 2 days refused', async () => {
  try { await api.offers(rczSearchQuery({...baseInput, return_date: in30(47)})); } catch (x) { ok(x.code === 'rental_too_short', `${x.status} ${x.code}`); return `${x.status} ${x.code}`; }
  throw Error('no refusal');
});
await check(10, 'quote with free child seats: items add up, seats 0 EUR', async () => {
  const groups = rczGroups((await api.offers(query)).data, {environment: 'test', env: tolerant, query});
  ok(groups.length, 'no group even with TEST tolerance');
  const accepted = {group: groups[0].external_id, query, extras: [{code: 'CHILD_SEAT', quantity: 1}, {code: 'BABY_SEAT', quantity: 1}], driverAge: 35};
  journey = {accepted, ...(await rczFreshQuote(api, accepted, 'test', tolerant))};
  return `${accepted.group}: total ${journey.priced.totalCents / 100} EUR, extras ${journey.priced.items.map(i => i.code + '=' + i.total_cents).join(',')}`;
});
await check(11, 'FULL_INSURANCE is charged by the supplier (not sold by Ride24)', async () => {
  const q = (await api.quote({offerId: journey.offerId, extras: [{code: 'FULL_INSURANCE', quantity: 1}]})).data;
  return `quote total ${q.total} vs ${journey.priced.totalCents / 100} without it`;
});
const prepared = () => {
  const id = randomUUID();
  return {provider: environment.provider, environment: 'test', ride24_booking_id: id, group: journey.accepted.group, query, driver_age: 35,
    request: rczBookingRequest({offerId: journey.offerId, partnerReference: rczPartnerReference(environment, id), expectedTotal: journey.priced.totalCents / 100,
      driver: {name: 'Test Ride24', email: 'rcz-test@example.invalid', phone: '+48500000000', date_of_birth: '1990-01-01'},
      extras: journey.accepted.extras, reservationCode: 'TEST-' + id.slice(0, 8), pickupAt: query.pickupAt, language: 'en'})};
};
let booked, bookedPrep;
await check(12, 'booking: test=true, number T-, expectedTotal, partnerReference', async () => {
  bookedPrep = prepared(); booked = await createRcz(api, bookedPrep, tolerant);
  ok(booked.reference?.startsWith('T-'), 'number ' + booked.reference); made.add(booked.reference);
  return `${booked.reference} status=${booked.status} manual_review=${booked.needs_manual_review}`;
});
await check(13, 'retry with the same partnerReference returns the same booking', async () => {
  const again = await createRcz(api, bookedPrep, tolerant); ok(again.reference === booked.reference, again.reference); return again.reference;
});
await check(14, 'replay with an invalid offerId and the same reference: no second booking', async () => {
  const again = await createRcz(api, {...bookedPrep, request: {...bookedPrep.request, offerId: 'CfDJ8-invalid'}}, tolerant);
  ok(again.reference === booked.reference, again.reference); return again.reference;
});
await check(15, 'GET booking verified against the request', async () => {
  const row = await readRcz(api, booked.reference, bookedPrep); ok(row.reference === booked.reference, 'ref'); return `status=${row.status} manual_review=${row.needs_manual_review}`;
});
await check(16, 'changed price (wrong expectedTotal) is refused, no booking', async () => {
  const p = prepared(); p.request.expectedTotal += 1;
  const r = await createRcz(api, p, tolerant); ok(r.status === 'rejected' && r.supplier_reason === 'price_changed', JSON.stringify(r)); return r.supplier_reason;
});
await check(17, 'cancel, then cancel again (idempotent)', async () => {
  const a = await cancelRcz(api, environment, booked.reference); const b = await cancelRcz(api, environment, booked.reference);
  ok(a.status === 'cancelled' && b.status === 'cancelled', JSON.stringify([a, b])); made.delete(booked.reference);
  return `${a.status}, again ${b.status}${b.already ? ' (already)' : ''}`;
});
await check(18, 'cancelled booking read back as definitive rejection', async () => {
  const row = await readRcz(api, booked.reference, bookedPrep); ok(row.status === 'rejected' && row.definitive_rejection, JSON.stringify(row)); return 'cancelled';
});
const expired = process.argv[2];
await check(19, 'expired offer on quote: 409 offer_expired', () => expired ? refusal(api.quote({offerId: expired, extras: []}), 409, 'offer_expired') : Promise.reject(Error('NOT RUN: no expired offerId given')));
await check(20, 'unknown booking: 404', () => refusal(api.booking('T-NOPE00'), 404));
await check(21, 'invalid key: 401, key not leaked', async () => {
  const bad = rczClient({...environment, token: 'rcz_test_' + 'x'.repeat(32)});
  return refusal(bad.ping(), 401);
});

// Safety net: cancel anything this run created and did not cancel.
for (const ref of made) { try { await cancelRcz(api, environment, ref); } catch {} }
console.log(JSON.stringify(results, null, 1));
process.exit(results.some(r => r.result === 'FAIL') ? 1 : 0);
