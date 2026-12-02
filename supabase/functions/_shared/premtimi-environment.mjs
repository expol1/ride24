// Premtimi environment binding. Server-side only.
//
// The environment is never chosen by a request. It is derived from three
// independent server-owned facts that must agree:
//   1. partner_api_credentials.api_url of the Premtimi partner row,
//   2. partners.api_settings.premtimi_environment ("sandbox" | "live"),
//   3. the Edge secret holding that environment's key (and, for LIVE, the
//      operator-pinned PREMTIMI_LIVE_API_URL).
// Any disagreement fails closed. A sandbox key can never reach the LIVE host,
// and the LIVE key can never reach the sandbox host.

export const PREMTIMI_PARTNER_ID = '510e5ce5-60e7-4c51-82d5-0308bcf9b446';
export const PREMTIMI_SANDBOX_BASE = 'https://sandbox.rentacarpremtimi.com/api/partner/v1';

const SANDBOX = Object.freeze({
  name: 'sandbox', provider: 'premtimi_sandbox', referencePrefix: 'R24-SBX-',
  keyEnv: 'PREMTIMI_SANDBOX_API_KEY', webhookSecretName: 'PREMTIMI_SANDBOX_WEBHOOK_SECRET',
});
const LIVE = Object.freeze({
  name: 'live', provider: 'premtimi_live', referencePrefix: 'R24-PRM-',
  keyEnv: 'PREMTIMI_LIVE_API_KEY', urlEnv: 'PREMTIMI_LIVE_API_URL',
  webhookSecretName: 'PREMTIMI_LIVE_WEBHOOK_SECRET',
});
export const PREMTIMI_ENVIRONMENTS = Object.freeze({sandbox: SANDBOX, live: LIVE});

const defaultEnv = name => (typeof Deno !== 'undefined' ? Deno.env.get(name) : undefined);
const fail = code => { throw Error(code); };
const strip = url => String(url ?? '').trim().replace(/\/+$/, '');

// LIVE origins: HTTPS on the supplier's own domain, default port, no
// credentials, query or fragment, fixed API path, never a sandbox/test host.
export function approvedLiveBase(value) {
  let url;
  try { url = new URL(strip(value)); } catch { return null; }
  const host = url.hostname.toLowerCase();
  const ownDomain = host === 'rentacarpremtimi.com' || host.endsWith('.rentacarpremtimi.com');
  const testHost = /(^|[.-])(sandbox|staging|test|dev|demo|qa)([.-]|$)/.test(host);
  if (url.protocol !== 'https:' || !ownDomain || testHost || url.port || url.username || url.password ||
      url.search || url.hash || url.pathname.replace(/\/+$/, '') !== '/api/partner/v1') return null;
  return url.origin + '/api/partner/v1';
}

// Returns the single environment the given credentials are allowed to use.
export function premtimiEnvironment(credentials, env = defaultEnv) {
  if (credentials?.partner_id !== PREMTIMI_PARTNER_ID) fail('PREMTIMI_PARTNER_MISMATCH');
  const url = strip(credentials.api_url);
  const declared = credentials.premtimi_environment ?? 'sandbox';
  const sandboxKey = env(SANDBOX.keyEnv)?.trim() || null;
  const liveKey = env(LIVE.keyEnv)?.trim() || null;
  if (sandboxKey && liveKey && sandboxKey === liveKey) fail('PREMTIMI_KEY_REUSED_ACROSS_ENVIRONMENTS');
  if (url === PREMTIMI_SANDBOX_BASE) {
    if (declared !== 'sandbox') fail('PREMTIMI_ENVIRONMENT_MISMATCH');
    if (!sandboxKey) fail('PREMTIMI_SANDBOX_API_KEY_REQUIRED');
    return {...SANDBOX, base: PREMTIMI_SANDBOX_BASE, token: sandboxKey};
  }
  const base = approvedLiveBase(url);
  if (!base || base !== url) fail('PREMTIMI_API_URL_NOT_ALLOWED');
  if (declared !== 'live') fail('PREMTIMI_ENVIRONMENT_MISMATCH');
  if (approvedLiveBase(env(LIVE.urlEnv)) !== base) fail('PREMTIMI_LIVE_URL_NOT_PINNED');
  if (!liveKey) fail('PREMTIMI_LIVE_API_KEY_REQUIRED');
  return {...LIVE, base, token: liveKey};
}

// A sandbox tariff approval cannot open airport routes after a switch to LIVE.
export function premtimiAirportRoutesEnabled(environment, env = defaultEnv) {
  const approval = env('PREMTIMI_AIRPORT_ONE_WAY_ENABLED');
  return (environment === 'sandbox' && (approval === 'true' || approval === 'sandbox')) ||
    (environment === 'live' && approval === 'live');
}

// Identity check on GET /ping. The partner must be Ride24 and, when the
// supplier reports an environment, it must match the one we expect.
export function assertPremtimiIdentity(ping, environment) {
  const data = ping?.data;
  if (data?.partner !== 'ride24') fail('PREMTIMI_PARTNER_MISMATCH');
  const reported = typeof data.environment === 'string' ? data.environment.toLowerCase() : null;
  if (reported !== null) {
    const live = ['live', 'production', 'prod'].includes(reported);
    if (live !== (environment.name === 'live')) fail('PREMTIMI_ENVIRONMENT_MISMATCH');
  }
  // Without a reported environment, the pinned host and the separate key are
  // the binding. The partner has been asked to add data.environment.
  return {partner: data.partner, environment: reported ?? 'unreported'};
}

// Paid fulfilment gates. Sandbox needs Stripe TEST and an explicit test flag.
// LIVE needs an explicit operator approval, Stripe LIVE and, while public
// sales are closed, the server-named owner account (controlled booking).
export function premtimiFulfillmentAllowed(environment, booking, env = defaultEnv) {
  const stripe = env('STRIPE_SECRET_KEY') || '';
  if (environment.name === 'sandbox')
    return env('PREMTIMI_SANDBOX_CHECKOUT_ENABLED') === 'true' && /^sk_test_/.test(stripe);
  if (environment.name !== 'live' || env('PREMTIMI_LIVE_FULFILLMENT_APPROVED') !== 'true' || !/^sk_live_/.test(stripe))
    return false;
  if (env('PREMTIMI_LIVE_PUBLIC_SALES') === 'true') return true;
  return premtimiControlledPayer(booking, env);
}

// While public sales are closed only the server-named owner account may pay.
// Switching the controlled mode off stops new entries (search, options,
// booking, checkout); an already paid controlled booking still completes.
export function premtimiControlledPayer(booking, env = defaultEnv) {
  const owner = String(env('PREMTIMI_CONTROLLED_USER_ID') || '').trim().toLowerCase();
  const client = String(booking?.client_id ?? booking?.ride24_client_id ?? '').toLowerCase();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(owner) && client === owner;
}

// Which environment a payment workflow was prepared for. A workflow prepared
// in one environment must never be created, read or cancelled in another.
export function assertPreparedEnvironment(prepared, environment) {
  if (prepared?.provider !== environment.provider ||
      !String(prepared?.request?.partner_reference || '').startsWith(environment.referencePrefix))
    fail('PREMTIMI_ENVIRONMENT_SWITCHED');
}
