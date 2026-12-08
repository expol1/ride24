// Rent a Car Zone (SERMED TRADING LTD., North Cyprus) environment binding.
// Server-side only. Independent of every other partner integration.
//
// The supplier serves TEST and LIVE from the same host; the key decides the
// mode. The environment is therefore derived from server-owned facts only:
//   1. partners.api_settings.rentacarzone_environment ("test" default | "live"),
//   2. the Edge secret of that environment (RENTACARZONE_API_TEST_KEY /
//      RENTACARZONE_API_LIVE_KEY) with the matching rcz_test_/rcz_live_ prefix,
//   3. the host pinned in this file.
// Any disagreement fails closed. A request can never choose the environment.

export const RCZ_PARTNER_ID = '7fe075ea-60b1-44af-8f83-a18cd269e445';
export const RCZ_BASE = 'https://api.rentacarzone.com/partner/v1';

const TEST = Object.freeze({
  name: 'test', provider: 'rentacarzone_test', referencePrefix: 'R24-RCZT-',
  keyEnv: 'RENTACARZONE_API_TEST_KEY', keyPattern: /^rcz_test_[A-Za-z0-9_-]{16,200}$/,
});
const LIVE = Object.freeze({
  name: 'live', provider: 'rentacarzone_live', referencePrefix: 'R24-RCZ-',
  keyEnv: 'RENTACARZONE_API_LIVE_KEY', keyPattern: /^rcz_live_[A-Za-z0-9_-]{16,200}$/,
});
export const RCZ_ENVIRONMENTS = Object.freeze({test: TEST, live: LIVE});
export const RCZ_PROVIDERS = Object.freeze([TEST.provider, LIVE.provider]);

const defaultEnv = name => (typeof Deno !== 'undefined' ? Deno.env.get(name) : undefined);
const fail = code => { throw Error(code); };

// Master switch for this partner only. Off unless explicitly "true".
// Turning it off stops search, options, booking, checkout and new supplier
// bookings for Rent a Car Zone at once; other partners are untouched.
// Reads of existing bookings and webhook recording keep working.
export function rczEnabled(env = defaultEnv) {
  return env('RENTACARZONE_ENABLED') === 'true';
}

export function isRczPartner(partnerId) {
  return String(partnerId ?? '').trim().toLowerCase() === RCZ_PARTNER_ID;
}

// Returns the single environment the partner row is allowed to use.
export function rczEnvironment(credentials, env = defaultEnv) {
  if (!isRczPartner(credentials?.partner_id)) fail('RCZ_PARTNER_MISMATCH');
  const declared = credentials.rentacarzone_environment ?? 'test';
  const environment = RCZ_ENVIRONMENTS[declared];
  if (!environment || !Object.hasOwn(RCZ_ENVIRONMENTS, declared)) fail('RCZ_ENVIRONMENT_INVALID');
  const testKey = env(TEST.keyEnv)?.trim() || null;
  const liveKey = env(LIVE.keyEnv)?.trim() || null;
  if (testKey && liveKey && testKey === liveKey) fail('RCZ_KEY_REUSED_ACROSS_ENVIRONMENTS');
  const token = environment === TEST ? testKey : liveKey;
  if (!token) fail(environment === TEST ? 'RCZ_TEST_API_KEY_REQUIRED' : 'RCZ_LIVE_API_KEY_REQUIRED');
  // A TEST key can never be used as LIVE and the other way round.
  if (!environment.keyPattern.test(token)) fail('RCZ_API_KEY_ENVIRONMENT_MISMATCH');
  return {...environment, base: RCZ_BASE, token};
}

// GET /ping identity: the key must belong to Ride24 and report the same mode.
export function assertRczIdentity(ping, environment) {
  if (String(ping?.partner ?? '').trim().toLowerCase() !== 'ride24') fail('RCZ_PARTNER_IDENTITY_MISMATCH');
  if (ping?.mode !== environment?.name) fail('RCZ_ENVIRONMENT_MISMATCH');
  return {partner: ping.partner, mode: ping.mode, apiVersion: ping.apiVersion ?? null};
}

// Customer-facing sales (search, options, booking, checkout) for this partner.
// Both the per-partner switch and the database sales flag are required. The
// database flag (partners.api_enabled) also gates the shared public search.
export function rczSalesOpen(partnerRow, env = defaultEnv) {
  return rczEnabled(env) && partnerRow?.api_enabled === true && partnerRow?.active !== false;
}

// The Ride24 production project. A TEST checkout is never possible there,
// whatever flags or keys are set.
export const RIDE24_PRODUCTION_REF = 'zwyerdeuvyzgkgwglowr';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', 'kong', 'host.docker.internal']);

// True only for a local Supabase stack, or a hosted project that is not
// production and is explicitly declared a test deployment.
export function rczTestDeployment(env = defaultEnv) {
  const raw = String(env('SUPABASE_URL') || '');
  let url;
  try { url = new URL(raw); } catch { return false; }
  if (raw.includes(RIDE24_PRODUCTION_REF)) return false;
  if (LOCAL_HOSTS.has(url.hostname) || url.hostname.endsWith('.localhost')) return true;
  return env('RIDE24_DEPLOYMENT_ENVIRONMENT') === 'test' && url.protocol === 'https:' && url.hostname.endsWith('.supabase.co');
}

// TEST checkout: every independent condition must hold, each defaulting to off.
// 1. Rent a Car Zone only (the caller passes this partner's environment),
// 2. its own master switch, 3. an explicit TEST checkout flag,
// 4. a Stripe TEST key, 5. a TEST supplier environment with a rcz_test_ key,
// 6. a local or explicitly test deployment, never the production project.
export function rczTestCheckoutAllowed(environment, env = defaultEnv) {
  return environment?.name === 'test' && environment.provider === TEST.provider &&
    typeof environment.token === 'string' && TEST.keyPattern.test(environment.token) &&
    rczEnabled(env) && env('RENTACARZONE_TEST_CHECKOUT_ENABLED') === 'true' &&
    /^sk_test_/.test(env('STRIPE_SECRET_KEY') || '') && rczTestDeployment(env);
}

// Customer-visible offers (search, options). TEST offers are shown only where a
// TEST checkout could exist (local or explicit test deployment), so the
// production site never lists TEST cars, even with every sales flag on.
export function rczOffersVisible(environment, env = defaultEnv) {
  if (environment?.name === 'live' && environment.provider === LIVE.provider) return true;
  return environment?.name === 'test' && environment.provider === TEST.provider && rczTestDeployment(env);
}

// Paid fulfilment (supplier booking after the Ride24 fee is paid).
// TEST: all TEST checkout conditions above, so a test key can never be
// reached from a real payment. LIVE: explicit operator approval and a Stripe
// LIVE key.
// LIVE: operator approval + Stripe LIVE and either public LIVE sales
// (RENTACARZONE_LIVE_PUBLIC_SALES, set only at publication) or, while public
// sales are closed, a booking of the server-named controlled owner account.
export function rczFulfillmentAllowed(environment, env = defaultEnv, payer = null) {
  if (!rczEnabled(env)) return false;
  const stripe = env('STRIPE_SECRET_KEY') || '';
  if (environment?.name === 'test') return rczTestCheckoutAllowed(environment, env);
  if (environment?.name === 'live') {
    if (env('RENTACARZONE_LIVE_FULFILLMENT_APPROVED') !== 'true' || !/^sk_live_/.test(stripe)) return false;
    if (env('RENTACARZONE_LIVE_PUBLIC_SALES') === 'true') return true;
    return rczControlledPayer(payer, env);
  }
  return false;
}

// While public sales are closed only the server-named owner account may pay.
// Switching the controlled mode off stops new entries (search, options,
// booking, checkout); an already paid controlled booking still completes.
export function rczControlledPayer(booking, env = defaultEnv) {
  const owner = String(env('RENTACARZONE_CONTROLLED_USER_ID') || '').trim().toLowerCase();
  const client = String(booking?.client_id ?? booking?.ride24_client_id ?? '').trim().toLowerCase();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(owner) && client === owner;
}

// A payment workflow prepared in one environment must never be created,
// read or cancelled in another (e.g. after a TEST -> LIVE switch).
export function assertRczPreparedEnvironment(prepared, environment) {
  if (prepared?.provider !== environment?.provider ||
      !String(prepared?.request?.partnerReference || '').startsWith(environment.referencePrefix))
    fail('RCZ_ENVIRONMENT_SWITCHED');
}

// Partner reference: the Ride24 booking id with an environment prefix.
// Unique per booking, stable across retries (idempotency key at the supplier).
export function rczPartnerReference(environment, bookingId) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(bookingId ?? '')))
    fail('RCZ_BOOKING_ID_INVALID');
  return environment.referencePrefix + String(bookingId).toLowerCase();
}

export function rczReferenceEnvironment(reference) {
  const value = String(reference ?? '');
  if (value.startsWith(TEST.referencePrefix)) return TEST;
  if (value.startsWith(LIVE.referencePrefix)) return LIVE;
  return null;
}
