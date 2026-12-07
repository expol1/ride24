// Rent a Car Zone webhook verification. Pure functions, no I/O.
// Signature: hex HMAC-SHA256 of `${X-Rcz-Timestamp}.${raw body}` with the
// whsec_ secret, sent as X-Rcz-Signature: sha256=<hex>. Compared in constant
// time (crypto.subtle.verify). Timestamp must be within 5 minutes.

export const RCZ_WEBHOOK_EVENTS = Object.freeze(['booking.created', 'booking.confirmed', 'booking.updated',
  'booking.cancelled', 'booking.started', 'booking.completed', 'booking.no_show', 'ping']);
export const RCZ_WEBHOOK_MAX_BYTES = 65536;
export const RCZ_WEBHOOK_TOLERANCE_SECONDS = 300;
const STATUSES = ['pending', 'confirmed', 'active', 'completed', 'cancelled', 'no_show'];
const REFERENCE = /^R24-RCZT?-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export class RczWebhookError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}
const reject = (code, status = 400) => { throw new RczWebhookError(code, status); };

export async function rczSignature(secret, timestamp, raw) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  const prefix = encoder.encode(timestamp + '.');
  const message = new Uint8Array(prefix.length + raw.length);
  message.set(prefix); message.set(raw, prefix.length);
  return Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', key, message)), b => b.toString(16).padStart(2, '0')).join('');
}

export async function verifyRczWebhook(secret, headers, raw, nowMs = Date.now()) {
  if (typeof secret !== 'string' || !/^whsec_\S{8,}$/.test(secret)) reject('WEBHOOK_SECRET_UNAVAILABLE', 503);
  if (!(raw instanceof Uint8Array) || raw.length === 0) reject('EMPTY_BODY');
  if (raw.length > RCZ_WEBHOOK_MAX_BYTES) reject('BODY_TOO_LARGE', 413);
  const timestamp = headers.get('X-Rcz-Timestamp') ?? '';
  const signature = headers.get('X-Rcz-Signature') ?? '';
  // Replay window: a captured message cannot be re-sent after 5 minutes;
  // within the window the delivery id deduplicates it.
  if (!/^\d{9,11}$/.test(timestamp) || Math.abs(nowMs / 1000 - Number(timestamp)) > RCZ_WEBHOOK_TOLERANCE_SECONDS)
    reject('INVALID_SIGNATURE', 401);
  if (!/^sha256=[a-f0-9]{64}$/.test(signature)) reject('INVALID_SIGNATURE', 401);
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), {name: 'HMAC', hash: 'SHA-256'}, false, ['verify']);
  const prefix = encoder.encode(timestamp + '.');
  const message = new Uint8Array(prefix.length + raw.length);
  message.set(prefix); message.set(raw, prefix.length);
  const bytes = Uint8Array.from(signature.slice(7).match(/../g), hex => parseInt(hex, 16));
  if (!await crypto.subtle.verify('HMAC', key, bytes, message)) reject('INVALID_SIGNATURE', 401);

  let event;
  try { event = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(raw)); } catch { reject('INVALID_JSON'); }
  const delivery = headers.get('X-Rcz-Delivery') ?? '';
  if (typeof event?.id !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(event.id) || event.id !== delivery) reject('INVALID_DELIVERY_ID');
  if (!RCZ_WEBHOOK_EVENTS.includes(event.event) || headers.get('X-Rcz-Event') !== event.event) reject('UNKNOWN_EVENT');
  const createdAt = Date.parse(event.createdAtUtc);
  if (!Number.isFinite(createdAt)) reject('INVALID_EVENT_TIME');
  const base = {id: event.id, event: event.event, createdAtUtc: new Date(createdAt).toISOString(),
    attempt: Number.isInteger(event.attempt) ? event.attempt : null,
    changedBy: ['partner', 'supplier'].includes(event.changedBy) ? event.changedBy : null};
  if (event.event === 'ping') {
    if (event.booking !== null && event.booking !== undefined) reject('INVALID_PING');
    return {...base, booking: null};
  }
  const b = event.booking;
  const reference = typeof b?.partnerReference === 'string' ? REFERENCE.exec(b.partnerReference) : null;
  // Only Ride24 references of this integration are ever accepted; a message
  // about any other reference cannot touch another partner's booking.
  if (!reference) reject('FOREIGN_REFERENCE', 422);
  if (typeof b.bookingNumber !== 'string' || !/^[A-Za-z0-9-]{1,40}$/.test(b.bookingNumber)) reject('INVALID_BOOKING_NUMBER');
  if (!STATUSES.includes(b.status)) reject('INVALID_STATUS');
  const test = b.partnerReference.toUpperCase().startsWith('R24-RCZT-');
  if (typeof b.test === 'boolean' && b.test !== test) reject('ENVIRONMENT_MISMATCH', 422);
  return {...base, booking: {bookingNumber: b.bookingNumber, partnerReference: b.partnerReference,
    ride24BookingId: reference[1].toLowerCase(), status: b.status, environment: test ? 'test' : 'live',
    total: typeof b.total === 'number' ? b.total : null, currency: typeof b.currency === 'string' ? b.currency : null}};
}
