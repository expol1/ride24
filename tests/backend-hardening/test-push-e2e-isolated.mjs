// Isolated end-to-end test of Ride24 push notifications.
//
//   booking change (SQL) -> production queueing triggers -> new dispatch trigger
//   -> pg_net (simulated queue) -> REAL client-push / partner-push handlers
//   -> supabase-js (adapter over the same PGlite DB) -> FCM (mock, no network)
//
// Nothing leaves the process: no Supabase project, no Firebase, no real token.
// The database runs the production definitions of the unchanged triggers
// (fixtures/push-production-20261202.sql), the 2026-12-01 cancellation
// migration and the new migration under test.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { generateKeyPairSync, webcrypto, randomUUID } from 'node:crypto';
import ts from 'typescript';
import * as notice from '../../supabase/functions/_shared/client-cancellation-notice.mjs';
import * as pushDelivery from '../../supabase/functions/_shared/push-delivery.mjs';
import * as pushTracking from '../../supabase/functions/_shared/push-tracking.mjs';
const { PGlite } = await import(process.env.PGLITE_MODULE || '@electric-sql/pglite');

const SECRET = 'e2e-push-secret';
const SERVICE_KEY = 'e2e-service-role';
const root = new URL('../../', import.meta.url);
const read = (p) => readFile(new URL(p, root), 'utf8');

const BASE = `
create role anon; create role authenticated; create role service_role;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create schema vault;
create table vault.decrypted_secrets(name text primary key, decrypted_secret text);
insert into vault.decrypted_secrets values ('client_push_secret', '${SECRET}');
create schema net;
create table net.requests(id bigserial primary key, url text, headers jsonb, body jsonb, processed boolean not null default false, response_status int);
create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 5000)
  returns bigint language sql as $$ insert into net.requests(url, headers, body) values (url, headers, body) returning id $$;
create schema cron;
create table cron.job(jobid bigserial primary key, jobname text unique, schedule text, command text, active boolean default true);
create function cron.schedule(job_name text, schedule text, command text) returns bigint language sql
  as $$ insert into cron.job(jobname, schedule, command) values (job_name, schedule, command) returning jobid $$;
create function cron.unschedule(job_name text) returns boolean language sql as $$ delete from cron.job where jobname = job_name returning true $$;

create table public.profiles(id uuid primary key, email text);
create table public.partners(id uuid primary key, user_id uuid, provider_type text, created_at timestamptz default now(), api_enabled boolean default false);
create table public.api_booking_workflows(booking_id uuid primary key, state text, paid_at timestamptz, provider_reference text, prepared_quote jsonb);
create table public.vouchers(id uuid primary key default gen_random_uuid(), booking_id uuid, status text, pdf_path text, reservation_code text);
create table public.bookings(id uuid primary key default gen_random_uuid(), client_id uuid, partner_id uuid, status text,
  provider_type text default 'local', api_status text, api_booking_reference text, manual_review boolean default false,
  cancelled_at timestamptz, reservation_code text, payment_deadline timestamptz, expires_at timestamptz,
  online_payment_pln numeric, client_email text, pickup_location text, partner_response_deadline timestamptz, refund_status text,
  created_at timestamptz not null default now());
create table public.email_logs(id uuid primary key default gen_random_uuid(), booking_id uuid, email text, type text, status text);
create unique index email_logs_booking_type_uidx on public.email_logs(booking_id, type);
create table public.client_app_notifications(id uuid primary key default gen_random_uuid(), client_id uuid not null, booking_id uuid,
  type text not null, created_at timestamptz not null default now(),
  constraint client_app_notifications_type_check check (type = any (array['payment_required','booking_rejected','booking_confirmed'])));
create unique index client_app_notifications_booking_type_unique on public.client_app_notifications(client_id, booking_id, type) where booking_id is not null;
create table public.partner_app_notifications(id uuid primary key default gen_random_uuid(), partner_id uuid, booking_id uuid,
  type text, created_at timestamptz default now(), read_at timestamptz);
create unique index partner_app_notifications_partner_booking_type_unique on public.partner_app_notifications(partner_id, booking_id, type) where booking_id is not null;
create table public.client_app_devices(id uuid primary key default gen_random_uuid(), user_id uuid not null, fcm_token text not null unique,
  locale text not null default 'pl', platform text not null default 'android', payment_enabled boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create table public.partner_app_devices(id uuid primary key default gen_random_uuid(), partner_id uuid not null, user_id uuid not null,
  fcm_token text not null unique, locale text not null default 'pl', platform text not null default 'android',
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());
`;

// ---- minimal supabase-js over PGlite (only what the push handlers use) ----
function adapter(db) {
  const qi = (c) => '"' + String(c).trim().replace(/"/g, '') + '"';
  const iso = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]));
  return {
    from(table) {
      const st = { op: 'select', cols: '*', where: [], params: [], order: '', limit: '' };
      const b = {
        select(cols = '*') { st.cols = cols === '*' ? '*' : cols.split(',').map((c) => c.trim()).filter(Boolean).map(qi).join(','); return b; },
        eq(c, v) { st.params.push(v === null ? null : String(v)); st.where.push(`${qi(c)}::text = $${st.params.length}::text`); return b; },
        not(c, op, v) { assert.equal(op, 'is'); assert.equal(v, null); st.where.push(`${qi(c)} is not null`); return b; },
        in(c, vals) { st.params.push(vals.map(String)); st.where.push(`${qi(c)}::text = any($${st.params.length}::text[])`); return b; },
        order(c, o = {}) { st.order = ` order by ${qi(c)} ${o.ascending === false ? 'desc' : 'asc'}`; return b; },
        limit(n) { st.limit = ` limit ${Number(n)}`; return b; },
        delete() { st.op = 'delete'; return b; },
        async run() {
          const w = st.where.length ? ` where ${st.where.join(' and ')}` : '';
          const sql = st.op === 'delete'
            ? `delete from public.${qi(table)}${w}`
            : `select ${st.cols} from public.${qi(table)}${w}${st.order}${st.limit}`;
          try { const r = await db.query(sql, st.params); return { data: r.rows.map(iso), error: null }; }
          catch (error) { return { data: null, error }; }
        },
        async maybeSingle() { const r = await b.run(); return r.error ? r : { data: r.data[0] ?? null, error: null }; },
        then(res, rej) { return b.run().then(res, rej); },
      };
      return b;
    },
    async rpc(name, args) {
      const keys = Object.keys(args);
      try {
        const r = await db.query(`select public.${qi(name)}(${keys.map((k, i) => `${k} := $${i + 1}`).join(', ')}) as r`, keys.map((k) => args[k]));
        return { data: r.rows[0]?.r ?? null, error: null };
      } catch (error) { return { data: null, error }; }
    },
  };
}

// ---- FCM mock ---------------------------------------------------------------
function fcmMock() {
  const sent = []; const attempts = []; const failures = new Map();
  const fetchImpl = async (url, init) => {
    const u = String(url);
    if (u.includes('oauth2.googleapis.com')) return Response.json({ access_token: 'mock-access', expires_in: 3600 });
    assert.match(u, /^https:\/\/fcm\.googleapis\.com\/v1\/projects\/ride24-test-(client|partner)\/messages:send$/);
    const { message } = JSON.parse(init.body);
    attempts.push(message);
    const f = failures.get(message.token);
    if (f) { const r = typeof f === 'function' ? f(init) : f; if (r) return Response.json(r.body, { status: r.status }); }
    sent.push({ app: u.includes('ride24-test-partner') ? 'partner' : 'client', message });
    return Response.json({ name: `projects/x/messages/${sent.length}` });
  };
  return { sent, attempts, failures, fetchImpl };
}

async function loadHandler(rel, env, admin, fetchImpl) {
  const src = await read(rel);
  const code = ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  let handler;
  const quiet = process.env.PUSH_E2E_DEBUG ? console : { ...console, error: () => {}, warn: () => {} };
  vm.runInNewContext(code, {
    exports: {}, console: quiet, URL, URLSearchParams, TextEncoder, atob, btoa, Uint8Array, JSON, Promise, Date, setTimeout, AbortSignal,
    crypto: webcrypto, Request, Response, Headers,
    Deno: { env: { get: (k) => env[k] }, serve: (h) => { handler = h; } },
    fetch: fetchImpl,
    require: (n) => n.includes('supabase-js') ? { createClient: () => admin }
      : n.includes('client-cancellation-notice') ? notice
      : n.includes('push-delivery') ? pushDelivery
      : n.includes('push-tracking') ? pushTracking
      : (() => { throw new Error(`unexpected import ${n}`); })(),
  });
  assert.ok(handler, `${rel} registered no handler`);
  return handler;
}

async function system({ partnerTypes = '', confirmedScope = '', testAllowlist = '', statusTestPartners = '' } = {}) {
  const db = new PGlite();
  await db.exec(BASE);
  await db.exec(await read('tests/backend-hardening/fixtures/push-production-20261202.sql'));
  await db.exec(await read('supabase/migrations/20261201073000_kayfleet_voucher_confirmation_push.sql'));
  await db.exec(await read('supabase/migrations/20261201090000_client_cancellation_notifications.sql'));
  await db.exec(await read('supabase/migrations/20261202160000_push_delivery_reliability.sql'));
  await db.exec(await read('supabase/migrations/20261202200000_booking_confirmed_all_partners.sql'));
  await db.exec(await read('supabase/migrations/20261205090000_partner_response_reminders.sql'));
  // The cutoff is the migration time (= now here); move it back so recovery
  // of notifications created "after rollout" is exercised.
  await db.exec(`create or replace function public.ride24_push_rollout_at() returns timestamptz language sql stable as $$ select now() - interval '1 day' $$;`);

  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const env = {
    SUPABASE_URL: 'https://isolated.invalid', SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY, CLIENT_PUSH_SECRET: SECRET,
    FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ project_id: 'ride24-test-client', client_email: 'c@test.invalid', private_key: pem }),
    FIREBASE_PROJECT_ID: 'ride24-test-partner', FIREBASE_CLIENT_EMAIL: 'p@test.invalid', FIREBASE_PRIVATE_KEY: pem,
    PARTNER_PUSH_STATUS_TYPES: partnerTypes,
    CLIENT_CONFIRMED_SCOPE: confirmedScope, PUSH_TEST_ALLOWLIST: testAllowlist,
    PARTNER_PUSH_STATUS_TEST_PARTNERS: statusTestPartners,
  };
  const fcm = fcmMock();
  const admin = adapter(db);
  const handlers = {
    'client-push': await loadHandler('supabase/functions/client-push/index.ts', env, admin, fcm.fetchImpl),
    'partner-push': await loadHandler('supabase/functions/partner-push/index.ts', env, admin, fcm.fetchImpl),
  };
  const call = async (fn, body, hdrs = { 'x-ride24-push-secret': SECRET }) => {
    const res = await handlers[fn](new Request(`https://isolated.invalid/functions/v1/${fn}`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...hdrs }, body: JSON.stringify(body) }));
    return { status: res.status, body: await res.json() };
  };
  // pg_net worker: deliver queued HTTP requests to the real handlers.
  const drain = async () => {
    const out = [];
    for (;;) {
      const { rows } = await db.query(`select id, url, headers, body from net.requests where not processed order by id limit 1`);
      if (!rows.length) return out;
      const r = rows[0];
      const fn = r.url.endsWith('/client-push') ? 'client-push' : r.url.endsWith('/partner-push') ? 'partner-push' : null;
      assert.ok(fn, `unexpected dispatch URL ${r.url}`);
      assert.ok(r.url.startsWith('https://zwyerdeuvyzgkgwglowr.supabase.co/functions/v1/'));
      const res = await call(fn, r.body, { 'x-ride24-push-secret': r.headers['x-ride24-push-secret'] });
      await db.query(`update net.requests set processed = true, response_status = $2 where id = $1`, [r.id, res.status]);
      out.push({ fn, ...res });
    }
  };
  const ids = {
    client: randomUUID(), client2: randomUUID(),
    p1: randomUUID(), p1user: randomUUID(), p2: randomUUID(), p2user: randomUUID(), api: randomUUID(),
    fast: '776e8e67-0d41-4349-801c-f48fecfdc1d5', draftApi: randomUUID(),
  };
  // Env is read lazily by the handlers: allowlists may name this system's ids.
  if (typeof testAllowlist === 'function') env.PUSH_TEST_ALLOWLIST = testAllowlist(ids);
  if (typeof statusTestPartners === 'function') env.PARTNER_PUSH_STATUS_TEST_PARTNERS = statusTestPartners(ids);
  await db.query(`insert into public.profiles values ($1, 'client@ride24.test'), ($2, 'client2@ride24.test')`, [ids.client, ids.client2]);
  await db.query(`insert into public.partners(id, user_id, provider_type, api_enabled) values ($1,$2,'local',false),($3,$4,'local',false),
      ($5,null,'api',true),($6,null,'api',true),($7,null,'api',false)`,
    [ids.p1, ids.p1user, ids.p2, ids.p2user, ids.api, ids.fast, ids.draftApi]);
  const asUser = async (uid, sql, params = []) => {
    await db.query(`select set_config('test.uid', $1, false)`, [uid ?? '']);
    try { return await db.query(sql, params); } finally { await db.query(`select set_config('test.uid', '', false)`); }
  };
  await asUser(ids.p1user, `select public.partner_app_register_device('tok-p1', 'pl')`);
  await asUser(ids.p2user, `select public.partner_app_register_device('tok-p2', 'en')`);
  await asUser(ids.client, `select public.client_app_register_device('tok-c-pl', 'pl-PL', true)`);
  await asUser(ids.client, `select public.client_app_register_device('tok-c-en', 'en-GB', true)`);
  const booking = async (o = {}) => {
    const id = randomUUID();
    await db.query(`insert into public.bookings(id, client_id, partner_id, status, reservation_code, pickup_location,
        partner_response_deadline, payment_deadline, expires_at, client_email, provider_type)
      values ($1,$2,$3,$4,$5,'Tirana Airport', now() + ($6 || ' minutes')::interval, $7, $8, $9, $10)`,
      [id, o.client ?? ids.client, o.partner ?? ids.p1, o.status ?? 'pending', o.code ?? `R24-${id.slice(0, 6).toUpperCase()}`,
        String(o.responseMinutes ?? 60), o.paymentDeadline ?? null, o.expiresAt ?? null, o.email ?? 'client@ride24.test', o.providerType ?? 'local']);
    return id;
  };
  const ledger = async (where = 'true', params = []) =>
    (await db.query(`select audience, type, status, attempts, devices, sent, failed, removed_tokens, ttl_seconds, skip_reason, last_error, notification_id
       from public.push_deliveries where ${where} order by created_at, dedup_key`, params)).rows;
  return { db, fcm, call, drain, ids, booking, ledger, asUser };
}

const tokens = (fcm, app) => fcm.sent.filter((s) => !app || s.app === app).map((s) => s.message.token).sort();

test('new local booking: exactly one partner push although trigger AND create-booking-request both dispatch', async () => {
  const s = await system();
  const id = await s.booking({ responseMinutes: 45 });
  // direct legacy call from create-booking-request (service-role bearer, booking_id + type)
  const legacy = await s.call('partner-push', { booking_id: id, type: 'new_booking' }, { authorization: `Bearer ${SERVICE_KEY}` });
  const dispatched = await s.drain();
  assert.equal(legacy.status, 200); assert.equal(legacy.body.sent, 1);
  assert.equal(dispatched.length, 1); assert.equal(dispatched[0].fn, 'partner-push'); assert.equal(dispatched[0].body.reason, 'DUPLICATE');
  assert.deepEqual(tokens(s.fcm), ['tok-p1']);
  const m = s.fcm.sent[0].message;
  assert.equal(m.notification, undefined, 'partner message stays data-only (app 1.0.x renders it)');
  for (const k of ['type', 'booking_id', 'reservation_code', 'pickup_location']) assert.ok(k in m.data, `legacy key ${k} kept`);
  assert.equal(m.data.type, 'new_booking'); assert.equal(m.data.booking_id, id);
  assert.equal(m.data.deep_link, `ride24://partner/bookings/${id}`);
  assert.equal(m.android.priority, 'HIGH');
  const ttl = parseInt(m.android.ttl, 10);
  assert.ok(ttl > 2600 && ttl <= 2700, `TTL bounded by the 45-min response deadline, got ${m.android.ttl}`);
  assert.equal(m.android.collapse_key, `new_booking:${id}`);
  const l = await s.ledger();
  assert.equal(l.length, 1); assert.equal(l[0].status, 'sent'); assert.equal(l[0].sent, 1); assert.equal(l[0].attempts, 1);
});

test('re-assigned booking notifies the NEW partner (previously silent) and never the old one again', async () => {
  const s = await system();
  const id = await s.booking();
  await s.drain();
  assert.deepEqual(tokens(s.fcm), ['tok-p1']);
  await s.db.query(`update public.bookings set partner_id = $2 where id = $1`, [id, s.ids.p2]);
  await s.drain();
  assert.deepEqual(tokens(s.fcm), ['tok-p1', 'tok-p2']);
  const late = (await s.db.query(`select id from public.partner_app_notifications where partner_id = $1`, [s.ids.p1])).rows;
  assert.equal(late.length, 0, 'old partner notification removed by the production trigger');
});

test('freshness: request already answered or past its deadline is never pushed', async () => {
  const s = await system();
  const answered = await s.booking();
  await s.db.query(`update public.bookings set status = 'awaiting_payment', payment_deadline = now() + interval '2 hours' where id = $1`, [answered]);
  const late = await s.booking({ responseMinutes: -5 });
  const results = await s.drain();
  assert.deepEqual(tokens(s.fcm, 'partner'), [], 'no partner push for an answered / expired request');
  const reasons = results.filter((r) => r.fn === 'partner-push').map((r) => r.body.reason).sort();
  assert.deepEqual(reasons, ['RESPONSE_DEADLINE_PASSED', 'STALE_STATUS']);
  // the client did get the (still valid) payment request
  assert.deepEqual(tokens(s.fcm, 'client'), ['tok-c-en', 'tok-c-pl']);
  const ttl = parseInt(s.fcm.sent.find((x) => x.app === 'client').message.android.ttl, 10);
  assert.ok(ttl > 7100 && ttl <= 7200, 'client TTL bounded by payment deadline');
  void late;
});

test('client payment_required: PL/EN texts, deep link, tag; stale after payment -> skipped', async () => {
  const s = await system();
  const id = await s.booking();
  await s.drain();
  await s.db.query(`update public.bookings set status = 'awaiting_payment', payment_deadline = now() + interval '30 minutes',
    online_payment_pln = 120.5 where id = $1`, [id]);
  await s.drain();
  const byTok = Object.fromEntries(s.fcm.sent.filter((x) => x.app === 'client').map((x) => [x.message.token, x.message]));
  assert.equal(byTok['tok-c-pl'].notification.title, 'Rezerwacja zaakceptowana — opłać ją');
  assert.equal(byTok['tok-c-en'].notification.title, 'Booking accepted — payment required');
  const m = byTok['tok-c-pl'];
  assert.equal(m.data.type, 'payment_required'); assert.equal(m.data.online_payment_pln, '120.5'); assert.ok(m.data.payment_deadline);
  assert.equal(m.data.deep_link, `ride24://client/bookings/${id}`); assert.equal(m.data.screen, 'booking_details');
  assert.equal(m.android.notification.channel_id, 'ride24_client_payments');
  assert.equal(m.android.notification.tag, `r24-payment_required-${id}`.slice(0, 64));
  assert.ok(parseInt(m.android.ttl, 10) <= 1800);

  // the same notification re-dispatched after the client paid: not re-sent
  const n = (await s.db.query(`select id from public.client_app_notifications where booking_id = $1`, [id])).rows[0].id;
  const again = await s.call('client-push', { notification_id: n });
  assert.equal(again.body.skipped, 'DUPLICATE');
  await s.db.query(`delete from public.push_deliveries where notification_id = $1`, [n]);
  await s.db.query(`update public.bookings set status = 'paid' where id = $1`, [id]);
  const stale = await s.call('client-push', { notification_id: n });
  assert.equal(stale.body.skipped, 'STALE_STATUS');
  assert.equal(s.fcm.sent.filter((x) => x.app === 'client').length, 2);
});

test('rejection and effective cancellation reach the client once; partner status pushes are opt-in', async () => {
  const s = await system();
  const r = await s.booking();
  await s.db.query(`update public.bookings set status = 'rejected' where id = $1`, [r]);
  const c = await s.booking();
  await s.db.query(`update public.bookings set status = 'cancelled', cancelled_at = now() where id = $1`, [c]);
  const results = await s.drain();
  const clientTypes = s.fcm.sent.filter((x) => x.app === 'client').map((x) => x.message.data.type).sort();
  assert.deepEqual(clientTypes, ['booking_cancelled', 'booking_cancelled', 'booking_rejected', 'booking_rejected']);
  const partnerCancelled = results.find((x) => x.fn === 'partner-push' && x.body.reason === 'TYPE_DISABLED');
  assert.ok(partnerCancelled, 'partner "cancelled" recorded as TYPE_DISABLED by default');

  const on = await system({ partnerTypes: 'cancelled' });
  const c2 = await on.booking();
  await on.drain();
  await on.db.query(`update public.bookings set status = 'cancelled', cancelled_at = now() where id = $1`, [c2]);
  await on.drain();
  const pTypes = on.fcm.sent.filter((x) => x.app === 'partner').map((x) => x.message.data.type);
  assert.deepEqual(pTypes, ['new_booking', 'cancelled']);
});

test('sandbox / certification bookings never reach a device', async () => {
  const s = await system();
  const a = await s.booking({ code: 'R24-SBX-CERT200-confirm' });
  const b = await s.booking({ email: 'driver@example.invalid' });
  await s.db.query(`update public.bookings set status = 'rejected' where id = any($1::uuid[])`, [[a, b]]);
  await s.drain();
  assert.equal(s.fcm.attempts.length, 0);
  const reasons = (await s.ledger()).map((x) => x.skip_reason);
  assert.ok(reasons.length >= 4 && reasons.every((x) => x === 'SANDBOX'), JSON.stringify(reasons));
});

test('API partners are not partner-app targets; their clients are still notified', async () => {
  const s = await system();
  const id = await s.booking({ partner: s.ids.api, providerType: 'api', status: 'awaiting_payment' });
  await s.db.query(`update public.bookings set status = 'rejected' where id = $1`, [id]);
  await s.drain();
  assert.deepEqual(tokens(s.fcm, 'partner'), []);
  assert.deepEqual(tokens(s.fcm, 'client'), ['tok-c-en', 'tok-c-pl']);
});

test('account change: token moved to another client / partner owner changed -> old account stops receiving', async () => {
  const s = await system();
  // tok-c-en logs into another client account on the same phone
  await s.asUser(s.ids.client2, `select public.client_app_register_device('tok-c-en', 'en', true)`);
  const id = await s.booking();
  await s.db.query(`update public.bookings set status = 'rejected' where id = $1`, [id]);
  // partner account handed over to a new user who has not logged in yet
  const newOwner = randomUUID();
  await s.db.query(`update public.partners set user_id = $2 where id = $1`, [s.ids.p1, newOwner]);
  const id2 = await s.booking();
  const res = await s.drain();
  assert.deepEqual(tokens(s.fcm, 'client'), ['tok-c-pl'], 'client2 never gets client1 bookings');
  assert.deepEqual(tokens(s.fcm, 'partner'), [], 'previous partner user no longer notified');
  assert.ok(res.some((r) => r.fn === 'partner-push' && r.body.reason === 'NO_REGISTERED_DEVICES'));
  await s.asUser(newOwner, `select public.partner_app_register_device('tok-new-owner', 'pl')`);
  const id3 = await s.booking();
  await s.drain();
  assert.deepEqual(tokens(s.fcm, 'partner'), ['tok-new-owner']);
  void id2; void id3;
});

test('dead tokens are removed, transient FCM errors retried then recovered by ride24_push_recover', async () => {
  const s = await system();
  s.fcm.failures.set('tok-c-en', { status: 404, body: { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } } });
  let outage = true;
  s.fcm.failures.set('tok-c-pl', () => outage ? { status: 503, body: { error: { status: 'UNAVAILABLE' } } } : null);
  const id = await s.booking();
  await s.db.query(`update public.bookings set status = 'rejected' where id = $1`, [id]);
  await s.drain();
  const devices = (await s.db.query(`select fcm_token from public.client_app_devices order by 1`)).rows.map((r) => r.fcm_token);
  assert.deepEqual(devices, ['tok-c-pl'], 'UNREGISTERED token deleted');
  let [row] = await s.ledger(`audience = 'client'`);
  assert.equal(row.status, 'failed'); assert.equal(row.removed_tokens, 1); assert.match(row.last_error, /UNAVAILABLE|UNREGISTERED/);
  assert.equal(s.fcm.attempts.filter((m) => m.token === 'tok-c-pl').length, 2, 'one in-call retry for a transient error');

  outage = false;
  assert.deepEqual((await s.db.query(`select public.ride24_push_recover(20) as r`)).rows[0].r, { retried: 0, recovered: 0 }, 'not before 2 minutes');
  await s.db.query(`update public.push_deliveries set updated_at = now() - interval '3 minutes'`);
  assert.deepEqual((await s.db.query(`select public.ride24_push_recover(20) as r`)).rows[0].r, { retried: 1, recovered: 0 });
  await s.drain();
  [row] = await s.ledger(`audience = 'client'`);
  assert.equal(row.status, 'sent'); assert.equal(row.attempts, 2); assert.equal(row.sent, 1);
  await s.db.query(`update public.push_deliveries set updated_at = now() - interval '3 minutes'`);
  assert.deepEqual((await s.db.query(`select public.ride24_push_recover(20) as r`)).rows[0].r, { retried: 0, recovered: 0 }, 'a sent delivery is never retried');
});

test('lost dispatch is recovered once; historical notifications are never sent', async () => {
  const s = await system();
  await s.db.query(`update vault.decrypted_secrets set decrypted_secret = '' where name = 'client_push_secret'`);
  const id = await s.booking();
  await s.db.query(`update public.bookings set status = 'rejected' where id = $1`, [id]);
  assert.equal((await s.db.query(`select count(*)::int n from net.requests`)).rows[0].n, 0, 'nothing dispatched without the secret');
  await s.db.query(`update vault.decrypted_secrets set decrypted_secret = $1 where name = 'client_push_secret'`, [SECRET]);
  // an old (pre-rollout) notification that never had a delivery
  await s.db.query(`insert into public.client_app_notifications(client_id, booking_id, type, created_at)
    values ($1, $2, 'booking_rejected', now() - interval '2 days')`, [s.ids.client2, id]);
  await s.db.query(`update public.client_app_notifications set created_at = now() - interval '5 minutes' where client_id = $1`, [s.ids.client]);
  await s.db.query(`update public.partner_app_notifications set created_at = now() - interval '5 minutes'`);
  await s.db.query(`delete from net.requests`);
  const r = (await s.db.query(`select public.ride24_push_recover(20) as r`)).rows[0].r;
  assert.equal(r.recovered, 2, 'client + partner notification without delivery row');
  await s.drain();
  assert.deepEqual(tokens(s.fcm, 'client'), ['tok-c-en', 'tok-c-pl']);
  assert.equal((await s.db.query(`select public.ride24_push_recover(20) as r`)).rows[0].r.recovered, 0, 'recovered exactly once');
});

test('dry run sends nothing and writes no ledger row; wrong secret is rejected', async () => {
  const s = await system();
  await s.db.query(`update vault.decrypted_secrets set decrypted_secret = '' where name = 'client_push_secret'`);
  const id = await s.booking();
  await s.db.query(`update public.bookings set status = 'awaiting_payment', payment_deadline = now() + interval '1 hour' where id = $1`, [id]);
  const n = (await s.db.query(`select id from public.client_app_notifications where booking_id = $1`, [id])).rows[0].id;
  const pn = (await s.db.query(`select id from public.partner_app_notifications where booking_id = $1`, [id])).rows[0].id;
  const d = await s.call('client-push', { notification_id: n, dry_run: true });
  assert.equal(d.body.dry_run, true); assert.equal(d.body.would_send, 2);
  assert.ok(d.body.data_keys.includes('deep_link'));
  const pd = await s.call('partner-push', { notification_id: pn, dry_run: true });
  assert.equal(pd.body.reason, 'STALE_STATUS', 'partner request already answered');
  assert.equal(s.fcm.attempts.length, 0); assert.equal((await s.ledger()).length, 0);
  for (const fn of ['client-push', 'partner-push']) {
    assert.equal((await s.call(fn, { notification_id: n }, { 'x-ride24-push-secret': 'wrong' })).status, 401);
    assert.equal((await s.call(fn, { notification_id: n }, {})).status, 401);
  }
  assert.equal((await s.call('partner-push', { notification_id: 'x' })).status, 400);
});

test('schema: ledger private, claim at-most-once, diagnostics view, unregister trims, cron job, production rollout date', async () => {
  const s = await system();
  const claim = (k) => s.db.query(`select public.ride24_push_claim($1,'client',null,null,'booking_rejected') as c`, [k]).then((r) => r.rows[0].c);
  assert.equal(await claim('k1'), true); assert.equal(await claim('k1'), false);
  await s.db.query(`select public.ride24_push_finish('k1','failed',1,0,1,0,60,null,'UNAVAILABLE')`);
  assert.equal(await claim('k1'), false, 'retry not before 60 s');
  await s.db.query(`update public.push_deliveries set updated_at = now() - interval '2 minutes' where dedup_key = 'k1'`);
  assert.equal(await claim('k1'), true);
  await s.db.query(`update public.push_deliveries set status = 'failed', attempts = 3, updated_at = now() - interval '2 minutes' where dedup_key = 'k1'`);
  assert.equal(await claim('k1'), false, 'max 3 attempts');
  await s.db.query(`select public.ride24_push_finish('k1','partial',2,1,1,0,60,null,'X')`);
  await s.db.query(`update public.push_deliveries set updated_at = now() - interval '2 minutes', attempts = 1 where dedup_key = 'k1'`);
  assert.equal(await claim('k1'), false, 'a delivery that reached a device is never repeated');

  const h = (await s.db.query(`select * from public.ride24_push_delivery_health`)).rows;
  assert.ok(h.some((r) => r.status === 'partial'));
  const priv = (await s.db.query(`select has_table_privilege('anon','public.push_deliveries','select') a,
    has_table_privilege('authenticated','public.push_deliveries','select') b,
    has_table_privilege('authenticated','public.ride24_push_delivery_health','select') v,
    has_function_privilege('authenticated','public.ride24_push_claim(text,text,uuid,uuid,text)','execute') f,
    has_function_privilege('anon','public.ride24_push_recover(integer)','execute') r`)).rows[0];
  assert.deepEqual(priv, { a: false, b: false, v: false, f: false, r: false });

  await s.asUser(s.ids.p1user, `select public.partner_app_unregister_device('  tok-p1  ')`);
  assert.equal((await s.db.query(`select count(*)::int n from public.partner_app_devices where fcm_token = 'tok-p1'`)).rows[0].n, 0);
  const job = (await s.db.query(`select schedule, command from cron.job where jobname = 'ride24-push-recover'`)).rows;
  assert.deepEqual(job, [{ schedule: '*/5 * * * *', command: 'select public.ride24_push_recover(20);' }]);

  const fresh = new PGlite();
  await fresh.exec(BASE);
  await fresh.exec(await read('supabase/migrations/20261202160000_push_delivery_reliability.sql'));
  await fresh.exec(await read('supabase/migrations/20261202160000_push_delivery_reliability.sql'));
  const at = (await fresh.query(`select extract(epoch from now() - public.ride24_push_rollout_at()) as age`)).rows[0].age;
  assert.ok(Number(at) >= 0 && Number(at) < 60, 'migration is re-runnable; recovery cutoff frozen at apply time');
  const before = (await fresh.query(`select public.ride24_push_rollout_at() as t`)).rows[0].t.getTime();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((await fresh.query(`select public.ride24_push_rollout_at() as t`)).rows[0].t.getTime(), before, 'cutoff does not move with time');
  assert.equal((await fresh.query(`select count(*)::int n from cron.job where jobname = 'ride24-push-recover'`)).rows[0].n, 1);
});

test('ambiguous Firebase outcome: network error / timeout / 500 recorded as uncertain and never resent', async () => {
  const s = await system();
  s.fcm.failures.set('tok-c-en', () => { throw new TypeError('connection reset by peer'); });
  s.fcm.failures.set('tok-c-pl', () => ({ status: 500, body: { error: { status: 'INTERNAL' } } }));
  s.fcm.failures.set('tok-p1', (init) => { const e = new Error('The signal has been aborted'); e.name = 'TimeoutError'; void init; throw e; });
  const id = await s.booking();
  const partnerRes = await s.drain();
  assert.equal(partnerRes[0].body.uncertain, 1);
  await s.db.query(`update public.bookings set status = 'rejected' where id = $1`, [id]);
  const res = await s.drain();
  const client = res.find((r) => r.fn === 'client-push').body;
  assert.equal(client.uncertain, 2); assert.equal(client.sent, 0);
  assert.equal(s.fcm.attempts.filter((m) => m.token === 'tok-c-pl').length, 1, 'HTTP 500 is not retried in-call');
  assert.equal(s.fcm.attempts.filter((m) => m.token === 'tok-c-en').length, 1, 'network error is not retried in-call');
  const devices = (await s.db.query(`select count(*)::int n from public.client_app_devices`)).rows[0].n;
  assert.equal(devices, 2, 'no token deleted on an ambiguous outcome');
  const rows = await s.ledger();
  assert.deepEqual(rows.map((r) => [r.audience, r.status]).sort(), [['client', 'uncertain'], ['partner', 'uncertain']]);
  assert.match(rows.find((r) => r.audience === 'client').last_error, /INTERNAL|NETWORK_ERROR/);
  assert.equal(rows.find((r) => r.audience === 'partner').last_error, 'TIMEOUT');
  // neither the recovery job nor a manual re-dispatch may resend
  s.fcm.failures.clear();
  await s.db.query(`update public.push_deliveries set updated_at = now() - interval '10 minutes'`);
  assert.deepEqual((await s.db.query(`select public.ride24_push_recover(20) as r`)).rows[0].r, { retried: 0, recovered: 0 });
  const n = (await s.db.query(`select id from public.client_app_notifications where booking_id = $1`, [id])).rows[0].id;
  assert.equal((await s.call('client-push', { notification_id: n })).body.skipped, 'DUPLICATE');
  assert.equal(s.fcm.sent.length, 0);
});

test('mixed outcome: one device delivered, one dead token -> partial, never resent to the delivered device', async () => {
  const s = await system();
  s.fcm.failures.set('tok-c-en', { status: 404, body: { error: { details: [{ errorCode: 'UNREGISTERED' }] } } });
  const id = await s.booking();
  await s.db.query(`update public.bookings set status = 'rejected' where id = $1`, [id]);
  await s.drain();
  const [row] = await s.ledger(`audience = 'client'`);
  assert.equal(row.status, 'partial'); assert.equal(row.sent, 1); assert.equal(row.removed_tokens, 1);
  await s.db.query(`update public.push_deliveries set updated_at = now() - interval '10 minutes'`);
  assert.equal((await s.db.query(`select public.ride24_push_recover(20) as r`)).rows[0].r.retried, 0);
  await s.drain();
  assert.deepEqual(tokens(s.fcm, 'client'), ['tok-c-pl']);
});

// ---- 2026-12-02 (2): booking_confirmed for every partner, test-partner path ----
async function paidWithVoucher(s, o = {}) {
  const id = await s.booking({ ...o, status: 'paid' });
  if (o.workflow) {
    await s.db.query(`update public.bookings set api_status = $2, api_booking_reference = $3, manual_review = $4 where id = $1`,
      [id, o.apiStatus ?? 'confirmed', 'REF-' + id.slice(0, 8), o.manualReview ?? false]);
    await s.db.query(`insert into public.api_booking_workflows values ($1, $2, now(), $3, $4::jsonb)`,
      [id, o.workflow, o.providerRef ?? 'REF-' + id.slice(0, 8), JSON.stringify(o.quote ?? { provider: 'generic' })]);
  }
  if (o.cancelBeforeVoucher) await s.db.query(`update public.bookings set cancelled_at = now() where id = $1`, [id]);
  await s.db.query(`insert into public.vouchers(booking_id, status) values ($1, 'generating')`, [id]);
  await s.db.query(`update public.vouchers set status = 'ready', pdf_path = 'vouchers/x.pdf' where booking_id = $1`, [id]);
  return id;
}
const confirmedSent = (s) => s.fcm.sent.filter((x) => x.app === 'client' && x.message.data.type === 'booking_confirmed');

test('booking_confirmed default scope: other partners queued but never sent (= client-push v26), FAST unchanged', async () => {
  const s = await system();
  const local = await paidWithVoucher(s);
  const fast = await paidWithVoucher(s, { partner: s.ids.fast, providerType: 'api', workflow: 'confirmed', quote: { provider: 'kayfleet' } });
  await s.drain();
  const sent = confirmedSent(s);
  assert.deepEqual(sent.map((x) => x.message.data.booking_id), [fast, fast], 'only FAST, once per device');
  const rows = await s.ledger(`type = 'booking_confirmed'`);
  assert.deepEqual(rows.map((r) => r.status + ':' + (r.skip_reason ?? '')).sort(), ['sent:', 'skipped:CONFIRMED_SCOPE']);
  // exactly one FAST notification although two voucher triggers exist
  const n = await s.db.query(`select count(*)::int c from public.client_app_notifications where booking_id = $1`, [fast]);
  assert.equal(n.rows[0].c, 1);
  assert.ok(local);
});

test('booking_confirmed scope "all": local and active API partners after voucher; never unconfirmed, draft, cancelled or regenerated', async () => {
  const s = await system({ confirmedScope: 'all' });
  const local = await paidWithVoucher(s);
  const api = await paidWithVoucher(s, { partner: s.ids.api, providerType: 'api', workflow: 'confirmed' });
  const apiPending = await paidWithVoucher(s, { partner: s.ids.api, providerType: 'api', workflow: 'provider_pending' });
  const apiRefMismatch = await paidWithVoucher(s, { partner: s.ids.api, providerType: 'api', workflow: 'confirmed', providerRef: 'OTHER' });
  const apiReview = await paidWithVoucher(s, { partner: s.ids.api, providerType: 'api', workflow: 'confirmed', manualReview: true });
  const draft = await paidWithVoucher(s, { partner: s.ids.draftApi, providerType: 'api', workflow: 'confirmed' });
  const cancelled = await paidWithVoucher(s, { cancelBeforeVoucher: true });
  const sandbox = await paidWithVoucher(s, { code: 'R24-SBX-TEST-1' });
  await s.drain();
  const ids = confirmedSent(s).map((x) => x.message.data.booking_id);
  assert.deepEqual([...new Set(ids)].sort(), [api, local].sort());
  assert.equal(ids.length, 4, 'two devices x two bookings');
  for (const id of [apiPending, apiRefMismatch, apiReview, draft, cancelled]) {
    const n = await s.db.query(`select count(*)::int c from public.client_app_notifications where booking_id = $1 and type = 'booking_confirmed'`, [id]);
    assert.equal(n.rows[0].c, 0, `no confirmation queued for ${id}`);
  }
  const sbx = await s.ledger(`type = 'booking_confirmed' and skip_reason is not null`);
  assert.deepEqual(sbx.map((r) => r.skip_reason), ['SANDBOX']);
  assert.ok(sandbox);
  // voucher regenerated / touched again -> no second confirmation
  const before = s.fcm.sent.length;
  await s.db.query(`update public.vouchers set pdf_path = 'vouchers/x2.pdf' where booking_id = $1`, [local]);
  await s.db.query(`update public.vouchers set status = 'ready' where booking_id = $1`, [local]);
  await s.drain();
  assert.equal(s.fcm.sent.length, before);
  // texts are the existing v26 texts, no payment data, deep link to the booking
  const m = confirmedSent(s).find((x) => x.message.data.booking_id === local).message;
  assert.match(m.notification.title, /^(Rezerwacja potwierdzona|Booking confirmed)$/);
  assert.equal(m.data.payment_deadline, '');
  assert.equal(m.data.deep_link, `ride24://client/bookings/${local}`);
});

test('booking_confirmed delivery re-check: booking cancelled after queueing is skipped', async () => {
  const s = await system({ confirmedScope: 'all' });
  const id = await paidWithVoucher(s);
  await s.db.query(`update public.bookings set cancelled_at = now(), status = 'cancelled' where id = $1`, [id]);
  await s.drain();
  assert.equal(confirmedSent(s).length, 0);
});

test('test partner path: sandbox pushes only for allowlisted test accounts; status pushes only for the test partner', async () => {
  const plain = await system();
  const t0 = await plain.booking({ code: 'R24-SBX-PUSHTEST-1' });
  await plain.db.query(`update public.bookings set status = 'rejected' where id = $1`, [t0]);
  await plain.drain();
  assert.equal(plain.fcm.attempts.length, 0, 'without allowlist sandbox stays blocked');

  const s = await system({
    testAllowlist: (ids) => `partner:${ids.p1},client:${ids.client}`,
    statusTestPartners: (ids) => ids.p1,
  });
  // test partner p1 + test client: new request, rejection, cancellation all delivered
  const a = await s.booking({ code: 'R24-SBX-PUSHTEST-2' });
  await s.drain();
  await s.db.query(`update public.bookings set status = 'cancelled', cancelled_at = now() where id = $1`, [a]);
  await s.drain();
  const pTypes = s.fcm.sent.filter((x) => x.app === 'partner').map((x) => x.message.data.type);
  assert.deepEqual(pTypes, ['new_booking', 'cancelled'], 'status push enabled for the test partner only');
  assert.deepEqual(s.fcm.sent.filter((x) => x.app === 'client').map((x) => x.message.data.type), ['booking_cancelled', 'booking_cancelled']);
  // same sandbox booking for a NON-allowlisted client -> blocked; partner p2 status pushes stay off
  const b = await s.booking({ code: 'R24-SBX-PUSHTEST-3', client: s.ids.client2 });
  await s.db.query(`update public.bookings set status = 'rejected' where id = $1`, [b]);
  const c = await s.booking({ partner: s.ids.p2 });
  await s.drain();
  await s.db.query(`update public.bookings set status = 'cancelled', cancelled_at = now() where id = $1`, [c]);
  const res = await s.drain();
  assert.ok(res.some((x) => x.fn === 'partner-push' && x.body.reason === 'TYPE_DISABLED'), 'p2 cancelled stays disabled');
  const blocked = await s.ledger(`skip_reason = 'SANDBOX'`);
  assert.ok(blocked.length >= 1);
  assert.ok(!s.fcm.sent.some((x) => x.message.data.booking_id === b), 'non-allowlisted sandbox booking never sent');
});

// ---- 2026-12-05: server reminders before the partner's response deadline ----
async function reminderBooking(s, { minutesLeft, createdMinutesAgo = 600, partner, status = 'pending', code } = {}) {
  const id = await s.booking({ partner: partner ?? s.ids.p1, responseMinutes: minutesLeft, code });
  await s.db.query(`update public.bookings set created_at = now() - ($2 || ' minutes')::interval, status = $3 where id = $1`,
    [id, String(createdMinutesAgo), status]);
  return id;
}
const remindersSent = (s, type) => s.fcm.sent.filter((x) => x.app === 'partner' && (!type || x.message.data.type === type));

test('partner response reminders: 2 h and 30 min stages, once each, open the booking, TTL bounded by the deadline', async () => {
  const s = await system();
  await s.db.query(`update public.ride24_push_settings set value = $1 where key = 'partner_response_reminders'`, [s.ids.p1]);
  const two = await reminderBooking(s, { minutesLeft: 110 });
  const thirty = await reminderBooking(s, { minutesLeft: 20 });
  await s.drain(); const before = s.fcm.sent.length;   // new_booking pushes of the inserts
  const r1 = (await s.db.query(`select public.ride24_partner_response_reminders() r`)).rows[0].r;
  assert.deepEqual([r1.reminder_2h, r1.reminder_30m], [1, 1]);
  await s.drain();
  const sent = s.fcm.sent.slice(before);
  assert.deepEqual(sent.map((x) => x.message.data.type + ':' + x.message.data.booking_id).sort(),
    [`response_reminder_2h:${two}`, `response_reminder_30m:${thirty}`].sort());
  for (const m of sent.map((x) => x.message)) {
    assert.equal(m.data.deep_link, `ride24://partner/bookings/${m.data.booking_id}`);
    assert.ok(m.data.response_deadline);
    const ttl = Number(m.android.ttl.replace('s', ''));
    assert.ok(ttl > 0 && ttl <= (m.data.type === 'response_reminder_2h' ? 110 : 20) * 60, `ttl ${ttl}`);
    assert.equal(m.notification, undefined, 'data-only, rendered by the partner app');
  }
  // cron runs again: no second reminder
  const r2 = (await s.db.query(`select public.ride24_partner_response_reminders() r`)).rows[0].r;
  assert.deepEqual([r2.reminder_2h, r2.reminder_30m], [0, 0]);
  await s.drain();
  assert.equal(s.fcm.sent.length - before, 2);
});

test('partner response reminders: never for answered, expired, late-created, other-scope or sandbox bookings', async () => {
  const s = await system();
  await s.db.query(`update public.ride24_push_settings set value = $1 where key = 'partner_response_reminders'`, [s.ids.p1]);
  const accepted = await reminderBooking(s, { minutesLeft: 100, status: 'awaiting_payment' });
  const late = await reminderBooking(s, { minutesLeft: 100, createdMinutesAgo: 10 });       // created with < 2 h left
  const otherPartner = await reminderBooking(s, { minutesLeft: 100, partner: s.ids.p2 });   // not in scope
  const sandbox = await reminderBooking(s, { minutesLeft: 100, code: 'R24-SBX-REM-1' });
  const far = await reminderBooking(s, { minutesLeft: 300 });                                // > 2 h left
  await s.drain(); const before = s.fcm.sent.length;
  await s.db.query(`select public.ride24_partner_response_reminders()`);
  await s.drain();
  const types = await s.db.query(`select booking_id, type from public.partner_app_notifications where type like 'response_reminder%'`);
  const ids = types.rows.map((r) => r.booking_id);
  for (const id of [accepted, late, otherPartner, far]) assert.ok(!ids.includes(id), `no reminder row for ${id}`);
  assert.ok(ids.includes(sandbox), 'sandbox row is queued but blocked at delivery');
  assert.equal(s.fcm.sent.length - before, 0);
  const sbx = await s.ledger(`type = 'response_reminder_2h'`);
  assert.deepEqual(sbx.map((r) => r.skip_reason), ['SANDBOX']);
});

test('partner response reminders: status changes after queueing -> stale, nothing sent; scope off -> no rows', async () => {
  const s = await system();
  await s.db.query(`update public.ride24_push_settings set value = 'all' where key = 'partner_response_reminders'`);
  const id = await reminderBooking(s, { minutesLeft: 100 });
  await s.drain(); const before = s.fcm.sent.length;
  // partner accepts between the cron insert and the delivery
  await s.db.query(`select public.ride24_partner_response_reminders()`);
  await s.db.query(`update public.bookings set status = 'awaiting_payment', payment_deadline = now() + interval '2 hours' where id = $1`, [id]);
  await s.drain();
  assert.equal(remindersSent(s, 'response_reminder_2h').length, 0);
  assert.ok((await s.ledger(`type = 'response_reminder_2h'`)).every((r) => r.skip_reason === 'STALE_STATUS'));
  assert.ok(s.fcm.sent.length >= before);

  const off = await system();
  await off.db.query(`update public.ride24_push_settings set value = 'off' where key = 'partner_response_reminders'`);
  await reminderBooking(off, { minutesLeft: 100 });
  const r = (await off.db.query(`select public.ride24_partner_response_reminders() r`)).rows[0].r;
  assert.equal(r.scope, 'off');
  assert.equal((await off.db.query(`select count(*)::int c from public.partner_app_notifications where type like 'response_reminder%'`)).rows[0].c, 0);
});

test('partner reminders: switching off stops already queued sends; late 2 h never arrives with the 30 min one; recovery re-checks scope', async () => {
  const s = await system();
  await s.db.query(`update public.ride24_push_settings set value = $1 where key = 'partner_response_reminders'`, [s.ids.p1]);
  const id = await reminderBooking(s, { minutesLeft: 100 });
  await s.drain(); const before = s.fcm.sent.length;
  await s.db.query(`select public.ride24_partner_response_reminders()`);          // queued (pg_net)
  await s.db.query(`update public.ride24_push_settings set value = 'off' where key = 'partner_response_reminders'`);
  await s.drain();
  assert.equal(s.fcm.sent.length, before, 'nothing sent after switching off');
  assert.deepEqual((await s.ledger(`type = 'response_reminder_2h'`)).map((r) => r.skip_reason), ['REMINDER_SCOPE']);

  // a 2 h reminder delivered late (e.g. by recovery) when only 20 min are left -> dropped; 30 min still sent
  await s.db.query(`update public.ride24_push_settings set value = 'all' where key = 'partner_response_reminders'`);
  const late = await reminderBooking(s, { minutesLeft: 20 });
  await s.drain(); const b2 = s.fcm.sent.length;
  await s.db.query(`insert into public.partner_app_notifications(partner_id, booking_id, type) values ($1, $2, 'response_reminder_2h')`, [s.ids.p1, late]);
  await s.db.query(`select public.ride24_partner_response_reminders()`);
  await s.drain();
  const types = s.fcm.sent.slice(b2).map((x) => x.message.data.type);
  assert.deepEqual(types, ['response_reminder_30m']);
  assert.deepEqual((await s.ledger(`type = 'response_reminder_2h' and booking_id = $1`, [late])).map((r) => r.skip_reason), ['REMINDER_STAGE_PASSED']);

  // recovery of a lost dispatch goes through the same check: scope removed -> skipped
  const lost = await reminderBooking(s, { minutesLeft: 100 });
  await s.drain();
  await s.db.query(`delete from net.requests where not processed`);
  await s.db.query(`select public.ride24_partner_response_reminders()`);
  await s.db.query(`delete from net.requests where not processed`);              // dispatch lost
  await s.db.query(`update public.partner_app_notifications set created_at = now() - interval '10 minutes' where booking_id = $1 and type like 'response_reminder%'`, [lost]);
  await s.db.query(`update public.ride24_push_settings set value = 'off' where key = 'partner_response_reminders'`);
  await s.db.query(`select public.ride24_push_recover()`);
  await s.drain();
  assert.deepEqual((await s.ledger(`type = 'response_reminder_2h' and booking_id = $1`, [lost])).map((r) => r.skip_reason), ['REMINDER_SCOPE']);
  assert.ok(id);
});
