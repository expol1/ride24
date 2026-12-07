// Rent a Car Zone Partner API v1 client. Server-side only.
// The key is sent only in the Authorization header and never logged,
// stored in results or included in error messages.

const MAX_BODY_BYTES = 2_000_000;
const BOOKING_NUMBER = /^[A-Za-z0-9-]{1,40}$/;

// Supplier limits per key per minute: offers/quote 120, bookings/cancel 20,
// everything else 120. Ride24 stays below them with a safety margin.
export const RCZ_RATE_LIMITS = Object.freeze({search: 100, booking: 16, other: 100});

export class RczError extends Error {
  constructor(status, body, retryAfter = null) {
    const code = typeof body?.error?.code === 'string' && /^[a-z_]{2,60}$/.test(body.error.code)
      ? body.error.code : (status === 0 ? 'network_error' : 'http_' + status);
    super('RCZ_API_' + code.toUpperCase());
    this.name = 'RczError';
    this.status = status;
    this.code = code;
    this.field = typeof body?.error?.field === 'string' ? body.error.field.slice(0, 80) : null;
    this.traceId = typeof body?.traceId === 'string' ? body.traceId.slice(0, 80) : null;
    this.quote = body?.quote && typeof body.quote === 'object' ? body.quote : null;
    this.retryAfter = retryAfter;
  }
}

// Sliding one-minute window per category, shared by all calls in this
// isolate. Waits (bounded) instead of sending a request that would be 429.
export function rczRateLimiter(limits = RCZ_RATE_LIMITS, now = () => Date.now(),
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  const windows = {search: [], booking: [], other: []};
  return async function acquire(category, maxWaitMs = 5000) {
    const list = windows[category] ?? windows.other;
    const limit = limits[category] ?? limits.other;
    const started = now();
    while (true) {
      const t = now();
      while (list.length && t - list[0] >= 60_000) list.shift();
      if (list.length < limit) { list.push(t); return; }
      const wait = 60_000 - (t - list[0]) + 5;
      if (t - started + wait > maxWaitMs) throw new RczError(429, {error: {code: 'rate_limited'}}, Math.ceil(wait / 1000));
      await sleep(wait);
    }
  };
}
const sharedLimiter = rczRateLimiter();

function categoryOf(method, path) {
  if (path === 'offers' || path === 'quote') return 'search';
  if (method === 'POST' && (path === 'bookings' || /^bookings\/[^/]+\/cancel$/.test(path))) return 'booking';
  return 'other';
}

function bookingPath(bookingNumber) {
  if (typeof bookingNumber !== 'string' || !BOOKING_NUMBER.test(bookingNumber)) throw Error('RCZ_BOOKING_NUMBER_INVALID');
  return 'bookings/' + encodeURIComponent(bookingNumber);
}

// environment: the object returned by rczEnvironment() (base + token).
export function rczClient(environment, {
  transport = fetch, limiter = sharedLimiter, sleep = ms => new Promise(r => setTimeout(r, ms)),
  timeoutMs = 9000, bookingTimeoutMs = 15000,
} = {}) {
  if (!environment?.base || typeof environment.token !== 'string' || !environment.token)
    throw Error('RCZ_ENVIRONMENT_REQUIRED');
  const base = environment.base.replace(/\/+$/, '') + '/';
  const token = environment.token;

  async function once(method, path, body, query, timeout) {
    const url = new URL(path, base);
    if (url.origin + '/' !== new URL(base).origin + '/' || !url.href.startsWith(base)) throw Error('RCZ_PATH_INVALID');
    if (query) url.search = new URLSearchParams(Object.entries(query)
      .filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])).toString();
    const headers = {Authorization: 'Bearer ' + token, Accept: 'application/json'};
    const init = {method, headers, redirect: 'error', signal: AbortSignal.timeout(timeout)};
    if (method === 'POST') {
      // The supplier (IIS) answers 411 to a POST without Content-Length.
      if (body === undefined) init.body = '';
      else { headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
    }
    let response;
    try { response = await transport(url, init); }
    catch { throw new RczError(0, null); }
    const retry = response.headers.get('Retry-After');
    const seconds = retry && /^\d{1,4}$/.test(retry) ? Number(retry) : null;
    const text = await response.text().catch(() => '');
    if (text.length > MAX_BODY_BYTES) throw new RczError(response.status, {error: {code: 'response_too_large'}});
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (response.ok) {
      if (!json || typeof json !== 'object') throw new RczError(response.status, {error: {code: 'invalid_response'}});
      return {status: response.status, data: json};
    }
    throw new RczError(response.status, json, seconds);
  }

  // retryable: true only for calls that are safe to repeat (reads, quotes,
  // booking with the same partnerReference, cancel).
  async function call(method, path, {body, query, retryable = true, attempts = 3} = {}) {
    const category = categoryOf(method, path.split('?')[0]);
    const timeout = category === 'booking' ? bookingTimeoutMs : timeoutMs;
    let lastError;
    for (let attempt = 0; attempt < attempts; attempt++) {
      await limiter(category);
      try {
        return await once(method, path, body, query, timeout);
      } catch (error) {
        lastError = error;
        if (!(error instanceof RczError)) throw error;
        const shapedRefusal = error.status >= 400 && error.status < 500 && error.status !== 429;
        if (shapedRefusal || !retryable || attempt === attempts - 1) throw error;
        if (error.status === 429) {
          // Honour Retry-After, but never hold a customer request for long.
          if (error.retryAfter === null || error.retryAfter > 5) throw error;
          await sleep(error.retryAfter * 1000);
          continue;
        }
        // Network error, timeout or a 5xx fault: controlled backoff.
        if (error.status === 0 || error.status >= 500) { await sleep(500 * 2 ** attempt); continue; }
        throw error;
      }
    }
    throw lastError;
  }

  return {
    ping: () => call('GET', 'ping'),
    locations: (lang = 'en') => call('GET', 'locations', {query: {lang, currency: 'EUR'}}),
    extras: (lang = 'en') => call('GET', 'extras', {query: {lang, currency: 'EUR'}}),
    terms: (lang = 'en') => call('GET', 'terms', {query: {lang, currency: 'EUR'}}),
    offers: query => call('GET', 'offers', {query: {currency: 'EUR', ...query}}),
    quote: body => call('POST', 'quote', {body}),
    // Same partnerReference on every retry: the supplier never makes a second booking.
    createBooking: body => {
      if (typeof body?.partnerReference !== 'string' || !body.partnerReference) throw Error('RCZ_PARTNER_REFERENCE_REQUIRED');
      return call('POST', 'bookings', {body});
    },
    booking: bookingNumber => call('GET', bookingPath(bookingNumber)),
    cancel: bookingNumber => call('POST', bookingPath(bookingNumber) + '/cancel'),
  };
}
