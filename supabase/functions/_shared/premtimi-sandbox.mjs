// All entry points are server-side. Never accept a host from an offer or booking.
import {PREMTIMI_SANDBOX_BASE} from './premtimi-environment.mjs';
const referencePath = reference => {
  if (typeof reference !== 'string' || !/^[a-z0-9_-]{1,64}$/i.test(reference)) throw Error('INVALID_REFERENCE');
  return 'bookings/' + encodeURIComponent(reference);
};

export class PremtimiError extends Error {
  constructor(status, result, retryAfter) {
    super('Premtimi HTTP ' + status);
    this.status = status;
    this.reason = result?.reason;
    this.expectedTotal = result?.expected_total;
    this.offer = result?.offer;
    this.fields = Object.keys(result?.errors ?? {});
    this.retryAfter = retryAfter;
  }
}

export function premtimiSandbox(token, transport = fetch) {
  return premtimiApi(PREMTIMI_SANDBOX_BASE, token, transport, 'PREMTIMI_SANDBOX_API_KEY_REQUIRED');
}

// Environment-bound client. `environment` must come from premtimiEnvironment().
export function premtimiClient(environment, transport = fetch) {
  if (!environment?.base || !environment.token) throw Error('PREMTIMI_ENVIRONMENT_REQUIRED');
  return premtimiApi(environment.base, environment.token, transport, 'PREMTIMI_API_KEY_REQUIRED');
}

function premtimiApi(root, token, transport, missing) {
  if (typeof token !== 'string' || !token.trim()) throw Error(missing);
  const base = root.replace(/\/+$/, '') + '/';
  async function call(method, path, body, query) {
    const url = new URL(path, base);
    if (query) url.search = new URLSearchParams(query).toString();
    const headers = {Authorization: 'Bearer ' + token, Accept: 'application/json'};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    for (let attempt = 0; ; attempt++) {
      const response = await transport(url, {method, headers, redirect: 'error',
        signal: AbortSignal.timeout(9000), body: JSON.stringify(body)});
      const retry = response.headers.get('Retry-After');
      const seconds = retry && /^\d+$/.test(retry) ? Number(retry) : null;
      const result = await response.json().catch(() => null);
      if (response.ok) {
        if (result?.data == null) throw Error('INVALID_PREMTIMI_RESPONSE');
        return result;
      }
      const busy = response.status === 409 && result?.reason === 'busy';
      if (attempt === 0 && (response.status === 429 || busy) && seconds !== null && seconds <= 5) {
        await new Promise(resolve => setTimeout(resolve, seconds * 1000));
        continue;
      }
      throw new PremtimiError(response.status, result, seconds);
    }
  }
  return {
    ping: () => call('GET', 'ping'),
    locations: () => call('GET', 'locations'),
    vehicles: () => call('GET', 'vehicles'),
    extras: () => call('GET', 'extras'),
    offers: request => call('POST', 'offers', request),
    create: request => call('POST', 'bookings', request),
    booking: ref => call('GET', referencePath(ref)),
    change: (ref, times) => {
      if (!Object.keys(times).length || Object.keys(times).some(k => !['pickup_at','return_at'].includes(k)))
        throw Error('UNSUPPORTED_BOOKING_CHANGE');
      return call('PATCH', referencePath(ref), times);
    },
    cancel: ref => call('POST', referencePath(ref) + '/cancel'),
    async *changes(checkpoint) {
      const since = new Date(Date.parse(checkpoint) - 600000).toISOString();
      const query = {changed_since: since};
      const cursors = new Set();
      do {
        const page = await call('GET', 'bookings', undefined, query);
        if (!Array.isArray(page.data)) throw Error('INVALID_BOOKING_PAGE');
        yield* page.data;
        if (page.next_cursor === null) return;
        if (typeof page.next_cursor !== 'string' || !page.next_cursor || cursors.has(page.next_cursor))
          throw Error('INVALID_BOOKING_CURSOR');
        cursors.add(page.next_cursor);
        query.cursor = page.next_cursor;
      } while (true);
    }
  };
}

// Use the supplier's period price, which already includes Kasko and border fees.
export function supplierTotal(offer, selections) {
  if (!offer?.available || offer.currency !== 'EUR' || !Number.isFinite(offer.total) || offer.total < 0)
    throw Error('INVALID_OFFER');
  let cents = Math.round(offer.total * 100);
  const seen = new Set();
  for (const {code, quantity} of selections) {
    const maximum = {child_seat:4, additional_driver:1, roof_box:1}[code];
    if (typeof maximum !== 'number' || seen.has(code) || !Number.isInteger(quantity) || quantity < 0 || quantity > maximum)
      throw Error('INVALID_EXTRA');
    seen.add(code);
    if (code === 'roof_box' && quantity) {
      const amount = offer.extras?.find(e => e.code === code)?.price_for_rental;
      if (!Number.isFinite(amount) || amount < 0) throw Error('EXTRA_NOT_QUOTED');
      cents += Math.round(amount * 100) * quantity;
    }
  }
  return cents / 100;
}

export async function verifiedPremtimiEvent(secret, headers, raw, now = Date.now()) {
  const timestamp = headers.get('X-Timestamp');
  const signature = headers.get('X-Signature');
  if (!secret || !/^\d{10}$/.test(timestamp ?? '') || Math.abs(now / 1000 - Number(timestamp)) > 300 ||
      !/^sha256=[a-f0-9]{64}$/.test(signature ?? '')) throw Error('INVALID_SIGNATURE');
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), {name:'HMAC', hash:'SHA-256'}, false, ['verify']);
  const prefix = encoder.encode(timestamp + '.');
  const message = new Uint8Array(prefix.length + raw.length);
  message.set(prefix);
  message.set(raw, prefix.length);
  const bytes = Uint8Array.from(signature.slice(7).match(/../g), hex => parseInt(hex, 16));
  if (!await crypto.subtle.verify('HMAC', key, bytes, message)) throw Error('INVALID_SIGNATURE');
  const event = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(raw));
  const booking = event.booking;
  if (!Number.isSafeInteger(event.id) || String(event.id) !== headers.get('X-Webhook-Id') ||
      !booking?.reference || !booking.partner_reference || !Number.isFinite(Date.parse(booking.changed_at)) ||
      !['pending','confirmed','rejected','expired','cancelled','picked_up','completed'].includes(booking.status))
    throw Error('INVALID_EVENT');
  return {id:event.id, booking};
}
