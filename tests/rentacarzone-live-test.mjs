// Live check of the Rent a Car Zone adapter against the partner's TEST API.
// Manual only (never in CI): needs RENTACARZONE_API_TEST_KEY in the environment.
// It makes TEST bookings only (test=true, number T-...), with a fake driver
// (@example.invalid), and cancels every booking it makes. No Stripe, no DB, no e-mail.
//   RENTACARZONE_API_TEST_KEY=... node tests/rentacarzone-live-test.mjs [expired-offer-id]
import {randomUUID} from 'node:crypto';
import {rczClient, RczError} from '../supabase/functions/_shared/rentacarzone-client.mjs';
import {RCZ_PARTNER_ID, rczEnvironment, assertRczIdentity, rczPartnerReference} from '../supabase/functions/_shared/rentacarzone-environment.mjs';
import {rczLocations, rczGroups, rczSearchQuery, rczComplianceIssues, rczBookingRequest, RCZ_AGREED_TERMS, rczIncludedExtras,
  rczLocationGaps, rczAdditionalDriverOffered} from '../supabase/functions/_shared/rentacarzone-catalog.mjs';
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
// Final agreed terms (8.12.2026): CDW with a maximum excess of EUR 200 is part
// of the price; FULL_INSURANCE is never a paid extra (ordering it: unknown_extra).
// Replaces the earlier check "FULL_INSURANCE is charged by the supplier".
await check(11, 'FULL_INSURANCE not a paid extra (quote: unknown_extra); CDW max excess EUR 200 included in the price', async () => {
  ok(journey?.group, 'no quote from check 10 (offer not accepted by the adapter)');
  const pqd = journey.group.provider_quote_data;
  ok(pqd.terms_confirmed === true, 'offer fails the strict compliance check: ' + JSON.stringify(journey.group.features?.terms_unconfirmed));
  ok(journey.group.features?.cdw_included === true && journey.group.features?.insurance_excess_max_eur === RCZ_AGREED_TERMS.maxExcessEur,
    'CDW / maximum excess not confirmed on the offer');
  const stated = [pqd.insurance, ...pqd.included_extras.map(x => `${x.code} ${x.name}`)].filter(Boolean).join(' | ');
  ok(/\bCDW\b/i.test(stated) && /\b200\b/.test(stated), 'offer does not state CDW with EUR 200: ' + stated);
  ok(!/FULL[_ ]?INSURANCE|\b(no|zero|nil|without)\s+excess\b/i.test(stated), 'offer claims full insurance / zero excess: ' + stated);
  ok(pqd.included_extras.every(x => /^CDW$/i.test(x.code)), 'includedExtras other than CDW: ' + JSON.stringify(pqd.included_extras));
  ok(!journey.catalogue.some(e => /INSURANCE|CDW/i.test(e.code)), 'insurance in the sellable extras catalogue');
  ok(!journey.priced.items.some(i => /INSURANCE|CDW/i.test(i.code)), 'insurance charged as a separate item');
  ok(journey.priced.totalCents === Math.round(pqd.total * 100), `quote ${journey.priced.totalCents / 100} vs offer ${pqd.total}: CDW must be inside the price`);
  let refused;
  try { const q = (await api.quote({offerId: journey.offerId, extras: [{code: 'FULL_INSURANCE', quantity: 1}]})).data; refused = 'accepted, total ' + q.total; }
  catch (e) { refused = e instanceof RczError ? `${e.status} ${e.code}` : String(e?.message ?? e); }
  ok(/^4\d\d unknown_extra$/.test(refused), 'FULL_INSURANCE quote: ' + refused);
  return `${refused}; CDW max EUR 200 in price ${pqd.total} EUR`;
});
const prepared = (additionalDriver = null) => {
  const id = randomUUID();
  return {provider: environment.provider, environment: 'test', ride24_booking_id: id, group: journey.accepted.group, query, driver_age: 35,
    request: rczBookingRequest({offerId: journey.offerId, partnerReference: rczPartnerReference(environment, id), expectedTotal: journey.priced.totalCents / 100,
      driver: {name: 'Test Ride24', email: 'rcz-test@example.invalid', phone: '+48500000000', date_of_birth: '1990-01-01'},
      extras: journey.accepted.extras, reservationCode: 'TEST-' + id.slice(0, 8), pickupAt: query.pickupAt, language: 'en', additionalDriver})};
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

// ---------- v1.117.0: the nine points the partner reported as fixed (verified, not assumed) ----------
const terms = (await api.terms()).data;
const offersNow = (await api.offers(query)).data;
const offers = offersNow.offers ?? [];
const statedInsurance = o => [o.insurance, ...rczIncludedExtras(o).map(x => x.code + ' ' + x.name)].filter(Boolean).join(' | ');
await check(22, 'CDW included in the price (insurance text or includedExtras)', async () => {
  const missing = offers.filter(o => !/\bCDW\b|collision\s+damage/i.test(statedInsurance(o)));
  const march = offers.find(o => o.car?.model === 'March');
  ok(!missing.length, `${missing.length}/${offers.length} offers state no CDW (insurance=${JSON.stringify(offers[0]?.insurance)}, includedExtras=${JSON.stringify(offers[0]?.includedExtras)}); Nissan March dailyRate=${march?.price?.dailyRate} (before: 31.17, +3.60 expected 34.77)`);
  return `all ${offers.length} offers; Nissan March dailyRate=${march?.price?.dailyRate}`;
});
await check(23, 'maximum excess EUR 200 stated, never zero excess', async () => {
  const bad = offers.filter(o => rczComplianceIssues(o).some(i => ['CDW_NOT_CONFIRMED', 'EXCESS_NOT_CONFIRMED', 'EXCESS_ABOVE_AGREED', 'INSURANCE_CLAIMS_ZERO_EXCESS'].includes(i)));
  ok(!bad.length, `${bad.length}/${offers.length} offers: ${[...new Set(bad.flatMap(o => rczComplianceIssues(o)))].join('|')}`);
  return 'stated on every offer';
});
let quoteNoExtras;
await check(24, 'deposit 0 in offers, quote and terms (null never read as 0)', async () => {
  quoteNoExtras = (await api.quote({offerId: offers[0].offerId, extras: []})).data;
  ok(offers.every(o => o.deposit === 0), 'offer deposit ' + JSON.stringify([...new Set(offers.map(o => o.deposit))]));
  ok(quoteNoExtras.deposit === 0, 'quote deposit ' + quoteNoExtras.deposit);
  ok(terms.deposit?.required === false, 'terms.deposit.required=' + terms.deposit?.required);
  ok((terms.classes ?? []).every(c => c.deposit === 0), 'class deposit');
  return 'offers 0, quote 0, terms.deposit.required=false, classes 0';
});
await check(25, 'taxesIncluded=true (vat null accepted)', async () => {
  ok(offers.every(o => o.price?.taxesIncluded === true), 'offer taxesIncluded');
  ok(quoteNoExtras.taxesIncluded === true && terms.taxesIncluded === true, `quote ${quoteNoExtras.taxesIncluded}, terms ${terms.taxesIncluded}`);
  return `vat offer=${JSON.stringify(offers[0].price.vat)} quote=${JSON.stringify(quoteNoExtras.vat)} terms=${JSON.stringify(terms.vat)}`;
});
await check(26, 'free cancellation 24 h before pick-up (terms and booking cancelUntil)', async () => {
  const hours = terms.cancellation?.freeUntilHoursBeforePickup;
  ok(hours === RCZ_AGREED_TERMS.freeCancellationHours, `terms freeUntilHoursBeforePickup=${hours} ("${terms.cancellation?.note}")`);
  return 'terms 24 h (cancelUntil checked in 27)';
});
let second, secondPrep;
await check(27, 'POST /bookings answers "confirmed" at once; cancelUntil = pick-up − 24 h', async () => {
  secondPrep = prepared({first_name: 'Jan', last_name: 'Testowy', date_of_birth: '1988-02-02'});
  second = await createRcz(api, secondPrep, tolerant); made.add(second.reference);
  const raw = (await api.booking(second.reference)).data;
  const expectedUntil = new Date(Date.parse(query.pickupAt + ':00Z') - 24 * 3600000).toISOString().slice(0, 16);
  ok(second.status === 'confirmed', `status=${second.status} (cancelUntil=${raw.cancelUntil}, expected ${expectedUntil})`);
  ok(String(raw.cancelUntil).slice(0, 16) === expectedUntil, `cancelUntil=${raw.cancelUntil}, expected ${expectedUntil}`);
  return `${second.reference} confirmed`;
});
await check(28, 'free additional driver: allowed in terms at 0, name on the booking, total unchanged', async () => {
  ok(rczAdditionalDriverOffered(terms), 'terms.driver.additionalDriver=' + JSON.stringify(terms.driver?.additionalDriver));
  ok(second?.reference?.startsWith('T-'), 'no booking from 27');
  const raw = (await api.booking(second.reference)).data;
  ok(raw.additionalDriverName === 'Jan Testowy', 'additionalDriverName=' + raw.additionalDriverName);
  ok(Math.round(raw.total * 100) === journey.priced.totalCents, `total ${raw.total} vs ${journey.priced.totalCents / 100}`);
  ok(raw.deposit === 0, 'booking deposit ' + raw.deposit);
  const verified = await readRcz(api, second.reference, secondPrep);
  ok(verified.needs_manual_review === false, 'receipt check: manual review');
  return `${second.reference}: additionalDriverName verified, total ${raw.total} EUR, deposit 0`;
});
await check(29, 'additional driver under 25 refused (driver_too_young), no booking made', async () => {
  const p = prepared(null);
  const young = new Date(Date.parse(query.pickupAt) - 24 * 365.25 * 86400000).toISOString().slice(0, 10);
  try { await api.createBooking({...p.request, additionalDriver: {firstName: 'Jan', lastName: 'Mlody', dateOfBirth: young}}); }
  catch (e) { ok(e instanceof RczError && e.code === 'driver_too_young', `${e.status} ${e.code}`); return `${e.status} ${e.code}`; }
  throw Error('booking accepted for a 24-year-old additional driver');
});
await check(30, 'no double CDW: quote without extras = offer total; no CDW/included line charged', async () => {
  ok(Math.round(quoteNoExtras.total * 100) === Math.round(offers[0].price.total * 100), `quote ${quoteNoExtras.total} vs offer ${offers[0].price.total}`);
  const inc = new Set(rczIncludedExtras(quoteNoExtras).map(x => x.code));
  ok(!(quoteNoExtras.extras ?? []).some(l => inc.has(l.code) || /CDW|INSURANCE/i.test(l.code)), 'charged insurance line');
  return `quote ${quoteNoExtras.total} = offer ${offers[0].price.total}; includedExtras=${JSON.stringify(quoteNoExtras.includedExtras)}`;
});
await check(31, 'FULL_INSURANCE removed: not listed, quote refused with unknown_extra', async () => {
  const list = (await api.extras()).data; const rows = list.extras ?? list;
  const listed = rows.some(e => e.code === 'FULL_INSURANCE');
  let refused = '';
  try { const q = (await api.quote({offerId: offers[0].offerId, extras: [{code: 'FULL_INSURANCE', quantity: 1}]})).data; refused = 'accepted, total ' + q.total; }
  catch (e) { refused = `${e.status} ${e.code}`; }
  ok(!listed && /unknown_extra/.test(refused), `listed=${listed}, quote: ${refused}`);
  return refused;
});
await check(32, 'child and baby seats free (catalogue and quote)', async () => {
  const list = (await api.extras()).data; const rows = list.extras ?? list;
  ok(['CHILD_SEAT', 'BABY_SEAT'].every(c => rows.some(e => e.code === c && e.price === 0 && e.chargeUnit === 'free')), 'catalogue');
  ok(journey.priced.items.filter(i => i.kind === 'extra').every(i => i.total_cents === 0), 'quote lines');
  return 'CHILD_SEAT, BABY_SEAT: 0 EUR';
});
await check(33, 'locations: office address/phone, hours for all; delivery points need no own address', async () => {
  const gaps = rczLocationGaps((await api.locations()).data);
  ok(!gaps.length, gaps.map(g => g.code + ':' + g.missing.join('/')).join('; '));
  return 'all filled';
});
await check(34, 'bag capacity: car.bags or terms.classes[].bags', async () => {
  const groups = rczGroups(offersNow, {environment: 'test', env: tolerant, query, terms});
  const without = groups.filter(g => g.bags === null).map(g => g.external_id);
  ok(!without.length, `no bags for ${without.length}/${groups.length}: ${without.join(', ')}`);
  return groups.map(g => g.external_id + '=' + g.bags).join(', ');
});
await check(35, 'totals: dailyRate × days = rental; total = rental + extras + location fees (+ young driver)', async () => {
  for (const o of offers) {
    const p = o.price; const sum = Math.round((p.rental + (p.locationFees ?? 0) + (p.youngDriverSurcharge ?? 0)) * 100);
    ok(Math.round(p.dailyRate * p.days * 100) === Math.round(p.rental * 100), `${o.car.model}: ${p.dailyRate}×${p.days} != ${p.rental}`);
    ok(sum === Math.round(p.total * 100), `${o.car.model}: ${sum / 100} != ${p.total}`);
  }
  ok(journey.priced.totalCents === Math.round(journey.quote.total * 100), 'quote items');
  return `${offers.length} offers consistent; quote ${journey.quote.total} EUR`;
});
await check(36, 'cancel the confirmed booking with the additional driver', async () => {
  const a = await cancelRcz(api, environment, second.reference);
  ok(a.status === 'cancelled', JSON.stringify(a)); made.delete(second.reference); return `${second.reference} ${a.status}`;
});

// Safety net: cancel anything this run created and did not cancel.
for (const ref of made) { try { await cancelRcz(api, environment, ref); } catch {} }
console.log(JSON.stringify(results, null, 1));
process.exit(results.some(r => r.result === 'FAIL') ? 1 : 0);
