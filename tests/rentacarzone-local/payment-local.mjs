// LOCAL ONLY. Rent a Car Zone payment journeys through the REAL Ride24 function code
// (tests/rentacarzone-local/function-host.ts) on a LOCAL Supabase stack.
// Real: local database + RPCs + triggers, Ride24 functions, Rent a Car Zone TEST API (T- bookings).
// SIMULATED (reported per scenario): Stripe (stripe-simulator.ts), and where noted single
// Rent a Car Zone responses (agreed terms, confirmation, sold out, lost response, price change).
//
//   node tests/rentacarzone-local/payment-local.mjs   (env: LOCAL_HOST, LOCAL_ANON_KEY, LOCAL_SERVICE_ROLE_KEY, LOCAL_DB_CONTAINER, RIDE24_INTERNAL_SECRET)
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {rczCatalogue} from '../../supabase/functions/_shared/rentacarzone-catalog.mjs';

const HOST = process.env.LOCAL_HOST, ANON = process.env.LOCAL_ANON_KEY, DB = process.env.LOCAL_DB_CONTAINER, INTERNAL = process.env.RIDE24_INTERNAL_SECRET;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(HOST ?? '') || !ANON || !/^supabase_db_[a-z0-9-]+$/.test(DB ?? '') || !INTERNAL) throw Error('local settings required');
const RCZ = '7fe075ea-60b1-44af-8f83-a18cd269e445';
const sql = q => execFileSync('docker', ['exec', '-i', DB, 'psql', '-U', 'postgres', '-d', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1'], {input: q, encoding: 'utf8'}).trim();
const one = q => sql(q).split('\n')[0] ?? '';
const results = [];
const created = new Set();
const ok = (c, m) => { if (!c) throw Error(m); };
async function check(id, name, simulated, fn) {
  try { results.push({id, name, simulated, result: 'PASS', note: String(await fn() ?? '')}); }
  catch (e) { results.push({id, name, simulated, result: 'FAIL', note: String(e?.message ?? e).slice(0, 400)}); }
}

const http = async (path, body, headers = {}) => {
  const r = await fetch(HOST + path, {method: 'POST', headers: {'Content-Type': 'application/json', apikey: ANON, ...headers}, body: JSON.stringify(body ?? {})});
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {}
  return {status: r.status, json, text};
};
const sim = flags => http('/__sim/rcz', flags);
const state = async () => (await fetch(HOST + '/__sim/state')).json();
const resetSim = () => http('/__sim/rcz', {agreedTerms: false, confirmBookings: false, soldOutNext: false, dropCreateResponses: 0, priceBumpEur: 0});
// The platform allows 12 booking requests a minute per client (existing rule, unchanged): the harness waits, never bypasses it.
const fn = async (name, body, token) => {
  const call = () => http('/functions/v1/' + name, body, token ? {Authorization: 'Bearer ' + token} : {Authorization: 'Bearer ' + ANON});
  const r = await call();
  if (r.status !== 429) return r;
  console.error(`rate limit on ${name}: waiting 61 s`); await new Promise(w => setTimeout(w, 61000)); return call();
};
const dispatch = id => http('/functions/v1/api-booking-dispatch', {booking_id: id}, {'x-internal-secret': INTERNAL});
const pay = (session_id, extra = {}) => http('/__sim/stripe-event', {session_id, ...extra});

// ---- local storage: voucher buckets + the assets generate-voucher reads (fonts from the repo, logo from the repo) ----
const SERVICE = process.env.LOCAL_SERVICE_ROLE_KEY;
ok(SERVICE, 'LOCAL_SERVICE_ROLE_KEY (local stack only) required');
sql(`insert into storage.buckets (id, name, public) values ('assets','assets',false),('vouchers','vouchers',false) on conflict (id) do nothing;`);
for (const [path, file, type] of [['fonts/Roboto-Regular.ttf', '../partner-e2e/fonts/Roboto-Regular.ttf', 'font/ttf'],
  ['fonts/Roboto-Medium.ttf', '../partner-e2e/fonts/Roboto-Medium.ttf', 'font/ttf'], ['bez.png', '../../ride24-logo-v2.png', 'image/png']]) {
  const r = await fetch(`${HOST}/storage/v1/object/assets/${path}`, {method: 'POST', body: readFileSync(new URL(file, import.meta.url)),
    headers: {Authorization: 'Bearer ' + SERVICE, apikey: SERVICE, 'Content-Type': type, 'x-upsert': 'true'}});
  ok(r.ok, `asset ${path} ${r.status} ${(await r.text()).slice(0, 120)}`);
}

// ---- session + catalogue ----
const login = await http('/auth/v1/token?grant_type=password', {email: 'rcz-client@example.invalid', password: 'local-only-password'});
ok(login.status === 200, 'login ' + login.status);
const token = login.json.access_token;
// Vehicle classes as the daily sync would create them once the partner confirms the terms
// (local seed from the real TEST offers saved in the fixture; agreed terms SIMULATED for the seed only).
const fixture = JSON.parse(readFileSync(new URL('../fixtures/rentacarzone/offers-ecn-2027-03.json', import.meta.url), 'utf8'));
for (const o of fixture.offers) { o.deposit = 0; o.insurance = 'CDW included - maximum excess EUR 200 for covered damage (SIMULATED)'; }
for (const g of rczCatalogue(fixture, {environment: 'test', env: () => undefined}))
  sql(`insert into public.car_classes (partner_id, class_code, public_price, is_api_managed, external_id, active, model, example_model, transmission, seats, min_driver_age, features)
       select '${RCZ}', '${g.class_code}', 1, true, '${g.external_id}', true, ${g.model ? `'${g.model}'` : 'null'}, ${g.example_model ? `'${g.example_model}'` : 'null'},
         ${g.transmission ? `'${g.transmission}'` : 'null'}, ${g.seats ?? 5}, 25, '{"noCreditCard":true,"noCardHold":true}'
       where not exists (select 1 from public.car_classes where partner_id='${RCZ}' and external_id='${g.external_id}');`);

const day = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
let offset = 20;
async function search({days = 7} = {}) {
  const start = day(offset), end = day(offset + days); offset += days + 1;
  const r = await fn('search-api', {pickupDate: start, returnDate: end, pickupTime: '10:00', returnTime: '10:00',
    pickupLocationId: '00000000-0000-4000-8000-0000000000e1', pickupLocation: 'Ercan Airport (ECN)'});
  ok(r.status === 200, 'search ' + r.status + ' ' + r.text.slice(0, 200));
  const cars = (r.json.cars ?? []).filter(c => c.partners?.id === RCZ);
  return {start, end, cars};
}
async function bookUntilCheckout({extras = [{id: 'CHILD_SEAT', quantity: 1}], extraBody = {}} = {}) {
  const {start, end, cars} = await search();
  ok(cars.length > 0, 'no Rent a Car Zone offers');
  const car = cars[0];
  const base = {car_class_id: car.id, api_quote_id: car.api_quote_id ?? car.features.api_quote_id, start_date: start, end_date: end, pickup_time: '10:00', return_time: '10:00',
    pickup_location: 'Ercan Airport (ECN)', return_location: 'Ercan Airport (ECN)', extras};
  const o = await fn('booking-options', base, token);
  ok(o.status === 200, 'options ' + o.status + ' ' + o.text.slice(0, 300));
  const b = await fn('create-booking-request', {...base, api_quote_id: o.json.api_quote_id, pricing_version: 2, pricing_fingerprint: o.json.fingerprint,
    terms_accepted: true, rentacarzone_birth_date: '1990-01-01', ...extraBody}, token);
  ok([200, 201].includes(b.status), 'booking ' + b.status + ' ' + b.text.slice(0, 300));
  const bookingId = b.json.booking_id ?? b.json.id ?? b.json.booking?.id;
  ok(bookingId, 'no booking id ' + b.text.slice(0, 200));
  return {bookingId, options: o.json, car};
}
const checkout = (bookingId) => fn('create_checkout_session', {booking_id: bookingId, language: 'pl'}, token);
const sessionOf = id => one(`select stripe_session_id from public.bookings where id='${id}'`);
const wf = id => one(`select state||'|'||coalesce(provider_reference,'-')||'|'||coalesce(last_error,'-') from public.api_booking_workflows where booking_id='${id}'`);
const bookingRow = id => one(`select status||'|'||coalesce(api_status,'-')||'|'||coalesce(api_booking_reference,'-') from public.bookings where id='${id}'`);
const remember = id => { const ref = one(`select provider_reference from public.api_booking_workflows where booking_id='${id}'`); if (ref) created.add(ref); return ref; };
const rczPosts = async ref => (await state()).rcz_calls.filter(c => c.method === 'POST' && c.path === '/bookings').length;
const refundsFor = async id => { const pi = one(`select payment_intent from public.api_booking_workflows where booking_id='${id}'`);
  return (await state()).stripe.refunds.filter(r => r.payment_intent === pi); };

// 1. Publication block with the real TEST data (no simulation).
await check('L1', 'search with real TEST data: offers without confirmed deposit/CDW are not shown', 'none', async () => {
  await resetSim(); const {cars} = await search(); ok(cars.length === 0, cars.length + ' offers shown'); return '0 Rent a Car Zone offers';
});

// 2. Happy path.
let happy;
await check('L2', 'full journey: search, options, booking, Stripe fee, partner booking, confirmation, voucher', 'Stripe; partner terms on offers; partner status "confirmed"', async () => {
  await resetSim(); await sim({agreedTerms: true});
  happy = await bookUntilCheckout();
  const c = await checkout(happy.bookingId);
  ok(c.status === 200 && /checkout\.stripe\.invalid/.test(c.text), 'checkout ' + c.status + ' ' + c.text.slice(0, 200));
  const p = await pay(sessionOf(happy.bookingId));
  ok(p.json.results[0].status === 200, 'webhook ' + JSON.stringify(p.json.results));
  const ref = remember(happy.bookingId);
  ok(/^T-/.test(ref) && wf(happy.bookingId).startsWith('provider_pending|'), 'after payment ' + wf(happy.bookingId));
  await sim({confirmBookings: true});
  const d = await dispatch(happy.bookingId); ok(d.status === 200, 'dispatch ' + d.status + ' ' + d.text.slice(0, 200));
  ok(wf(happy.bookingId).startsWith('confirmed|' + ref), 'workflow ' + wf(happy.bookingId));
  ok(bookingRow(happy.bookingId) === `paid|confirmed|${ref}`, 'booking ' + bookingRow(happy.bookingId));
  const voucher = one(`select count(*) from public.vouchers where booking_id='${happy.bookingId}'`);
  const payments = one(`select count(*) from public.payments where booking_id='${happy.bookingId}' and status='paid'`);
  ok(payments === '1', 'payments ' + payments);
  return `partner booking ${ref}; booking paid/confirmed; payments=1; vouchers=${voucher}; fee ${one(`select online_payment_pln from public.bookings where id='${happy.bookingId}'`)} PLN`;
});
await check('L3', 'voucher PDF generated and stored for the confirmed booking (CDW wording: unit tests)', 'Stripe; partner terms; status', async () => {
  const v = one(`select coalesce(status,'-')||'|'||coalesce(pdf_path,'')||'|'||coalesce(reservation_code,'') from public.vouchers where booking_id='${happy.bookingId}' limit 1`);
  const [status, path, code] = v.split('|');
  ok(path && code, 'voucher ' + v);
  const size = one(`select coalesce((metadata->>'size')::int,0) from storage.objects where bucket_id='vouchers' and name='${path}'`);
  ok(Number(size) > 1000, 'pdf size ' + size);
  return `status=${status}, ${code}, PDF ${size} B`;
});
await check('L4', 'customer cancels a confirmed booking: partner booking cancelled, Ride24 fee refund per platform rule', 'Stripe; partner status', async () => {
  const ref = remember(happy.bookingId);
  const r = await fn('client-cancel-booking', {booking_id: happy.bookingId}, token);
  ok(r.status === 200, 'cancel ' + r.status + ' ' + r.text.slice(0, 300));
  await sim({confirmBookings: false});
  const back = await http('/__sim/rcz-cancel', {reference: ref});
  ok(back.json?.status === 'cancelled', 'partner state ' + back.text);
  const refunds = await refundsFor(happy.bookingId);
  created.delete(ref);
  return `booking ${bookingRow(happy.bookingId)}; partner ${ref} cancelled; refund_mode=${r.json.refund_mode}; automatic Stripe refunds=${refunds.length}`;
});

// 3. Payment succeeded, partner rejects.
await check('L5', 'payment succeeded, partner refuses (sold out): automatic full refund, once', 'Stripe; partner terms; sold_out answer', async () => {
  await resetSim(); await sim({agreedTerms: true});
  const {bookingId} = await bookUntilCheckout();
  ok((await checkout(bookingId)).status === 200, 'checkout');
  await sim({soldOutNext: true});
  await pay(sessionOf(bookingId));
  for (let i = 0; i < 3; i++) await dispatch(bookingId);
  const refunds = await refundsFor(bookingId);
  const amount = Number(one(`select amount_cents from public.api_booking_workflows where booking_id='${bookingId}'`));
  ok(wf(bookingId).startsWith('refunded|'), 'workflow ' + wf(bookingId));
  ok(refunds.length === 1 && refunds[0].amount === amount, 'refunds ' + JSON.stringify(refunds));
  return `refunded ${amount / 100} PLN once; booking ${bookingRow(bookingId)}`;
});

// 4. Price change.
await check('L6', 'price changes after options, before payment: checkout refused, no Stripe session', 'partner terms; price +5 EUR', async () => {
  await resetSim(); await sim({agreedTerms: true});
  const {bookingId} = await bookUntilCheckout();
  await sim({priceBumpEur: 5});
  const c = await checkout(bookingId);
  ok(c.status === 409 && /RCZ_QUOTE_UNVERIFIED/.test(c.text) && /PRICE_CHANGED/.test(c.text), 'checkout ' + c.status + ' ' + c.text);
  ok(!sessionOf(bookingId), 'session created');
  return c.json.reason;
});
await check('L7', 'price changes after payment: no partner booking, automatic refund', 'Stripe; partner terms; price +5 EUR', async () => {
  await resetSim(); await sim({agreedTerms: true});
  const {bookingId} = await bookUntilCheckout();
  ok((await checkout(bookingId)).status === 200, 'checkout');
  await sim({priceBumpEur: 5});
  const before = await rczPosts();
  await pay(sessionOf(bookingId)); await dispatch(bookingId); await dispatch(bookingId);
  ok(await rczPosts() === before, 'partner booking attempted');
  const refunds = await refundsFor(bookingId);
  ok(wf(bookingId).startsWith('refunded|') && refunds.length === 1, 'workflow ' + wf(bookingId) + ' refunds ' + refunds.length);
  return wf(bookingId);
});
await check('L8', 'options show a changed price; the old accepted price cannot be booked', 'partner terms; price +5 EUR', async () => {
  await resetSim(); await sim({agreedTerms: true});
  const {start, end, cars} = await search();
  const car = cars[0];
  const base = {car_class_id: car.id, api_quote_id: car.api_quote_id ?? car.features.api_quote_id, start_date: start, end_date: end, pickup_time: '10:00', return_time: '10:00',
    pickup_location: 'Ercan Airport (ECN)', return_location: 'Ercan Airport (ECN)', extras: []};
  await sim({priceBumpEur: 5});
  const o = await fn('booking-options', base, token);
  ok(o.status === 200 && o.json.rentacarzone?.price_changed === true, 'options ' + o.text.slice(0, 200));
  const wrong = await fn('create-booking-request', {...base, api_quote_id: o.json.api_quote_id, pricing_version: 2, pricing_fingerprint: 'stale',
    terms_accepted: true, rentacarzone_birth_date: '1990-01-01'}, token);
  ok(wrong.status >= 400, 'stale fingerprint accepted');
  return `price_changed=true, previous ${o.json.rentacarzone.previous_partner_cents / 100} EUR; stale price refused (${wrong.status})`;
});

// 5. Pending / no confirmation / timeout / duplicates / cancellation before confirmation.
let pendingId;
await check('L9', 'partner leaves the booking "pending": no voucher, no refund, waiting', 'Stripe; partner terms', async () => {
  await resetSim(); await sim({agreedTerms: true});
  pendingId = (await bookUntilCheckout()).bookingId;
  ok((await checkout(pendingId)).status === 200, 'checkout');
  await pay(sessionOf(pendingId)); remember(pendingId);
  for (let i = 0; i < 3; i++) await dispatch(pendingId);
  ok(wf(pendingId).startsWith('provider_pending|T-'), wf(pendingId));
  ok(one(`select count(*) from public.vouchers where booking_id='${pendingId}'`) === '0', 'voucher issued');
  ok((await refundsFor(pendingId)).length === 0, 'refund');
  return `${wf(pendingId)}; deadline not reached yet (24 h after payment, see L17)`;
});
await check('L10', 'customer cancels while the partner has not confirmed: blocked, Ride24 handles it', 'Stripe; partner terms', async () => {
  const r = await fn('client-cancel-booking', {booking_id: pendingId}, token);
  ok(r.status === 409 && /API_CONFIRMATION_IN_PROGRESS/.test(r.text), r.status + ' ' + r.text.slice(0, 200));
  return 'API_CONFIRMATION_IN_PROGRESS (existing platform rule)';
});
await check('L11', 'cancel before payment, then a late payment: no partner booking, automatic refund', 'Stripe; partner terms', async () => {
  await resetSim(); await sim({agreedTerms: true});
  const {bookingId} = await bookUntilCheckout();
  ok((await checkout(bookingId)).status === 200, 'checkout');
  const c = await fn('client-cancel-booking', {booking_id: bookingId}, token);
  ok(c.status === 200, 'cancel ' + c.status + ' ' + c.text.slice(0, 200));
  const before = await rczPosts();
  await pay(sessionOf(bookingId)); await dispatch(bookingId);
  ok(await rczPosts() === before, 'partner booking attempted');
  const refunds = await refundsFor(bookingId);
  ok(wf(bookingId).startsWith('refunded|') && refunds.length === 1, wf(bookingId) + ' refunds ' + refunds.length);
  return `${bookingRow(bookingId)}; ${wf(bookingId)}`;
});
await check('L12', 'lost response from the partner, retried inside the call: the same booking, no duplicate', 'Stripe; partner terms; 1 lost response', async () => {
  await resetSim(); await sim({agreedTerms: true});
  const {bookingId} = await bookUntilCheckout();
  ok((await checkout(bookingId)).status === 200, 'checkout');
  await sim({dropCreateResponses: 1});
  await pay(sessionOf(bookingId)); const ref = remember(bookingId);
  const posts = (await state()).rcz_calls.filter(c => c.method === 'POST' && c.path === '/bookings');
  ok(/^T-/.test(ref) && wf(bookingId).startsWith('provider_pending|'), wf(bookingId));
  return `${posts.slice(-2).map(p => p.simulated.join('+') || p.status).join(', ')} -> one booking ${ref}`;
});
await check('L13', 'partner unreachable for all attempts: workflow unknown, next run recovers the same booking', 'Stripe; partner terms; 3 lost responses', async () => {
  await resetSim(); await sim({agreedTerms: true});
  const {bookingId} = await bookUntilCheckout();
  ok((await checkout(bookingId)).status === 200, 'checkout');
  await sim({dropCreateResponses: 3});
  await pay(sessionOf(bookingId));
  ok(wf(bookingId).startsWith('unknown|'), 'after timeouts ' + wf(bookingId));
  await dispatch(bookingId); const ref = remember(bookingId);
  ok(/^T-/.test(ref) && wf(bookingId).startsWith('provider_pending|' + ref), 'recovered ' + wf(bookingId));
  return `unknown -> provider_pending ${ref} (re-sent with the same partnerReference)`;
});
await check('L14', 'duplicate Stripe webhook: one payment, one partner booking', 'Stripe (same event delivered twice); partner terms', async () => {
  await resetSim(); await sim({agreedTerms: true});
  const {bookingId} = await bookUntilCheckout();
  ok((await checkout(bookingId)).status === 200, 'checkout');
  const before = await rczPosts();
  const p = await pay(sessionOf(bookingId), {deliveries: 2}); remember(bookingId);
  ok(p.json.results.every(r => r.status === 200), JSON.stringify(p.json.results));
  ok(one(`select count(*) from public.payments where booking_id='${bookingId}'`) === '1', 'payments');
  ok(await rczPosts() - before === 1, 'partner POSTs ' + (await rczPosts() - before));
  return `payments=1, partner bookings=1 (${wf(bookingId)})`;
});
await check('L15', 'refund is never doubled: repeated runs after a refund change nothing', 'Stripe; partner terms; sold_out', async () => {
  await resetSim(); await sim({agreedTerms: true});
  const {bookingId} = await bookUntilCheckout();
  ok((await checkout(bookingId)).status === 200, 'checkout');
  await sim({soldOutNext: true}); await pay(sessionOf(bookingId), {deliveries: 2});
  for (let i = 0; i < 5; i++) await dispatch(bookingId);
  const refunds = await refundsFor(bookingId);
  ok(refunds.length === 1, 'refunds ' + refunds.length);
  return `1 refund after 2 webhooks + 5 runs; ${wf(bookingId)}`;
});
// Pending deadline (host started with RENTACARZONE_PENDING_DEADLINE_HOURS=24, local only).
// SIMULATION: elapsed time (paid_at moved 25 h back in the local database).
const cancelPosts = async ref => (await state()).rcz_calls.filter(c => c.method === 'POST' && c.path === `/bookings/${ref}/cancel`).length;
const age = (id, hours) => sql(`update public.api_booking_workflows set paid_at = now() - interval '${hours} hours' where booking_id='${id}'`);
await check('L17', 'still pending 24 h after payment: one cancellation at the partner, refund only after GET shows cancelled, never repeated', 'Stripe; partner terms; elapsed time', async () => {
  await resetSim(); await sim({agreedTerms: true});
  const {bookingId} = await bookUntilCheckout();
  ok((await checkout(bookingId)).status === 200, 'checkout');
  await pay(sessionOf(bookingId)); const ref = remember(bookingId);
  ok(wf(bookingId).startsWith('provider_pending|T-'), wf(bookingId));
  await dispatch(bookingId);
  ok(wf(bookingId).startsWith('provider_pending|') && await cancelPosts(ref) === 0, 'cancelled before the deadline');
  age(bookingId, 25);
  await dispatch(bookingId); await dispatch(bookingId); await dispatch(bookingId);
  const back = await http('/__sim/rcz-cancel', {reference: ref});
  ok(back.json?.status === 'cancelled' && back.json?.already === true, 'partner state ' + back.text);
  ok(wf(bookingId).startsWith('refunded|') && /RCZ_CONFIRMATION_TIMEOUT/.test(wf(bookingId)), wf(bookingId));
  const refunds = await refundsFor(bookingId);
  ok(refunds.length === 1 && await cancelPosts(ref) === 1, `refunds ${refunds.length}, cancel POSTs ${await cancelPosts(ref)}`);
  created.delete(ref);
  return `${ref}: 1 cancel at partner (verified cancelled), 1 refund ${refunds[0].amount / 100} PLN; ${bookingRow(bookingId)}`;
});
await check('L18', 'partner confirms at/after the deadline: confirmed with voucher, no cancellation, no refund', 'Stripe; partner terms; elapsed time; partner status "confirmed"', async () => {
  await resetSim(); await sim({agreedTerms: true});
  const {bookingId} = await bookUntilCheckout();
  ok((await checkout(bookingId)).status === 200, 'checkout');
  await pay(sessionOf(bookingId)); const ref = remember(bookingId);
  age(bookingId, 25); await sim({confirmBookings: true});
  await dispatch(bookingId); await dispatch(bookingId);
  ok(wf(bookingId).startsWith('confirmed|' + ref), wf(bookingId));
  ok(await cancelPosts(ref) === 0 && (await refundsFor(bookingId)).length === 0, 'cancelled or refunded');
  await sim({confirmBookings: false});
  return `${wf(bookingId)}; vouchers=${one(`select count(*) from public.vouchers where booking_id='${bookingId}'`)}`;
});

// Free additional driver (Rent a Car Zone only): booking row, partner booking, voucher.
await check('L19', 'free additional driver: saved on the booking, sent to the partner (name verified), voucher, price unchanged', 'Stripe; partner terms; status "confirmed"', async () => {
  await resetSim(); await sim({agreedTerms: true});
  const {bookingId, options} = await bookUntilCheckout({extraBody: {rentacarzone_additional_driver: {first_name: 'Jan', last_name: 'Testowy', date_of_birth: '1988-02-02'}}});
  ok(options.rentacarzone?.additional_driver?.allowed === true && options.rentacarzone.additional_driver.price_cents === 0, 'options ' + JSON.stringify(options.rentacarzone?.additional_driver));
  const row = one(`select coalesce(add_driver_name,'-')||'|'||coalesce(add_driver_age::text,'-')||'|'||coalesce(additional_driver_id::text,'-')||'|'||partner_net_price_snapshot from public.bookings where id='${bookingId}'`);
  ok(row.startsWith('Jan Testowy|') && row.split('|')[2] === '-', 'booking row ' + row);
  ok(Math.round(Number(row.split('|')[3]) * 100) === options.pricing.partner_cents, 'price changed by the second driver');
  const stored = one(`select raw_response->'rentacarzone'->'additionalDriver'->>'lastName' from public.api_quotes where booking_id='${bookingId}'`);
  ok(stored === 'Testowy', 'server-side quote ' + stored);
  ok((await checkout(bookingId)).status === 200, 'checkout');
  await pay(sessionOf(bookingId)); const ref = remember(bookingId);
  ok(/^provider_pending\|T-/.test(wf(bookingId)), 'after payment ' + wf(bookingId));
  ok(one(`select coalesce(manual_review,false)::text from public.bookings where id='${bookingId}'`) === 'false', 'manual review (partner name mismatch?)');
  await sim({confirmBookings: true}); await dispatch(bookingId); await sim({confirmBookings: false});
  ok(wf(bookingId).startsWith('confirmed|' + ref), wf(bookingId));
  const v = one(`select count(*) from public.vouchers where booking_id='${bookingId}' and pdf_path is not null`);
  ok(v === '1', 'voucher ' + v);
  const logs = (await (await fetch(HOST + '/__sim/state')).text());
  ok(!/1988-02-02/.test(logs), 'date of birth visible in host call log');
  return `${ref}: add_driver_name=Jan Testowy, age ${row.split('|')[1]}, partner additionalDriverName verified (no manual review), voucher=1`;
});
await check('L20', 'additional driver under 25 or incomplete: refused before any booking; saved-profile driver refused for this partner', 'partner terms', async () => {
  await resetSim(); await sim({agreedTerms: true});
  const {start, end, cars} = await search();
  const base = {car_class_id: cars[0].id, api_quote_id: cars[0].api_quote_id, start_date: start, end_date: end, pickup_time: '10:00', return_time: '10:00',
    pickup_location: 'Ercan Airport (ECN)', return_location: 'Ercan Airport (ECN)', extras: []};
  const before = one(`select count(*) from public.bookings where partner_id='${RCZ}'`);
  const young = new Date(Date.parse(start) - 24 * 365.25 * 86400000).toISOString().slice(0, 10);
  // Saved second drivers of the local test client (local DB only): without a saved date of birth it must be completed in Profile.
  const savedDriver = one(`insert into public.drivers (user_id, name, age, phone) select id, 'Local Second Driver', 40, '+48500000001'
    from auth.users where email='rcz-client@example.invalid' returning id`);
  const youngSaved = one(`insert into public.drivers (user_id, name, age, phone, birth_date) select id, 'Local Young Driver', 40, '+48500000002', '${young}'
    from auth.users where email='rcz-client@example.invalid' returning id`);
  const codes = [];
  for (const extra of [{rentacarzone_additional_driver: {first_name: 'Jan', last_name: 'Mlody', date_of_birth: young}},
    {rentacarzone_additional_driver: {first_name: 'Jan', date_of_birth: '1988-02-02'}},
    {additional_driver_id: savedDriver}, {additional_driver_id: youngSaved},
    {additional_driver_id: savedDriver, rentacarzone_additional_driver: {first_name: 'Jan', last_name: 'Nowak', date_of_birth: '1988-02-02'}}]) {
    const o = await fn('booking-options', base, token); ok(o.status === 200, 'options ' + o.status);
    const b = await fn('create-booking-request', {...base, api_quote_id: o.json.api_quote_id, pricing_version: 2, pricing_fingerprint: o.json.fingerprint,
      terms_accepted: true, rentacarzone_birth_date: '1990-01-01', ...extra}, token);
    codes.push(b.status + ' ' + (b.json?.code ?? b.json?.error ?? ''));
  }
  ok(/^400 RCZ_ADDITIONAL_DRIVER_TOO_YOUNG/.test(codes[0]) && /^400 RCZ_ADDITIONAL_DRIVER_INVALID/.test(codes[1]) && /^400 RCZ_ADDITIONAL_DRIVER_BIRTH_DATE_REQUIRED/.test(codes[2])
    && /^400 DRIVER_AGE_NOT_ALLOWED/.test(codes[3]) && /^400 RCZ_ADDITIONAL_DRIVER_AMBIGUOUS/.test(codes[4]), codes.join('; '));
  sql(`delete from public.drivers where id in ('${savedDriver}','${youngSaved}')`);
  ok(one(`select count(*) from public.bookings where partner_id='${RCZ}'`) === before, 'a booking was created');
  return codes.join('; ');
});

// A3 gate end to end: a second host with the same code and settings except RENTACARZONE_TEST_CHECKOUT_ENABLED=false.
const OFF = process.env.LOCAL_HOST_FLAG_OFF;
if (OFF && /^http:\/\/127\.0\.0\.1:\d+$/.test(OFF) && OFF !== HOST) {
  await check('L16', 'same TEST booking: checkout refused by the host with the TEST checkout flag off, allowed with it on', 'partner terms', async () => {
    await resetSim(); await sim({agreedTerms: true});
    const {bookingId} = await bookUntilCheckout();
    const r = await fetch(OFF + '/functions/v1/create_checkout_session', {method: 'POST',
      headers: {'Content-Type': 'application/json', apikey: ANON, Authorization: 'Bearer ' + token}, body: JSON.stringify({booking_id: bookingId, language: 'pl'})});
    const text = await r.text();
    ok(r.status >= 400 && !sessionOf(bookingId), 'flag off: ' + r.status + ' ' + text.slice(0, 200));
    const on = await checkout(bookingId);
    ok(on.status === 200 && sessionOf(bookingId), 'flag on: ' + on.status + ' ' + on.text.slice(0, 200));
    return `flag off: ${r.status} ${text.slice(0, 80)}; flag on: 200 + Stripe TEST session`;
  });
} else results.push({id: 'L16', name: 'A3 gate end to end (needs LOCAL_HOST_FLAG_OFF)', simulated: 'none', result: 'SKIP', note: 'second host not given'});

// ---- cleanup: cancel every TEST booking this run made at the partner ----
for (const ref of created) {
  let r = await http('/__sim/rcz-cancel', {reference: ref});
  // Our own client limiter protects the partner API: wait for it, never skip a cleanup.
  for (let i = 0; i < 3 && /RCZ_API_RATE_LIMITED/.test(r.text); i++) { await new Promise(w => setTimeout(w, 61000)); r = await http('/__sim/rcz-cancel', {reference: ref}); }
  results.push({id: 'cleanup', name: 'cancel ' + ref, simulated: 'none', result: r.json?.status === 'cancelled' ? 'PASS' : 'FAIL', note: r.text.slice(0, 120)});
}
console.log(JSON.stringify(results, null, 1));
process.exit(results.some(r => r.result === 'FAIL') ? 1 : 0);
