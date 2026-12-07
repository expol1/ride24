// LOCAL TEST ONLY: in-process SIMULATION of the Stripe SDK methods Ride24 uses
// (checkout.sessions.create/retrieve, webhooks.constructEvent[Async],
// refunds.create/list/retrieve, paymentIntents.retrieve). Mapped in place of
// `npm:stripe` / `esm.sh/stripe` by the local function host's import map, so
// the real Ride24 function code runs unchanged. Never contacts Stripe.
// Accepts only sk_test_ keys. Idempotency keys behave like Stripe's: the same
// key returns the same object. A real Stripe TEST run replaces this file.

type Json = Record<string, any>;
const g = globalThis as any;
export const sim: {sessions: Map<string, Json>; refunds: Json[]; idempotency: Map<string, Json>; intents: Map<string, Json>; seq: number; calls: string[]} =
  g.__ride24StripeSimulator ??= {sessions: new Map(), refunds: [], idempotency: new Map(), intents: new Map(), seq: 0, calls: []};

const id = (prefix: string) => `${prefix}_sim${Date.now().toString(36)}${(++sim.seq).toString(36)}`;
const clone = <T>(v: T): T => structuredClone(v);
class StripeSimError extends Error {
  type = 'StripeInvalidRequestError'; statusCode: number; code: string;
  constructor(code: string, status = 400) { super(code); this.code = code; this.statusCode = status; }
}

function once(key: string | undefined, make: () => Json) {
  if (key && sim.idempotency.has(key)) return clone(sim.idempotency.get(key)!);
  const value = make();
  if (key) sim.idempotency.set(key, value);
  return clone(value);
}

async function hmacHex(secret: string, payload: string) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(payload)))].map(b => b.toString(16).padStart(2, '0')).join('');
}
// Same scheme as Stripe: header "t=<unix>,v1=<hex HMAC-SHA256(secret, `${t}.${raw}`)>", 300 s tolerance.
export async function signStripeEvent(secret: string, raw: string, t = Math.floor(Date.now() / 1000)) {
  return `t=${t},v1=${await hmacHex(secret, `${t}.${raw}`)}`;
}
async function verify(raw: string | Uint8Array, header: string, secret: string) {
  const body = typeof raw === 'string' ? raw : new TextDecoder().decode(raw);
  const parts = Object.fromEntries(String(header ?? '').split(',').map(p => p.split('=', 2)));
  const t = Number(parts.t);
  if (!secret || !Number.isFinite(t) || Math.abs(Date.now() / 1000 - t) > 300) throw new StripeSimError('signature_verification_failed');
  const expected = await hmacHex(secret, `${t}.${body}`);
  if (typeof parts.v1 !== 'string' || parts.v1.length !== expected.length) throw new StripeSimError('signature_verification_failed');
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ parts.v1.charCodeAt(i);
  if (diff) throw new StripeSimError('signature_verification_failed');
  return JSON.parse(body);
}

// Test driver: the customer pays the session (card 4242 equivalent).
export function simPaySession(sessionId: string) {
  const s = sim.sessions.get(sessionId);
  if (!s) throw new StripeSimError('resource_missing', 404);
  if (s.payment_status !== 'paid') {
    const intent = id('pi');
    sim.intents.set(intent, {id: intent, object: 'payment_intent', amount: s.amount_total, amount_received: s.amount_total, currency: s.currency, status: 'succeeded'});
    Object.assign(s, {payment_status: 'paid', status: 'complete', payment_intent: intent});
  }
  return clone(s);
}
export function simExpireSession(sessionId: string) {
  const s = sim.sessions.get(sessionId);
  if (!s) throw new StripeSimError('resource_missing', 404);
  Object.assign(s, {status: 'expired'});
  return clone(s);
}
export function simEvent(type: string, object: Json) {
  return {id: id('evt'), object: 'event', type, livemode: false, created: Math.floor(Date.now() / 1000), data: {object: clone(object)}};
}

export default class Stripe {
  constructor(key: string | undefined, _options?: unknown) {
    if (!/^sk_test_/.test(String(key ?? ''))) throw new Error('STRIPE_SIMULATOR_REQUIRES_TEST_KEY');
  }
  checkout = {sessions: {
    create: async (p: Json, opts?: {idempotencyKey?: string}) => {
      sim.calls.push('checkout.sessions.create');
      return once(opts?.idempotencyKey, () => {
        const amount = (p.line_items ?? []).reduce((n: number, l: Json) => n + Number(l.price_data?.unit_amount) * Number(l.quantity ?? 1), 0);
        if (p.mode !== 'payment' || !Number.isSafeInteger(amount) || amount <= 0) throw new StripeSimError('parameter_invalid');
        const s = {id: id('cs_test'), object: 'checkout.session', mode: p.mode, status: 'open', payment_status: 'unpaid', livemode: false,
          currency: p.line_items[0].price_data.currency, amount_total: amount, metadata: clone(p.metadata ?? {}),
          client_reference_id: p.client_reference_id ?? null, payment_intent: null, expires_at: p.expires_at ?? null,
          url: 'https://checkout.stripe.invalid/simulated'};
        sim.sessions.set(s.id, s);
        return s;
      });
    },
    retrieve: async (sessionId: string) => {
      sim.calls.push('checkout.sessions.retrieve');
      const s = sim.sessions.get(sessionId);
      if (!s) throw new StripeSimError('resource_missing', 404);
      return clone(s);
    },
  }};
  webhooks = {
    constructEventAsync: (raw: string | Uint8Array, header: string, secret: string) => verify(raw, header, secret),
    constructEvent: () => { throw new Error('use constructEventAsync in Deno'); },
  };
  paymentIntents = {retrieve: async (intent: string) => {
    const pi = sim.intents.get(intent);
    if (!pi) throw new StripeSimError('resource_missing', 404);
    return clone(pi);
  }};
  refunds = {
    create: async (p: Json, opts?: {idempotencyKey?: string}) => {
      sim.calls.push('refunds.create');
      return once(opts?.idempotencyKey, () => {
        const pi = sim.intents.get(p.payment_intent);
        if (!pi) throw new StripeSimError('resource_missing', 404);
        const refunded = sim.refunds.filter(r => r.payment_intent === pi.id && r.status === 'succeeded').reduce((n, r) => n + r.amount, 0);
        const amount = p.amount ?? pi.amount_received - refunded;
        if (!Number.isSafeInteger(amount) || amount <= 0 || refunded + amount > pi.amount_received) throw new StripeSimError('charge_already_refunded');
        const r = {id: id('re'), object: 'refund', status: 'succeeded', amount, currency: pi.currency, payment_intent: pi.id,
          metadata: clone(p.metadata ?? {}), reason: p.reason ?? null};
        sim.refunds.push(r);
        return r;
      });
    },
    list: async (p: Json) => {
      sim.calls.push('refunds.list');
      return {object: 'list', has_more: false, data: clone(sim.refunds.filter(r => !p?.payment_intent || r.payment_intent === p.payment_intent))};
    },
    retrieve: async (refundId: string) => {
      const r = sim.refunds.find(x => x.id === refundId);
      if (!r) throw new StripeSimError('resource_missing', 404);
      return clone(r);
    },
  };
}
