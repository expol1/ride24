// LOCAL TEST ONLY: runs the REAL Ride24 Edge Function code in one Deno process
// against a LOCAL Supabase stack. Routes /functions/v1/<name> to the imported
// function handlers and forwards every other path (/rest, /auth, /storage) to
// the local stack. Never production:
//  * SUPABASE_URL must be this host on 127.0.0.1, the upstream a local port;
//  * the production project reference must not appear in any setting;
//  * outbound network: only the Rent a Car Zone TEST API (TEST key) and the
//    public NBP exchange-rate API; everything else (Stripe, e-mail, push) is blocked.
// SIMULATION layers (switched per scenario through /__sim, always reported):
//  * Stripe: tests/rentacarzone-local/stripe-simulator.ts (import map);
//  * Rent a Car Zone: optional, labelled changes of single responses
//    (agreed terms on offers, confirmed status, sold_out, lost response, price change).
//
//   deno run -A --no-lock --import-map tests/rentacarzone-local/import-map.json tests/rentacarzone-local/function-host.ts
import {sim as stripeSim, simPaySession, simExpireSession, simEvent, signStripeEvent} from './stripe-simulator.ts';

const PROD_REF = 'zwyerdeuvyzgkgwglowr';
const env = (k: string) => Deno.env.get(k) ?? '';
const HOST = new URL(env('SUPABASE_URL'));
const UPSTREAM = new URL(env('RIDE24_LOCAL_UPSTREAM'));
if (HOST.hostname !== '127.0.0.1' || UPSTREAM.hostname !== '127.0.0.1' || HOST.protocol !== 'http:' || UPSTREAM.protocol !== 'http:')
  throw Error('LOCAL_ONLY: SUPABASE_URL and RIDE24_LOCAL_UPSTREAM must be http://127.0.0.1:<port>');
for (const [k, v] of Object.entries(Deno.env.toObject())) if (v.includes(PROD_REF)) throw Error('LOCAL_ONLY: production reference in ' + k);
if (!/^sk_test_/.test(env('STRIPE_SECRET_KEY'))) throw Error('LOCAL_ONLY: Stripe TEST key (or simulator placeholder) required');
if (env('RENTACARZONE_API_LIVE_KEY')) throw Error('LOCAL_ONLY: no LIVE key in the local host');
// Defence in depth: no secret value ever reaches the host's own logs, whatever a handler prints.
const SECRET_VALUES = ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'RENTACARZONE_API_TEST_KEY', 'RENTACARZONE_WEBHOOK_SECRET',
  'RIDE24_INTERNAL_SECRET', 'SUPABASE_SERVICE_ROLE_KEY'].map(env).filter(v => v.length >= 8);
const redact = (x: unknown) => {
  let text = typeof x === 'string' ? x : x instanceof Error ? (x.stack ?? x.message) : (() => { try { return JSON.stringify(x); } catch { return String(x); } })();
  for (const v of SECRET_VALUES) text = text.split(v).join('[redacted]');
  return text;
};
for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => original(...args.map(redact));
}
// Stripe mode. "simulator" (default): import-map.json swaps the Stripe SDK for stripe-simulator.ts.
// "real": the owner's Stripe TEST account (import-map-real-stripe.json, Stripe CLI forwards webhooks).
// Never a LIVE or restricted key; the simulator placeholder is refused in real mode and the
// real SDK is refused in simulator mode, so the two can never be confused.
const STRIPE_MODE = env('RIDE24_LOCAL_STRIPE') || 'simulator';
const stripeSdk = import.meta.resolve('npm:stripe@14.0.0');
if (STRIPE_MODE === 'real') {
  if (!/^sk_test_[A-Za-z0-9]{24,}$/.test(env('STRIPE_SECRET_KEY')) || /simulator/i.test(env('STRIPE_SECRET_KEY')))
    throw Error('LOCAL_ONLY: real mode needs the owner\'s Stripe TEST secret key (sk_test_...)');
  if (!/^whsec_[A-Za-z0-9]{16,}$/.test(env('STRIPE_WEBHOOK_SECRET'))) throw Error('LOCAL_ONLY: real mode needs the Stripe CLI signing secret (whsec_...)');
  if (!stripeSdk.includes('stripe-real')) throw Error('LOCAL_ONLY: real mode must run with import-map-real-stripe.json');
  // The automatic "pending" deadline (cancel + refund) is never active in a real Stripe TEST run without separate consent.
  if (env('RENTACARZONE_PENDING_DEADLINE_HOURS') && env('RIDE24_LOCAL_PENDING_DEADLINE_CONSENT') !== 'true')
    throw Error('LOCAL_ONLY: pending deadline needs separate consent in real Stripe mode');
} else if (STRIPE_MODE !== 'simulator' || !stripeSdk.includes('stripe-simulator')) {
  throw Error('LOCAL_ONLY: simulator mode must run with import-map.json');
}

// ---- outbound network guard + Rent a Car Zone simulation layer ----
export const rczSim = {agreedTerms: false, confirmBookings: false, soldOutNext: false, dropCreateResponses: 0, priceBumpEur: 0,
  calls: [] as {method: string, path: string, status: number, simulated: string[]}[]};
const realFetch = globalThis.fetch.bind(globalThis);
const ALLOWED = new Set(['api.rentacarzone.com', 'api.nbp.pl', '127.0.0.1', ...(STRIPE_MODE === 'real' ? ['api.stripe.com'] : [])]);
globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (!ALLOWED.has(url.hostname)) throw new TypeError('BLOCKED_BY_LOCAL_HOST: ' + url.hostname);
  if (url.hostname === '127.0.0.1' && ![HOST.port, UPSTREAM.port].includes(url.port)) throw new TypeError('BLOCKED_BY_LOCAL_HOST: port ' + url.port);
  if (url.hostname !== 'api.rentacarzone.com') return realFetch(input, init);
  return rczFetch(url, input, init);
};
async function rczFetch(url: URL, input: RequestInfo | URL, init?: RequestInit) {
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const path = url.pathname.replace('/partner/v1', '');
  const simulated: string[] = [];
  const record = (r: Response) => { rczSim.calls.push({method, path, status: r.status, simulated}); return r; };
  const json = (body: unknown, status: number) => new Response(JSON.stringify(body), {status, headers: {'Content-Type': 'application/json'}});
  if (method === 'POST' && path === '/bookings' && rczSim.soldOutNext) {
    rczSim.soldOutNext = false; simulated.push('sold_out');
    return record(json({error: {code: 'sold_out', message: 'SIMULATED sold out', traceId: 'sim'}}, 409));
  }
  const real = await realFetch(input, init);
  if (method === 'POST' && path === '/bookings' && rczSim.dropCreateResponses > 0) {
    // The supplier received and processed the request; the answer is lost on the way back.
    rczSim.dropCreateResponses--; await real.body?.cancel();
    rczSim.calls.push({method, path, status: real.status, simulated: ['response_lost']});
    throw new TypeError('SIMULATED network failure after the request reached the supplier');
  }
  const text = await real.text();
  let body: any = null;
  try { body = JSON.parse(text); } catch { return record(new Response(text, {status: real.status, headers: real.headers})); }
  if (real.ok && method === 'GET' && path === '/offers' && rczSim.agreedTerms && Array.isArray(body?.offers)) {
    simulated.push('agreed_terms');
    for (const o of body.offers) { o.deposit = 0; o.insurance = 'CDW included - maximum excess EUR 200 for covered damage (SIMULATED agreed terms)'; }
  }
  if (real.ok && method === 'POST' && path === '/quote' && rczSim.priceBumpEur) {
    simulated.push('price_changed');
    body.rental = Math.round((body.rental + rczSim.priceBumpEur) * 100) / 100;
    body.total = Math.round((body.total + rczSim.priceBumpEur) * 100) / 100;
  }
  if (real.ok && method === 'GET' && /^\/bookings\/[A-Za-z0-9-]+$/.test(path) && rczSim.confirmBookings && body?.status === 'pending') {
    simulated.push('confirmed'); body.status = 'confirmed';
  }
  return record(json(body, real.status));
}

// ---- load the real function handlers ----
(globalThis as any).EdgeRuntime = {waitUntil: (p: Promise<unknown>) => { p.catch(() => undefined); }};
const handlers = new Map<string, (req: Request) => Response | Promise<Response>>();
const realServe = Deno.serve.bind(Deno);
let loading = '';
(Deno as any).serve = (...args: any[]) => {
  const h = args.find(a => typeof a === 'function') ?? args.find(a => typeof a?.handler === 'function')?.handler;
  if (!loading || !h) throw Error('unexpected Deno.serve');
  handlers.set(loading, h);
  return {finished: new Promise(() => undefined), shutdown: async () => undefined, ref() {}, unref() {}, addr: {hostname: '127.0.0.1', port: 0}};
};
const FUNCTIONS = ['search-api', 'booking-options', 'create-booking-request', 'create_checkout_session', 'stripe-webhook', 'api-booking-dispatch',
  'api-booking-status-sync', 'generate-voucher', 'client-cancel-booking', 'rentacarzone-webhook'];
for (const name of FUNCTIONS) {
  loading = name;
  await import(new URL(`../../supabase/functions/${name}/index.ts`, import.meta.url).href);
  if (!handlers.has(name)) throw Error('no handler for ' + name);
}
loading = '';

// ---- server ----
const WEBHOOK_SECRET = env('STRIPE_WEBHOOK_SECRET');
realServe({hostname: '127.0.0.1', port: Number(HOST.port), onListen: () => console.log('LOCAL_HOST_READY', HOST.port, 'stripe=' + STRIPE_MODE)}, async req => {
  const url = new URL(req.url);
  if (url.pathname === '/__local/payment-return') return paymentReturnPage(url);
  if (url.pathname.startsWith('/__sim')) {
    const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
    if (url.pathname === '/__sim/rcz') { Object.assign(rczSim, body); return Response.json({...rczSim, calls: undefined}); }
    if (url.pathname === '/__sim/state') return Response.json({rcz_calls: rczSim.calls, stripe: {sessions: [...stripeSim.sessions.values()],
      refunds: stripeSim.refunds, calls: stripeSim.calls}});
    if (url.pathname === '/__sim/rcz-cancel') {
      // Cleanup: cancel a TEST booking this run created (TEST key, R24-RCZT- reference only).
      const {clientFor, cancelRcz} = await import('../../supabase/functions/_shared/rentacarzone-fulfillment.mjs');
      const {api, environment} = clientFor({partner_id: '7fe075ea-60b1-44af-8f83-a18cd269e445', rentacarzone_environment: 'test'}, env);
      try { return Response.json(await cancelRcz(api, environment, String(body.reference ?? ''))); }
      catch (e) { return Response.json({error: e instanceof Error ? e.message : 'error'}, {status: 409}); }
    }
    if (url.pathname === '/__sim/reset') { rczSim.calls.length = 0; stripeSim.calls.length = 0; return Response.json({ok: true}); }
    if (url.pathname === '/__sim/stripe-event' && STRIPE_MODE === 'real') return new Response('real Stripe TEST mode: pay on the Stripe page (test card), the Stripe CLI delivers the webhook', {status: 409});
    if (url.pathname === '/__sim/stripe-event') {
      // Customer pays (or the session expires); deliver the signed event to the real stripe-webhook handler.
      const session = body.expire ? simExpireSession(body.session_id) : simPaySession(body.session_id);
      const event = simEvent(body.type ?? (body.expire ? 'checkout.session.expired' : 'checkout.session.completed'), session);
      const raw = JSON.stringify(event);
      const results = [];
      for (let i = 0; i < (body.deliveries ?? 1); i++) {
        const r = await handlers.get('stripe-webhook')!(new Request(new URL('/functions/v1/stripe-webhook', HOST), {method: 'POST', body: raw,
          headers: {'Content-Type': 'application/json', 'stripe-signature': await signStripeEvent(WEBHOOK_SECRET, raw)}}));
        results.push({status: r.status, text: await r.text()});
      }
      return Response.json({event_id: event.id, session, results});
    }
    return new Response('unknown', {status: 404});
  }
  const m = url.pathname.match(/^\/functions\/v1\/([A-Za-z0-9_-]+)/);
  if (m) {
    const h = handlers.get(m[1]);
    if (!h) return new Response(JSON.stringify({error: 'function not loaded locally: ' + m[1]}), {status: 404});
    try { return await h(req); } catch (e) { console.error('HANDLER_ERROR', m[1], e instanceof Error ? e.message : e); return new Response('handler error', {status: 500}); }
  }
  const target = new URL(url.pathname + url.search, UPSTREAM);
  const headers = new Headers(req.headers); headers.delete('host');
  const r = await realFetch(target, {method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : await req.arrayBuffer(), redirect: 'manual'});
  return new Response(r.body, {status: r.status, headers: r.headers});
});

// Local stand-in for https://ride24.pl/klient.html?payment=... after a Stripe TEST payment
// (real mode rewrites the return URL here). Shows the latest local API workflows.
async function paymentReturnPage(url: URL) {
  const outcome = url.searchParams.get('payment') === 'success' ? 'success' : 'cancel';
  const key = env('SUPABASE_SERVICE_ROLE_KEY');
  const r = await realFetch(new URL('/rest/v1/api_booking_workflows?select=booking_id,state,provider_reference,last_error,updated_at&order=updated_at.desc&limit=5', UPSTREAM),
    {headers: {apikey: key, Authorization: 'Bearer ' + key}}).catch(() => null);
  const rows = r?.ok ? await r.json() : [];
  const esc = (v: unknown) => String(v ?? '-').replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[c]!);
  const body = `<!doctype html><meta charset="utf-8"><title>Ride24 LOCAL – Stripe TEST</title>
<body style="font:15px system-ui;margin:2em;max-width:60em"><h1>Ride24 – środowisko LOKALNE (Stripe TEST)</h1>
<p>Wynik płatności testowej: <b>${outcome === 'success' ? 'opłacona (success)' : 'anulowana (cancel)'}</b>. To nie jest ride24.pl; żadne prawdziwe pieniądze nie zostały pobrane.</p>
<p>Stan rezerwacji ustala webhook Stripe dostarczony przez Stripe CLI. Odśwież stronę po kilku sekundach.</p>
<table border="1" cellpadding="6" style="border-collapse:collapse"><tr><th>booking_id</th><th>stan</th><th>numer partnera</th><th>uwagi</th><th>zmiana</th></tr>
${rows.map((w: any) => `<tr><td>${esc(w.booking_id)}</td><td>${esc(w.state)}</td><td>${esc(w.provider_reference)}</td><td>${esc(w.last_error)}</td><td>${esc(w.updated_at)}</td></tr>`).join('')}
</table></body>`;
  return new Response(body, {headers: {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'}});
}
