// Ride24 push notifications — shared, pure delivery rules for client-push and
// partner-push. No I/O here: every function is deterministic for a given
// `now`, so the rules are unit-tested without Firebase or Supabase.
//
// Guarantees implemented with these helpers:
//  * freshness   — a push is sent only if the booking is STILL in the state the
//                  notification announces (re-checked at send time);
//  * TTL         — FCM keeps an undelivered message only while it is still true
//                  (deadline-bound for actionable messages, never FCM's 28-day
//                  default);
//  * dedup       — one delivery per notification (push_deliveries.dedup_key)
//                  plus an on-device collapse key / tag per booking+type;
//  * isolation   — sandbox / certification bookings never reach a device;
//  * diagnostics — FCM errors are classified without logging tokens.

export const MAX_TTL_SECONDS = 24 * 3600;
export const INFO_TTL_SECONDS = 12 * 3600;
export const MIN_TTL_SECONDS = 60;

export const CLIENT_TYPES = Object.freeze([
  "payment_required",
  "booking_rejected",
  "booking_confirmed",
  "booking_cancelled",
]);

export const PARTNER_TYPES = Object.freeze([
  "new_booking",
  "paid",
  "cancelled",
  "expired",
  "payment_expired",
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const isUuid = (v) => typeof v === "string" && UUID_RE.test(v.trim());

function ms(value) {
  if (value === null || value === undefined || value === "") return null;
  const t = Date.parse(String(value));
  return Number.isFinite(t) ? t : null;
}

// Earliest of the given timestamps (ignores empty/invalid values).
/** @param {...unknown} values @returns {number | null} */
export function earliestDeadline(...values) {
  const list = values.map(ms).filter((x) => x !== null);
  return list.length ? Math.min(...list) : null;
}

// TTL in seconds for FCM `android.ttl`. With a deadline the message must not
// outlive it; returns 0 when the deadline has already passed (caller skips).
/** @param {{deadlineMs?: number | null, now?: number, cap?: number}} [opts] */
export function ttlSeconds({ deadlineMs = null, now = Date.now(), cap = INFO_TTL_SECONDS } = {}) {
  const max = Math.min(Math.max(Math.floor(cap), MIN_TTL_SECONDS), MAX_TTL_SECONDS);
  if (deadlineMs === null || deadlineMs === undefined) return max;
  const left = Math.floor((deadlineMs - now) / 1000);
  if (left <= 0) return 0;
  return Math.max(Math.min(left, max), Math.min(MIN_TTL_SECONDS, left));
}

// Sandbox / certification data must never notify a real device.
// Markers used across Ride24 integrations: reservation codes R24-SBX-*,
// certification drivers @example.invalid (Premtimi/Caravel sandbox rule),
// and API quotes/workflows tagged environment "sandbox".
/** @param {any} booking @param {any} [workflow] */
export function isSandboxBooking(booking, workflow = null) {
  if (!booking) return false;
  const code = String(booking.reservation_code ?? "").toUpperCase();
  if (code.startsWith("R24-SBX") || code.includes("-SBX-")) return true;
  const email = String(booking.client_email ?? "").trim().toLowerCase();
  if (email.endsWith("@example.invalid") || email.endsWith(".invalid")) return true;
  const env = workflow?.prepared_quote?.environment ?? workflow?.prepared_quote?.provider_quote_data?.environment;
  if (typeof env === "string" && env.toLowerCase() === "sandbox") return true;
  return false;
}

/** @typedef {{ok: true, ttl: number, reason?: undefined} | {ok: false, reason: string, ttl?: undefined}} Freshness */

// Client notifications: is the announced state still true right now?
// Returns { ok: true, ttl } or { ok: false, reason }.
/**
 * @param {string} type
 * @param {any} booking
 * @param {{clientId?: string | null, now?: number}} [opts]
 * @returns {Freshness}
 */
export function clientFreshness(type, booking, { clientId, now = Date.now() } = {}) {
  if (!CLIENT_TYPES.includes(type)) return { ok: false, reason: "TYPE" };
  if (!booking) return { ok: false, reason: "BOOKING_NOT_FOUND" };
  if (clientId && booking.client_id !== clientId) return { ok: false, reason: "CLIENT_MISMATCH" };
  if (isSandboxBooking(booking)) return { ok: false, reason: "SANDBOX" };
  const status = String(booking.status ?? "");
  switch (type) {
    case "payment_required": {
      if (!["accepted", "awaiting_payment"].includes(status)) return { ok: false, reason: "STALE_STATUS" };
      const deadline = earliestDeadline(booking.payment_deadline, booking.expires_at);
      const ttl = ttlSeconds({ deadlineMs: deadline, now, cap: MAX_TTL_SECONDS });
      if (ttl === 0) return { ok: false, reason: "PAYMENT_DEADLINE_PASSED" };
      return { ok: true, ttl };
    }
    case "booking_rejected":
      if (status !== "rejected") return { ok: false, reason: "STALE_STATUS" };
      return { ok: true, ttl: ttlSeconds({ now }) };
    case "booking_confirmed":
      if (status !== "paid" || booking.cancelled_at) return { ok: false, reason: "STALE_STATUS" };
      return { ok: true, ttl: ttlSeconds({ now }) };
    case "booking_cancelled":
      if (status !== "cancelled") return { ok: false, reason: "STALE_STATUS" };
      return { ok: true, ttl: ttlSeconds({ now }) };
  }
  return { ok: false, reason: "TYPE" };
}

// Partner notifications: booking must still belong to the notified partner and
// be in the announced status. A new request is pushed only while the partner
// can still answer it (partner_response_deadline).
/**
 * @param {string} type
 * @param {any} booking
 * @param {{partnerId?: string | null, now?: number}} [opts]
 * @returns {Freshness}
 */
export function partnerFreshness(type, booking, { partnerId, now = Date.now() } = {}) {
  if (!PARTNER_TYPES.includes(type)) return { ok: false, reason: "TYPE" };
  if (!booking) return { ok: false, reason: "BOOKING_NOT_FOUND" };
  if (!partnerId || booking.partner_id !== partnerId) return { ok: false, reason: "PARTNER_MISMATCH" };
  if (isSandboxBooking(booking)) return { ok: false, reason: "SANDBOX" };
  const status = String(booking.status ?? "");
  const expected = type === "new_booking" ? "pending" : type;
  if (status !== expected) return { ok: false, reason: "STALE_STATUS" };
  if (type === "new_booking") {
    const deadline = earliestDeadline(booking.partner_response_deadline, booking.expires_at);
    const ttl = ttlSeconds({ deadlineMs: deadline, now, cap: MAX_TTL_SECONDS });
    if (ttl === 0) return { ok: false, reason: "RESPONSE_DEADLINE_PASSED" };
    return { ok: true, ttl };
  }
  return { ok: true, ttl: ttlSeconds({ now }) };
}

// Optional partner types beyond new_booking are opt-in (the partner Android app
// renders data-only messages itself; enable a type only after app acceptance).
// PARTNER_PUSH_STATUS_TYPES="paid,cancelled" (comma list) or "all".
/** @param {string} type @param {string} [envValue] */
export function partnerTypeEnabled(type, envValue = "") {
  if (type === "new_booking") return true;
  const list = String(envValue ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  return list.includes("all") || list.includes(type);
}

// Stable identifiers for de-duplication.
export const collapseKey = (type, bookingId) => `${type}:${bookingId || "none"}`.slice(0, 64);
export const notificationTag = (type, bookingId) => `r24-${type}-${bookingId || "none"}`.slice(0, 64);

// Deep-link contract (additive data keys; existing keys are unchanged).
/** @param {"client" | "partner"} audience @param {string} bookingId @returns {Record<string, string>} */
export function deepLinkData(audience, bookingId) {
  const id = isUuid(bookingId) ? bookingId.trim() : "";
  if (audience === "partner") {
    return {
      screen: id ? "partner_booking_details" : "partner_bookings",
      deep_link: id ? `ride24://partner/bookings/${id}` : "ride24://partner/bookings",
    };
  }
  return {
    screen: id ? "booking_details" : "bookings",
    deep_link: id ? `ride24://client/bookings/${id}` : "ride24://client/bookings",
    web_url: "https://ride24.pl/klient.html",
  };
}

// FCM v1 error classification (no token in output).
// invalidToken: the device token is dead and may be deleted.
// retryable:    FCM did NOT accept the message (429 quota, 503 unavailable),
//               so sending again cannot create a duplicate.
// uncertain:    FCM may or may not have accepted it (500/502/504, other 5xx).
//               Never retried, neither in-call nor by ride24_push_recover.
/** @param {number} status @param {any} payload */
export function classifyFcmError(status, payload) {
  const err = payload && typeof payload === "object" ? payload.error : null;
  const message = typeof err?.message === "string" ? err.message : "";
  let code = null;
  for (const d of Array.isArray(err?.details) ? err.details : []) {
    if (d && typeof d.errorCode === "string") { code = d.errorCode; break; }
  }
  code = code || (typeof err?.status === "string" ? err.status : null) || `HTTP_${status}`;
  const tokenInvalidMessage = /registration token|not a valid fcm registration token/i.test(message);
  const invalidToken = code === "UNREGISTERED" ||
    (status === 404 && code !== "SENDER_ID_MISMATCH") ||
    (code === "INVALID_ARGUMENT" && tokenInvalidMessage);
  const retryable = !invalidToken &&
    (status === 429 || status === 503 || code === "UNAVAILABLE" || code === "QUOTA_EXCEEDED");
  const uncertain = !invalidToken && !retryable && status >= 500;
  return { code: String(code).slice(0, 60), invalidToken, retryable, uncertain };
}

// A request that threw (network error, connection reset, timeout) has an
// unknown outcome: FCM may already have delivered it.
/** @param {unknown} error */
export function classifySendException(error) {
  const name = String(/** @type {any} */ (error)?.name ?? "");
  const code = name === "TimeoutError" || name === "AbortError" ? "TIMEOUT" : "NETWORK_ERROR";
  return { code, invalidToken: false, retryable: false, uncertain: true };
}

export const FCM_REQUEST_TIMEOUT_MS = 10_000;

// Delivery outcome for push_deliveries.status. "uncertain" wins over
// everything except a clean send: such a delivery is never retried.
/** @param {{devices: number, sent: number, failed: number, uncertain?: number}} counts */
export function deliveryStatus({ devices, sent, failed, uncertain = 0 }) {
  if (!devices) return "no_devices";
  if (uncertain > 0) return "uncertain";
  if (sent > 0 && failed === 0) return "sent";
  if (sent > 0) return "partial";
  return "failed";
}

// Keep the newest registration per token and drop empties (defensive: the
// table already has a unique token index).
/** @template {{fcm_token?: unknown}} T @param {T[] | null | undefined} devices @returns {(T & {fcm_token: string})[]} */
export function uniqueTokens(devices) {
  const seen = new Set();
  const out = [];
  for (const d of devices ?? []) {
    const token = typeof d?.fcm_token === "string" ? d.fcm_token.trim() : "";
    if (!token || seen.has(token)) continue;
    seen.add(token);
    out.push({ ...d, fcm_token: token });
  }
  return out;
}
