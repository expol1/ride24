import { createClient } from "npm:@supabase/supabase-js@2";
import {
  classifyFcmError,
  classifySendException,
  FCM_REQUEST_TIMEOUT_MS,
  collapseKey,
  deepLinkData,
  deliveryStatus,
  isUuid,
  partnerFreshness,
  partnerTypeEnabled,
  PARTNER_REMINDER_TYPES,
  reminderScopeAllows,
  uniqueTokens,
} from "../_shared/push-delivery.mjs";
import { claimDelivery, finishDelivery } from "../_shared/push-tracking.mjs";

// partner-push v21 — Ride24 Partner app (Android) notifications.
// v21 vs v20 (production 2026-12-02):
//  * two entry points: legacy {booking_id, type} from create-booking-request
//    (unchanged contract) and {notification_id} from the new
//    trg_ride24_partner_push_dispatch / ride24_push_recover — so a booking
//    re-assigned to another partner now notifies that partner;
//  * at-most-once per notification (push_deliveries), even when both entry
//    points fire for the same new booking;
//  * delivery-time freshness: booking still pending for THIS partner and the
//    response deadline not passed; FCM TTL bounded by that deadline (v20 had no
//    TTL = FCM default 28 days, so an expired request could pop up days later);
//  * devices limited to the partner account's current user (account change);
//  * sandbox isolation, deep-link data keys, dry-run, error classification;
//    network errors / timeouts / 5xx other than 503 are "uncertain" and never
//    resent (no duplicate when FCM may already have delivered);
//  * status types other than new_booking are opt-in (PARTNER_PUSH_STATUS_TYPES)
//    until the partner app is accepted for them.
// Message format for new_booking is unchanged (data-only, same keys + extras).
// v23 (2026-12-05): response_reminder_2h / response_reminder_30m — server reminders before
// partner_response_deadline (rows created by ride24_partner_response_reminders, cron */5); same
// freshness as new_booking (pending, deadline not passed), TTL bounded by the deadline; the 2 h reminder
// expires when the 30 min stage starts; scope (ride24_push_settings) re-checked at every delivery.
// v22 (prepared 2026-12-02, NOT deployed): PARTNER_PUSH_STATUS_TEST_PARTNERS
// enables the status types for listed test partners only; PUSH_TEST_ALLOWLIST
// lets sandbox bookings of an allowlisted test partner through. Both default
// to empty = exactly v21 behaviour.

type JsonRecord = Record<string, unknown>;
// deno-lint-ignore no-explicit-any
type BookingRow = Record<string, any>;
type PartnerNotification = { id: string; partner_id: string; booking_id: string | null; type: string };

const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
const MAX_DEVICES = 20;
const BOOKING_COLUMNS =
  "id,partner_id,status,reservation_code,pickup_location,partner_response_deadline,expires_at,client_email";

let cachedAccessToken: { token: string; expiresAtMs: number } | null = null;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function safeEqual(a: string, b: string): boolean {
  const aa = new TextEncoder().encode(a);
  const bb = new TextEncoder().encode(b);
  if (aa.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < aa.length; i += 1) diff |= aa[i] ^ bb[i];
  return diff === 0;
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function base64UrlJson(value: unknown): string {
  return base64Url(new TextEncoder().encode(JSON.stringify(value)));
}

function pemToPkcs8(pemValue: string): ArrayBuffer {
  const pem = pemValue
    .replaceAll("\\n", "\n")
    .replace("-----BEGIN PRIVATE KEY-----", "")
    .replace("-----END PRIVATE KEY-----", "")
    .replace(/\s+/g, "");
  const binary = atob(pem);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

async function createSignedJwt(clientEmail: string, privateKey: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlJson({ alg: "RS256", typ: "JWT" });
  const payload = base64UrlJson({ iss: clientEmail, scope: FCM_SCOPE, aud: OAUTH_TOKEN_URL, iat: now, exp: now + 3600 });
  const unsigned = `${header}.${payload}`;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToPkcs8(privateKey),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
  return `${unsigned}.${base64Url(new Uint8Array(signature))}`;
}

async function getAccessToken(clientEmail: string, privateKey: string): Promise<string> {
  if (cachedAccessToken && cachedAccessToken.expiresAtMs > Date.now() + 120_000) {
    return cachedAccessToken.token;
  }
  const assertion = await createSignedJwt(clientEmail, privateKey);
  const response = await fetch(OAUTH_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  const payload = await response.json().catch(() => ({})) as JsonRecord;
  const accessToken = typeof payload.access_token === "string" ? payload.access_token : null;
  const expiresIn = typeof payload.expires_in === "number" ? payload.expires_in : 3600;
  if (!response.ok || !accessToken) {
    console.error("partner-push oauth failed", response.status);
    throw new Error("FCM_AUTH_FAILED");
  }
  cachedAccessToken = { token: accessToken, expiresAtMs: Date.now() + Math.max(60, expiresIn) * 1000 };
  return accessToken;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "METHOD_NOT_ALLOWED" }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const firebaseProjectId = Deno.env.get("FIREBASE_PROJECT_ID");
  const firebaseClientEmail = Deno.env.get("FIREBASE_CLIENT_EMAIL");
  const firebasePrivateKey = Deno.env.get("FIREBASE_PRIVATE_KEY");

  if (!supabaseUrl || !serviceRoleKey || !firebaseProjectId || !firebaseClientEmail || !firebasePrivateKey) {
    console.error("partner-push missing configuration");
    return json({ error: "SERVER_CONFIGURATION_MISSING" }, 500);
  }

  // Legacy caller (create-booking-request): service-role bearer.
  // Database dispatcher (trigger/recovery): the shared push secret header.
  const authorization = req.headers.get("authorization") || "";
  const pushSecret = req.headers.get("x-ride24-push-secret") || "";
  const secrets = [Deno.env.get("PARTNER_PUSH_SECRET") ?? "", Deno.env.get("CLIENT_PUSH_SECRET") ?? ""]
    .filter((value) => value.length > 0);
  const authorized = safeEqual(authorization, `Bearer ${serviceRoleKey}`) ||
    (pushSecret.length > 0 && secrets.some((secret) => safeEqual(secret, pushSecret)));
  if (!authorized) return json({ error: "UNAUTHORIZED" }, 401);

  let body: JsonRecord;
  try {
    const parsed = await req.json();
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("INVALID_BODY");
    body = parsed as JsonRecord;
  } catch {
    return json({ error: "INVALID_JSON" }, 400);
  }

  const dryRun = body.dry_run === true;
  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // ---- resolve the notification -------------------------------------------
  let notification: PartnerNotification | null = null;
  let bookingId = "";
  let type = "";
  let partnerId = "";

  if (typeof body.notification_id === "string" && body.notification_id.trim()) {
    const id = body.notification_id.trim();
    if (!isUuid(id)) return json({ error: "INVALID_NOTIFICATION_ID" }, 400);
    const { data, error } = await admin
      .from("partner_app_notifications")
      .select("id,partner_id,booking_id,type")
      .eq("id", id)
      .maybeSingle();
    if (error) {
      console.error("partner-push notification lookup failed");
      return json({ error: "NOTIFICATION_LOOKUP_FAILED" }, 500);
    }
    if (!data) return json({ success: true, skipped: "NOT_FOUND" });
    notification = data as PartnerNotification;
    bookingId = String(notification.booking_id ?? "");
    type = notification.type;
    partnerId = notification.partner_id;
  } else {
    bookingId = typeof body.booking_id === "string" ? body.booking_id.trim() : "";
    type = typeof body.type === "string" && body.type.trim() ? body.type.trim().slice(0, 50) : "new_booking";
    if (!isUuid(bookingId)) return json({ error: "INVALID_BOOKING_ID" }, 400);
  }

  const { data: booking, error: bookingError } = bookingId
    ? await admin.from("bookings").select(BOOKING_COLUMNS).eq("id", bookingId).maybeSingle<BookingRow>()
    : { data: null, error: null };
  if (bookingError) {
    console.error("partner-push booking lookup failed", bookingId);
    return json({ error: "BOOKING_LOOKUP_FAILED" }, 500);
  }
  if (!notification) {
    if (!booking || !booking.partner_id) return json({ error: "BOOKING_NOT_FOUND" }, 404);
    partnerId = String(booking.partner_id);
    const { data: row } = await admin
      .from("partner_app_notifications")
      .select("id,partner_id,booking_id,type")
      .eq("partner_id", partnerId)
      .eq("booking_id", bookingId)
      .eq("type", type)
      .maybeSingle();
    notification = (row as PartnerNotification | null) ?? null;
  }

  const dedupKey = notification
    ? `partner:${notification.id}`
    : `partner-booking:${partnerId}:${bookingId}:${type}`;

  let tracked = false;
  if (!dryRun) {
    const claim = await claimDelivery(admin, {
      dedupKey,
      audience: "partner",
      notificationId: notification?.id ?? null,
      bookingId: bookingId || null,
      type,
    });
    tracked = claim.tracked;
    if (!claim.claimed) {
      return json({ success: true, booking_id: bookingId, sent: 0, failed: 0, reason: "DUPLICATE" });
    }
  }
  const skip = async (reason: string) => {
    await finishDelivery(admin, tracked, dedupKey, { status: "skipped", reason });
    return json({ success: true, booking_id: bookingId, sent: 0, failed: 0, reason, dry_run: dryRun || undefined });
  };

  try {
    if (!partnerTypeEnabled(type, Deno.env.get("PARTNER_PUSH_STATUS_TYPES") ?? "", {
      partnerId,
      testPartnerIds: Deno.env.get("PARTNER_PUSH_STATUS_TEST_PARTNERS") ?? "",
    })) return await skip("TYPE_DISABLED");

    // v23: reminders only for partners still in scope — re-checked at every delivery (also recovery retries),
    // so switching the setting off stops reminders that were already queued. Unreadable setting = off.
    if (PARTNER_REMINDER_TYPES.includes(type)) {
      const { data: setting, error: settingError } = await admin
        .from("ride24_push_settings")
        .select("value")
        .eq("key", "partner_response_reminders")
        .maybeSingle();
      if (settingError || !reminderScopeAllows(partnerId, (setting as { value?: string } | null)?.value)) {
        return await skip("REMINDER_SCOPE");
      }
    }

    const fresh = partnerFreshness(type, booking, { partnerId, testAllowlist: Deno.env.get("PUSH_TEST_ALLOWLIST") ?? "" });
    if (!fresh.ok || !booking) return await skip(fresh.reason ?? "BOOKING_NOT_FOUND");
    const ttl = fresh.ttl;

    const { data: partner, error: partnerError } = await admin
      .from("partners")
      .select("id,user_id,provider_type")
      .eq("id", partnerId)
      .maybeSingle();
    if (partnerError) throw new Error("PARTNER_LOOKUP_FAILED");
    if (!partner || String(partner.provider_type ?? "local") !== "local") return await skip("NOT_LOCAL_PARTNER");
    if (!partner.user_id) return await skip("PARTNER_WITHOUT_ACCOUNT");

    // Only devices registered by the partner account's CURRENT user: after an
    // account change the previous user's phones stop receiving this partner.
    const { data: rawDevices, error: devicesError } = await admin
      .from("partner_app_devices")
      .select("id, fcm_token")
      .eq("partner_id", partnerId)
      .eq("user_id", partner.user_id)
      .order("updated_at", { ascending: false })
      .limit(MAX_DEVICES);
    if (devicesError) throw new Error("DEVICE_LOOKUP_FAILED");
    const devices = uniqueTokens(rawDevices as { id: string; fcm_token: string }[] | null);

    if (!devices.length) {
      await finishDelivery(admin, tracked, dedupKey, { status: "no_devices", ttl });
      return json({ success: true, booking_id: bookingId, sent: 0, failed: 0, reason: "NO_REGISTERED_DEVICES" });
    }

    const data = {
      type,
      booking_id: String(booking.id),
      reservation_code: String(booking.reservation_code || ""),
      pickup_location: String(booking.pickup_location || ""),
      notification_id: notification?.id ?? "",
      response_deadline: type === "new_booking" || type.startsWith("response_reminder")
        ? String(booking.partner_response_deadline || "") : "",
      sent_at: new Date().toISOString(),
      ...deepLinkData("partner", String(booking.id)),
    };
    const android = { priority: "HIGH", ttl: `${ttl}s`, collapse_key: collapseKey(type, String(booking.id)) };

    if (dryRun) {
      return json({ success: true, dry_run: true, booking_id: bookingId, would_send: devices.length, ttl,
        data_keys: Object.keys(data).sort() });
    }

    const accessToken = await getAccessToken(firebaseClientEmail, firebasePrivateKey);
    const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(firebaseProjectId)}/messages:send`;

    let sent = 0;
    let failed = 0;
    let uncertain = 0;
    const staleTokenIds: string[] = [];
    const errorCodes = new Set<string>();

    for (const device of devices) {
      // Never throws: network error / timeout = uncertain (FCM may have
      // accepted the message) and is never resent.
      const sendOnce = async () => {
        try {
          const response = await fetch(endpoint, {
            method: "POST",
            headers: { "Authorization": `Bearer ${accessToken}`, "Content-Type": "application/json; charset=utf-8" },
            body: JSON.stringify({ message: { token: device.fcm_token, data, android } }),
            signal: AbortSignal.timeout(FCM_REQUEST_TIMEOUT_MS),
          });
          if (response.ok) {
            await response.body?.cancel().catch(() => undefined);
            return { ok: true as const };
          }
          const payload = await response.json().catch(() => null);
          return { ok: false as const, status: response.status, ...classifyFcmError(response.status, payload) };
        } catch (error) {
          return { ok: false as const, status: 0, ...classifySendException(error) };
        }
      };

      // In-call retry only when FCM certainly did not accept it (429/503).
      let result = await sendOnce();
      if (!result.ok && result.retryable) {
        await new Promise((r) => setTimeout(r, 500));
        result = await sendOnce();
      }
      if (result.ok) {
        sent += 1;
        continue;
      }
      failed += 1;
      if (result.uncertain) uncertain += 1;
      errorCodes.add(result.code);
      console.error(result.uncertain ? "partner-push FCM send uncertain" : "partner-push FCM send failed", result.status, result.code);
      if (result.invalidToken && typeof device.id === "string") staleTokenIds.push(device.id);
    }

    if (staleTokenIds.length > 0) {
      const { error: cleanupError } = await admin.from("partner_app_devices").delete().in("id", staleTokenIds);
      if (cleanupError) console.error("partner-push stale token cleanup failed");
    }

    await finishDelivery(admin, tracked, dedupKey, {
      status: deliveryStatus({ devices: devices.length, sent, failed, uncertain }),
      devices: devices.length,
      sent,
      failed,
      removed: staleTokenIds.length,
      ttl,
      error: errorCodes.size ? [...errorCodes].join(",") : null,
    });

    return json({
      success: failed === 0,
      booking_id: bookingId,
      sent,
      failed,
      uncertain,
      stale_tokens_removed: staleTokenIds.length,
      ttl,
    });
  } catch (error) {
    console.error("partner-push", String((error as Error)?.message ?? error).slice(0, 120));
    await finishDelivery(admin, tracked, dedupKey, {
      status: "failed",
      error: String((error as Error)?.message ?? error).slice(0, 200),
    });
    return json({ error: "PUSH_FAILED" }, 500);
  }
});
