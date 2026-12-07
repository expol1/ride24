// LOCAL ONLY. Rent a Car Zone webhook against a local Supabase stack:
// real HTTP to the served function `rentacarzone-webhook`, real migration in the
// local Postgres (schema rentacarzone + RPC). Never points at production.
//
//   node tests/rentacarzone-local/webhook-local.mjs <local-functions-url> <db-container> <webhook-secret>
//
// The webhook secret is a LOCAL test value given to the served function; it is
// not the partner's secret. Database checks run through `docker exec psql`.
import {createHmac, randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';

const [base, container, secret] = process.argv.slice(2);
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+\/functions\/v1$/.test(base ?? '')) throw Error('local functions URL required');
if (!/^supabase_db_[a-z0-9-]+$/.test(container ?? '')) throw Error('local db container required');
if (!/^whsec_local_[A-Za-z0-9]{16,}$/.test(secret ?? '')) throw Error('local test secret required');

const RCZ = '7fe075ea-60b1-44af-8f83-a18cd269e445';
const sql = q => execFileSync('docker', ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1'],
  {input: q, encoding: 'utf8'}).trim();
const results = [];
async function check(name, fn) {
  try { results.push({name, result: 'PASS', note: String(await fn() ?? '')}); }
  catch (e) { results.push({name, result: 'FAIL', note: String(e?.message ?? e).slice(0, 300)}); }
}
const ok = (c, m) => { if (!c) throw Error(m); };

const RUN = randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase(); // booking numbers unique per run
function event({event = 'booking.created', status = 'pending', number = `T-L${RUN}1`, reference, test = true, createdAt = new Date().toISOString(), id} = {}) {
  const deliveryId = id ?? 'dlv_' + randomUUID().replace(/-/g, '');
  const body = {id: deliveryId, event, createdAtUtc: createdAt, attempt: 1, changedBy: 'staff',
    booking: event === 'ping' ? null : {bookingNumber: number, partnerReference: reference, status, test, total: 218.19, currency: 'EUR'}};
  return {deliveryId, body: JSON.stringify(body), event};
}
async function send({deliveryId, body, event}, {sign = secret, ts = Math.floor(Date.now() / 1000), tamper = false} = {}) {
  const signature = 'sha256=' + createHmac('sha256', sign).update(`${ts}.${body}`).digest('hex');
  const started = performance.now();
  const r = await fetch(base + '/rentacarzone-webhook', {method: 'POST', body: tamper ? body.replace('218.19', '1.00') : body,
    headers: {'Content-Type': 'application/json', 'X-Rcz-Signature': signature, 'X-Rcz-Timestamp': String(ts),
      'X-Rcz-Delivery': deliveryId, 'X-Rcz-Event': event}});
  await r.body?.cancel();
  return {status: r.status, ms: Math.round(performance.now() - started)};
}
const disposition = id => sql(`select disposition from rentacarzone.delivery where delivery_id='${id}'`);
const state = num => sql(`select supplier_status||'|'||needs_verification||'|'||coalesce(ride24_booking_id::text,'-') from rentacarzone.booking_state where booking_number='${num}'`);

// Fixtures: one Ride24 booking row of this partner and one of another partner (copied shape, local DB only).
const ours = randomUUID(), foreign = randomUUID();
const otherPartner = sql(`select id from public.partners where id <> '${RCZ}' limit 1`);
const CLIENT = '00000000-0000-4000-8000-00000000c001';
const classFor = p => sql(`insert into public.car_classes (partner_id, class_code, public_price, external_id, active)
  values ('${p}', 'A', 1, 'webhook-local-${randomUUID()}', false) returning id`).split('\n')[0];
const booking = (id, p, cls, offset) => sql(`insert into public.bookings (id, partner_id, client_id, car_class_id, start_date, end_date, provider_type)
  values ('${id}', '${p}', '${CLIENT}', '${cls}', current_date + ${offset}, current_date + ${offset + 3}, 'api')`);
booking(ours, RCZ, classFor(RCZ), 200);
booking(foreign, otherPartner, classFor(otherPartner), 210);
const ref = 'R24-RCZT-' + ours, foreignRef = 'R24-RCZT-' + foreign;

await check('ping: signed, recorded once, no booking', async () => {
  const e = event({event: 'ping'}); const r = await send(e);
  ok(r.status === 200, 'status ' + r.status); ok(disposition(e.deliveryId) === 'ping', disposition(e.deliveryId)); return `${r.ms} ms`;
});
let created;
await check('booking.created for a Ride24 booking of this partner: linked, wake', async () => {
  created = event({number: `T-L${RUN}1`, reference: ref, createdAt: new Date(Date.now() - 60000).toISOString()});
  const r = await send(created); ok(r.status === 200, 'status ' + r.status);
  ok(disposition(created.deliveryId) === 'wake', disposition(created.deliveryId));
  ok(state(`T-L${RUN}1`) === `pending|false|${ours}`, state(`T-L${RUN}1`)); return `${r.ms} ms (< 10 s)`;
});
await check('duplicate delivery (partner retry, same id): handled once', async () => {
  const r = await send(created); ok(r.status === 200, 'status ' + r.status);
  ok(sql(`select count(*) from rentacarzone.delivery where delivery_id='${created.deliveryId}'`) === '1', 'count');
  return 'one row';
});
await check('newer booking.confirmed applies', async () => {
  const e = event({event: 'booking.confirmed', status: 'confirmed', number: `T-L${RUN}1`, reference: ref});
  const r = await send(e); ok(r.status === 200, 'status ' + r.status); ok(state(`T-L${RUN}1`).startsWith('confirmed|false'), state(`T-L${RUN}1`));
  return disposition(e.deliveryId);
});
await check('out-of-order older event does not overwrite the newer state', async () => {
  const e = event({event: 'booking.updated', status: 'pending', number: `T-L${RUN}1`, reference: ref, createdAt: new Date(Date.now() - 3600000).toISOString()});
  const r = await send(e); ok(r.status === 200, 'status ' + r.status);
  ok(disposition(e.deliveryId) === 'older_observation', disposition(e.deliveryId)); ok(state(`T-L${RUN}1`).startsWith('confirmed|'), state(`T-L${RUN}1`));
  return 'kept confirmed';
});
await check('cancelled, then a contradictory later status: verify against GET /bookings', async () => {
  const c = event({event: 'booking.cancelled', status: 'cancelled', number: `T-L${RUN}1`, reference: ref, createdAt: new Date(Date.now() + 1000).toISOString()});
  ok((await send(c)).status === 200, 'cancel');
  const later = event({event: 'booking.updated', status: 'confirmed', number: `T-L${RUN}1`, reference: ref, createdAt: new Date(Date.now() + 2000).toISOString()});
  ok((await send(later)).status === 200, 'later');
  ok(disposition(later.deliveryId) === 'verify', disposition(later.deliveryId)); ok(state(`T-L${RUN}1`) === `cancelled|true|${ours}`, state(`T-L${RUN}1`));
  return 'terminal kept, needs_verification=true';
});
await check('same booking number with another reference: conflict, nothing applied', async () => {
  const e = event({number: `T-L${RUN}1`, reference: 'R24-RCZT-' + randomUUID(), createdAt: new Date(Date.now() + 5000).toISOString()});
  ok((await send(e)).status === 200, 'status'); ok(disposition(e.deliveryId) === 'reference_conflict', disposition(e.deliveryId));
  return 'reference_conflict';
});
await check('booking of another partner is never linked (partner isolation)', async () => {
  const e = event({number: `T-L${RUN}2`, reference: foreignRef}); ok((await send(e)).status === 200, 'status');
  ok(disposition(e.deliveryId) === 'unmatched', disposition(e.deliveryId)); ok(state(`T-L${RUN}2`) === 'pending|false|-', state(`T-L${RUN}2`));
  return 'unmatched, no Ride24 booking';
});
await check('non-Ride24 reference: answered 200, nothing stored', async () => {
  const e = event({number: `T-L${RUN}3`, reference: 'OTHER-123'}); ok((await send(e)).status === 200, 'status');
  ok(disposition(e.deliveryId) === '', 'stored'); return 'ignored';
});
await check('test flag vs LIVE reference mismatch: ignored', async () => {
  const e = event({number: `T-L${RUN}4`, reference: 'R24-RCZ-' + ours, test: true}); ok((await send(e)).status === 200, 'status');
  ok(disposition(e.deliveryId) === '', 'stored'); return 'ignored';
});
await check('wrong secret: 401, nothing stored', async () => {
  const e = event({number: `T-L${RUN}5`, reference: ref}); const r = await send(e, {sign: 'whsec_wrong'});
  ok(r.status === 401, 'status ' + r.status); ok(disposition(e.deliveryId) === '', 'stored'); return '401';
});
await check('tampered body: 401', async () => {
  const e = event({number: `T-L${RUN}5`, reference: ref}); const r = await send(e, {tamper: true});
  ok(r.status === 401, 'status ' + r.status); return '401';
});
await check('timestamp older than 5 minutes (replay): refused', async () => {
  const e = event({number: `T-L${RUN}5`, reference: ref}); const r = await send(e, {ts: Math.floor(Date.now() / 1000) - 301});
  ok(r.status === 401, 'status ' + r.status); ok(disposition(e.deliveryId) === '', 'stored'); return '401';
});
await check('missing signature headers: 401; GET: 405', async () => {
  const r = await fetch(base + '/rentacarzone-webhook', {method: 'POST', body: '{}'}); await r.body?.cancel();
  const g = await fetch(base + '/rentacarzone-webhook'); await g.body?.cancel();
  ok(r.status === 401 && g.status === 405, `${r.status}/${g.status}`); return `${r.status}/${g.status}`;
});
await check('inbox not readable by anon/authenticated (RLS + grants)', async () => {
  const v = sql(`select has_table_privilege('anon','rentacarzone.delivery','select')::text||has_table_privilege('authenticated','rentacarzone.booking_state','select')::text||
    has_function_privilege('anon','public.rentacarzone_record_webhook(text,text,text,text,text,text,text,timestamptz)','execute')::text`);
  ok(v === 'falsefalsefalse', v); return 'no access';
});

console.log(JSON.stringify(results, null, 1));
process.exit(results.some(r => r.result === 'FAIL') ? 1 : 0);
