// LOCAL ONLY. Guided Rent a Car Zone journey with the owner's REAL Stripe TEST account
// (host started with RIDE24_LOCAL_STRIPE=real, Stripe CLI forwarding webhooks).
//
//   node tests/rentacarzone-local/stripe-real-journey.mjs confirm|refund|deadline [--simulate-payment]
//   env: LOCAL_HOST, LOCAL_ANON_KEY, LOCAL_DB_CONTAINER, RIDE24_INTERNAL_SECRET
//
// confirm:  fee paid on Stripe -> partner TEST booking -> confirmation* -> voucher -> customer cancels
//           (partner booking cancelled; fee refund stays manual: existing platform rule)
// refund:   fee paid -> partner refuses (sold_out*) -> automatic full Stripe TEST refund, once
// deadline: fee paid -> still pending after 24 h* -> one cancellation at the partner -> refund
// (* SIMULATED partner answer / elapsed time, reported.) Partner terms on offers are SIMULATED
// because the TEST API does not return them yet. Every T- booking is cancelled at the end.
// --simulate-payment: self-check against the Stripe simulator (no browser), never with real mode.
import {execFileSync} from 'node:child_process';

const [mode, flag] = process.argv.slice(2);
const SIMULATE = flag === '--simulate-payment';
const HOST = process.env.LOCAL_HOST, ANON = process.env.LOCAL_ANON_KEY, DB = process.env.LOCAL_DB_CONTAINER, INTERNAL = process.env.RIDE24_INTERNAL_SECRET;
if (!['confirm', 'refund', 'deadline'].includes(mode)) throw Error('mode: confirm | refund | deadline');
// The automatic pending deadline (cancellation + refund) runs with real Stripe only after the owner's separate consent.
if (mode === 'deadline' && !SIMULATE && !process.argv.includes('--pending-deadline-consent'))
  throw Error('deadline mode with real Stripe needs the owner consent: --pending-deadline-consent');
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(HOST ?? '') || !ANON || !/^supabase_db_[a-z0-9-]+$/.test(DB ?? '') || !INTERNAL) throw Error('local settings required');
const RCZ = '7fe075ea-60b1-44af-8f83-a18cd269e445';
const sql = q => execFileSync('docker', ['exec', '-i', DB, 'psql', '-U', 'postgres', '-d', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1'], {input: q, encoding: 'utf8'}).trim();
const one = q => sql(q).split('\n')[0] ?? '';
const ok = (c, m) => { if (!c) throw Error(m); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const http = async (path, body, headers = {}) => {
  const r = await fetch(HOST + path, {method: 'POST', headers: {'Content-Type': 'application/json', apikey: ANON, ...headers}, body: JSON.stringify(body ?? {})});
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {}
  return {status: r.status, json, text};
};
const sim = flags => http('/__sim/rcz', flags);
const fn = (name, body, token) => http('/functions/v1/' + name, body, {Authorization: 'Bearer ' + (token ?? ANON)});
const dispatch = id => http('/functions/v1/api-booking-dispatch', {booking_id: id}, {'x-internal-secret': INTERNAL});
const wf = id => one(`select state||'|'||coalesce(provider_reference,'-')||'|'||coalesce(last_error,'-')||'|'||coalesce(refund_id,'-')||'|'||coalesce(refund_status,'-') from public.api_booking_workflows where booking_id='${id}'`);
const step = (n, text) => console.log(`\n[${n}] ${text}`);

// Mode check: real Stripe only on a real-mode host, the simulator only with --simulate-payment.
const probe = await http('/__sim/stripe-event', {session_id: 'probe'});
const realHost = probe.status === 409 && /real Stripe TEST mode/.test(probe.text);
ok(SIMULATE ? !realHost : realHost, SIMULATE ? 'self-check needs the simulator host' : 'start the host in real Stripe TEST mode first (start-hosts.sh real)');

const login = await http('/auth/v1/token?grant_type=password', {email: 'rcz-client@example.invalid', password: 'local-only-password'});
ok(login.status === 200, 'login ' + login.status);
const token = login.json.access_token;
ok(Number(one(`select count(*) from public.car_classes where partner_id='${RCZ}' and active and is_api_managed`)) > 0, 'run payment-local.mjs once to seed the local vehicle classes');

await sim({agreedTerms: true, confirmBookings: false, soldOutNext: false, dropCreateResponses: 0, priceBumpEur: 0});
// Pick-up within 30 days: a paid booking further out needs a refund account to be cancelled (platform rule).
const offset = 21 + Math.floor(Math.random() * 8);
const day = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const start = day(offset), end = day(offset + 7);
step(1, `Wyszukiwanie ECN ${start} – ${end} (warunki partnera w ofertach: SYMULACJA)`);
const s = await fn('search-api', {pickupDate: start, returnDate: end, pickupTime: '10:00', returnTime: '10:00',
  pickupLocationId: '00000000-0000-4000-8000-0000000000e1', pickupLocation: 'Ercan Airport (ECN)'});
const car = (s.json?.cars ?? []).find(c => c.partners?.id === RCZ);
ok(car, 'no Rent a Car Zone offer: ' + s.text.slice(0, 200));
const base = {car_class_id: car.id, api_quote_id: car.api_quote_id, start_date: start, end_date: end, pickup_time: '10:00', return_time: '10:00',
  pickup_location: 'Ercan Airport (ECN)', return_location: 'Ercan Airport (ECN)', extras: [{id: 'CHILD_SEAT', quantity: 1}]};
const o = await fn('booking-options', base, token);
ok(o.status === 200, 'options ' + o.text.slice(0, 200));
const b = await fn('create-booking-request', {...base, api_quote_id: o.json.api_quote_id, pricing_version: 2, pricing_fingerprint: o.json.fingerprint,
  terms_accepted: true, rentacarzone_birth_date: '1990-01-01'}, token);
ok([200, 201].includes(b.status), 'booking ' + b.text.slice(0, 200));
const bookingId = b.json.booking_id ?? b.json.id ?? b.json.booking?.id;
console.log(`    ${car.example_model ?? car.model}; rezerwacja Ride24 ${bookingId}; opłata ${one(`select online_payment_pln from public.bookings where id='${bookingId}'`)} PLN`);

step(2, 'Sesja Stripe Checkout (tryb TEST)');
const c = await fn('create_checkout_session', {booking_id: bookingId, language: 'pl'}, token);
ok(c.status === 200, 'checkout ' + c.status + ' ' + c.text.slice(0, 200));
const payUrl = c.json?.url ?? c.json?.checkout_url ?? c.json?.session_url;
ok(typeof payUrl === 'string', 'no checkout url');
if (mode === 'refund') await sim({soldOutNext: true});
if (SIMULATE) {
  await http('/__sim/stripe-event', {session_id: one(`select stripe_session_id from public.bookings where id='${bookingId}'`)});
} else {
  ok(/^https:\/\/checkout\.stripe\.com\//.test(payUrl), 'not a Stripe Checkout URL');
  console.log(`\n    Otwórz w przeglądarce i zapłać kartą testową 4242 4242 4242 4242 (dowolna przyszła data, dowolny CVC):\n    ${payUrl}\n`);
  console.log('    Czekam na webhook Stripe (Stripe CLI) – maks. 15 min...');
}
let paid = false;
for (let i = 0; i < 300 && !paid; i++) { paid = one(`select (paid_at is not null)::text from public.api_booking_workflows where booking_id='${bookingId}'`) === 'true'; if (!paid) await sleep(3000); }
ok(paid, 'payment not recorded (webhook not delivered?)');
console.log('    Płatność zapisana: ' + wf(bookingId));

const ref = () => one(`select coalesce(provider_reference,'') from public.api_booking_workflows where booking_id='${bookingId}'`);
const cleanup = async () => { const r = ref(); if (r.startsWith('T-')) console.log('    Sprzątanie u partnera: ' + (await http('/__sim/rcz-cancel', {reference: r})).text); };
try {
  if (mode === 'confirm') {
    step(3, 'Potwierdzenie partnera (status "confirmed": SYMULACJA) i voucher');
    await sim({confirmBookings: true}); await dispatch(bookingId);
    console.log('    ' + wf(bookingId) + '; vouchery: ' + one(`select count(*) from public.vouchers where booking_id='${bookingId}'`));
    ok(wf(bookingId).startsWith('confirmed|T-'), 'not confirmed');
    step(4, 'Klient anuluje potwierdzoną rezerwację');
    const x = await fn('client-cancel-booking', {booking_id: bookingId}, token);
    await sim({confirmBookings: false});
    console.log(`    HTTP ${x.status}; zwrot opłaty: ${x.json?.refund_mode ?? '-'} (reguła platformy: ręczny)`);
    ok(x.status === 200, 'cancel ' + x.text.slice(0, 200));
    const partner = await http('/__sim/rcz-cancel', {reference: ref()});
    ok(partner.json?.status === 'cancelled' && partner.json?.already === true, 'partner ' + partner.text);
    console.log('    Partner: rezerwacja ' + ref() + ' anulowana (potwierdzone odczytem)');
  } else if (mode === 'refund') {
    for (let i = 0; i < 3; i++) await dispatch(bookingId);
    step(3, 'Partner odmówił (sold_out: SYMULACJA) – automatyczny zwrot');
    console.log('    ' + wf(bookingId));
    ok(/^refunded\|/.test(wf(bookingId)) && /\|re_[A-Za-z0-9]+\|succeeded$/.test(wf(bookingId)), 'refund not completed');
  } else {
    ok(wf(bookingId).startsWith('provider_pending|T-'), 'not pending: ' + wf(bookingId));
    step(3, 'Upływ 24 h (SYMULACJA czasu: paid_at cofnięte o 25 h w lokalnej bazie)');
    sql(`update public.api_booking_workflows set paid_at = now() - interval '25 hours' where booking_id='${bookingId}'`);
    for (let i = 0; i < 3; i++) await dispatch(bookingId);
    console.log('    ' + wf(bookingId));
    ok(/^refunded\|.*RCZ_CONFIRMATION_TIMEOUT\|re_[A-Za-z0-9]+\|succeeded$/.test(wf(bookingId)), 'deadline refund not completed');
  }
  console.log(`\nWYNIK: PASS (${mode}${SIMULATE ? ', Stripe SYMULACJA' : ', prawdziwy Stripe TEST'})`);
} finally { await cleanup(); }
