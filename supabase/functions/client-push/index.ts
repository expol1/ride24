import { createClient } from "npm:@supabase/supabase-js@2";
import { cancellationConfirmed, cancellationPushText } from "../_shared/client-cancellation-notice.mjs";
import {
  CLIENT_TYPES,
  classifyFcmError,
  classifySendException,
  FCM_REQUEST_TIMEOUT_MS,
  clientFreshness,
  collapseKey,
  confirmationEligible,
  confirmedScopeAllows,
  deepLinkData,
  deliveryStatus,
  isSandboxBooking,
  notificationTag,
  uniqueTokens,
} from "../_shared/push-delivery.mjs";
import { claimDelivery, finishDelivery } from "../_shared/push-tracking.mjs";

// client-push v27 — Ride24 client app notifications.
// v27 vs v26 (prepared 2026-12-02, NOT deployed): booking_confirmed for
// partners other than FAST behind CLIENT_CONFIRMED_SCOPE (default "" = FAST
// only, i.e. v26 behaviour); PUSH_TEST_ALLOWLIST lets sandbox bookings of
// allowlisted TEST partner+client accounts through (default empty = blocked).
// The FAST/KayFleet verification below is unchanged.
//
// client-push v26 — Ride24 client app notifications.
// v26 vs v25: delivery-time freshness for every type (status, owner, payment
// deadline), deadline-bound TTL, at-most-once delivery (push_deliveries),
// on-device collapse key/tag, sandbox isolation, deep-link data keys, dry-run
// diagnostics, FCM error classification; one in-call retry only when FCM did
// not accept the message (429/503); network errors/timeouts/5xx are recorded
// as "uncertain" and never resent (no duplicates).
// Texts, channel and existing data keys are unchanged.

type ServiceAccount = {
  project_id: string;
  client_email: string;
  private_key: string;
  token_uri?: string;
};

type ClientNotificationRow = {
  id: string;
  client_id: string;
  booking_id: string | null;
  type: string;
};

// deno-lint-ignore no-explicit-any
type BookingRow = Record<string, any>;

type SendResult = { ok: boolean; invalid: boolean; code?: string; retryable?: boolean; uncertain?: boolean };

const FAST_PARTNER_ID = "776e8e67-0d41-4349-801c-f48fecfdc1d5";
const BOOKING_COLUMNS =
  "id,client_id,partner_id,status,provider_type,api_status,api_booking_reference,manual_review,cancelled_at," +
  "reservation_code,payment_deadline,expires_at,online_payment_pln,client_email";

const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "METHOD_NOT_ALLOWED" }, 405);

  const received = req.headers.get("x-ride24-push-secret") ?? "";
  const acceptedSecrets = [
    Deno.env.get("PARTNER_PUSH_SECRET") ?? "",
    Deno.env.get("CLIENT_PUSH_SECRET") ?? "",
  ].filter((value) => value.length > 0);
  if (!received || acceptedSecrets.length === 0 || !acceptedSecrets.some((secret) => constantTimeEqual(secret, received))) {
    return json({ error: "UNAUTHORIZED" }, 401);
  }

  let admin: ReturnType<typeof createClient> | null = null;
  let tracked = false;
  let dedupKey = "";

  try {
    const payload = await req.json().catch(() => ({}));
    const notificationId = String(payload?.notification_id ?? "").trim().slice(0, 64);
    const dryRun = payload?.dry_run === true;
    if (!notificationId) return json({ error: "NOTIFICATION_ID_REQUIRED" }, 400);

    const supabaseUrl = mustEnv("SUPABASE_URL");
    const serviceRole = mustEnv("SUPABASE_SERVICE_ROLE_KEY");
    admin = createClient(supabaseUrl, serviceRole, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: notification, error: notificationError } = await admin
      .from("client_app_notifications")
      .select("id,client_id,booking_id,type")
      .eq("id", notificationId)
      .maybeSingle<ClientNotificationRow>();

    if (notificationError) throw notificationError;
    if (!notification) return json({ ok: true, skipped: "NOT_FOUND" });

    dedupKey = `client:${notification.id}`;
    if (!dryRun) {
      const claim = await claimDelivery(admin, {
        dedupKey,
        audience: "client",
        notificationId: notification.id,
        bookingId: notification.booking_id,
        type: notification.type,
      });
      tracked = claim.tracked;
      if (!claim.claimed) return json({ ok: true, skipped: "DUPLICATE" });
    }
    const skip = async (reason: string) => {
      await finishDelivery(admin, tracked, dedupKey, { status: "skipped", reason });
      return json({ ok: true, skipped: reason, dry_run: dryRun || undefined });
    };

    if (!CLIENT_TYPES.includes(notification.type)) return await skip("TYPE");

    const { data: booking, error: bookingError } = notification.booking_id
      ? await admin.from("bookings").select(BOOKING_COLUMNS).eq("id", notification.booking_id).maybeSingle<BookingRow>()
      : { data: null, error: null };
    if (bookingError) throw bookingError;
    if (!booking) return await skip("BOOKING_NOT_FOUND");

    // Cancellation: re-check at delivery that the cancellation is effective
    // (local partner, or supplier-confirmed for an API booking).
    if (notification.type === "booking_cancelled") {
      if (booking.client_id !== notification.client_id || !cancellationConfirmed(booking)) {
        return await skip("CANCELLATION_NOT_CONFIRMED");
      }
    }
    // Confirmation is restricted to the verified FAST Stripe-first workflow.
    // Re-check the booking and ready voucher at delivery; never notify a
    // cancelled or merely requested reservation as confirmed.
    const testAllowlist = Deno.env.get("PUSH_TEST_ALLOWLIST") ?? "";
    if (notification.type === "booking_confirmed" && booking.partner_id !== FAST_PARTNER_ID) {
      const b = booking;
      if (b.partner_id !== "bf29a373-c464-4cec-87a7-c3218ea1ea51" && !confirmedScopeAllows(String(b.partner_id ?? ""), Deno.env.get("CLIENT_CONFIRMED_SCOPE") ?? "", FAST_PARTNER_ID)) {
        return await skip("CONFIRMED_SCOPE");
      }
      const { data: partner, error: pe } = await admin.from("partners")
        .select("id,provider_type,api_enabled").eq("id", b.partner_id).maybeSingle<BookingRow>();
      if (pe) throw pe;
      const { data: w, error: we } = await admin.from("api_booking_workflows")
        .select("state,paid_at,provider_reference,prepared_quote").eq("booking_id", b.id).maybeSingle<BookingRow>();
      if (we) throw we;
      const { data: voucher, error: ve } = await admin.from("vouchers")
        .select("id").eq("booking_id", b.id).eq("status", "ready").not("pdf_path", "is", null).limit(1).maybeSingle();
      if (ve) throw ve;
      const eligible = confirmationEligible({
        booking: b, workflow: w, partner, clientId: notification.client_id, voucherReady: !!voucher, testAllowlist,
      });
      if (!eligible.ok) return await skip(eligible.reason);
    } else if (notification.type === "booking_confirmed") {
      const b = booking;
      if (b.client_id !== notification.client_id ||
          b.partner_id !== FAST_PARTNER_ID ||
          b.status !== "paid" || b.api_status !== "confirmed" || b.manual_review === true ||
          b.cancelled_at || !b.api_booking_reference) return await skip("BOOKING_NOT_CONFIRMED");
      const { data: w, error: we } = await admin.from("api_booking_workflows")
        .select("state,paid_at,provider_reference,prepared_quote").eq("booking_id", b.id).maybeSingle<BookingRow>();
      if (we) throw we;
      if (!w || w.state !== "confirmed" || !w.paid_at || w.provider_reference !== b.api_booking_reference ||
          w.prepared_quote?.provider !== "kayfleet") return await skip("WORKFLOW_NOT_CONFIRMED");
      if (isSandboxBooking(b, w)) return await skip("SANDBOX");
      const { data: voucher, error: ve } = await admin.from("vouchers")
        .select("id").eq("booking_id", b.id).eq("status", "ready").not("pdf_path", "is", null).limit(1).maybeSingle();
      if (ve) throw ve;
      if (!voucher) return await skip("VOUCHER_NOT_READY");
    }

    // Every type: the announced state must still be true now (owner, status,
    // payment deadline, sandbox). The TTL never outlives the state.
    const fresh = clientFreshness(notification.type, booking, { clientId: notification.client_id, testAllowlist });
    if (!fresh.ok) return await skip(fresh.reason);
    const ttl = fresh.ttl;

    const { data: rawDevices, error: deviceError } = await admin
      .from("client_app_devices")
      .select("fcm_token,locale")
      .eq("user_id", notification.client_id)
      .eq("payment_enabled", true);
    if (deviceError) throw deviceError;
    const devices = uniqueTokens(rawDevices as { fcm_token: string; locale: string | null }[] | null);
    if (!devices.length) {
      await finishDelivery(admin, tracked, dedupKey, { status: "no_devices", ttl });
      return json({ ok: true, sent: 0, dry_run: dryRun || undefined });
    }

    const reservationCode = String(booking.reservation_code ?? "Ride24");
    const paymentDeadline = String(booking.payment_deadline ?? "");
    const onlinePaymentPln = String(booking.online_payment_pln ?? "");
    const confirmed = notification.type === "booking_confirmed";
    const cancelled = notification.type === "booking_cancelled";
    const rejected = notification.type === "booking_rejected";

    const buildMessage = (token: string, locale: unknown) => {
      const isEn = String(locale ?? "").toLowerCase().startsWith("en");
      const cancelledText = cancelled ? cancellationPushText(isEn ? "en" : "pl", reservationCode) : null;
      const title = cancelledText
        ? cancelledText.title
        : confirmed
        ? (isEn ? "Booking confirmed" : "Rezerwacja potwierdzona")
        : rejected
        ? (isEn ? "Partner rejected the booking" : "Partner odrzucił zapytanie")
        : (isEn ? "Booking accepted — payment required" : "Rezerwacja zaakceptowana — opłać ją");
      const body = cancelledText
        ? cancelledText.body
        : confirmed
        ? (isEn
            ? `Booking ${reservationCode} is confirmed. Your voucher is ready in Ride24.`
            : `Rezerwacja ${reservationCode} została potwierdzona. Voucher jest już dostępny w Ride24.`)
        : rejected
        ? (isEn
            ? `The partner did not accept booking ${reservationCode}. Open Ride24 to check the details or choose another offer.`
            : `Partner nie zaakceptował rezerwacji ${reservationCode}. Otwórz Ride24, aby sprawdzić szczegóły lub wybrać inną ofertę.`)
        : (isEn
            ? `The partner accepted booking ${reservationCode}. Open Ride24 and pay within the payment window.`
            : `Partner zaakceptował rezerwację ${reservationCode}. Otwórz Ride24 i opłać rezerwację w wyznaczonym czasie.`);
      return {
        token,
        notification: { title, body },
        data: {
          type: notification.type,
          notification_id: notification.id,
          booking_id: notification.booking_id ?? "",
          reservation_code: reservationCode,
          payment_deadline: confirmed || cancelled ? "" : paymentDeadline,
          online_payment_pln: confirmed || cancelled ? "" : onlinePaymentPln,
          sent_at: new Date().toISOString(),
          ...deepLinkData("client", notification.booking_id ?? ""),
        },
        android: {
          priority: "HIGH",
          ttl: `${ttl}s`,
          collapse_key: collapseKey(notification.type, notification.booking_id ?? ""),
          notification: {
            channel_id: "ride24_client_payments",
            sound: "default",
            tag: notificationTag(notification.type, notification.booking_id ?? ""),
          },
        },
      };
    };

    if (dryRun) {
      const preview = buildMessage("dry-run", devices[0].locale);
      return json({
        ok: true,
        dry_run: true,
        would_send: devices.length,
        ttl,
        title: preview.notification.title,
        data_keys: Object.keys(preview.data).sort(),
      });
    }

    const serviceAccount = JSON.parse(mustEnv("FIREBASE_SERVICE_ACCOUNT_JSON")) as ServiceAccount;
    const accessToken = await getGoogleAccessToken(serviceAccount);
    const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(serviceAccount.project_id)}/messages:send`;

    // One FCM request. Never throws: a network error or timeout is reported
    // as "uncertain" (FCM may have accepted the message) and is never resent.
    const sendOnce = async (message: unknown): Promise<SendResult> => {
      try {
        const fcmResponse = await fetch(endpoint, {
          method: "POST",
          headers: {
            authorization: `Bearer ${accessToken}`,
            "content-type": "application/json; charset=utf-8",
          },
          body: JSON.stringify({ message }),
          signal: AbortSignal.timeout(FCM_REQUEST_TIMEOUT_MS),
        });
        if (fcmResponse.ok) {
          await fcmResponse.body?.cancel().catch(() => undefined);
          return { ok: true, invalid: false };
        }
        const text = await fcmResponse.text().catch(() => "");
        let parsed: unknown = null;
        try { parsed = JSON.parse(text); } catch { parsed = null; }
        const c = classifyFcmError(fcmResponse.status, parsed);
        const invalid = c.invalidToken || text.includes("registration-token-not-registered");
        if (!invalid) console.error("FCM client send failed", fcmResponse.status, c.code);
        return { ok: false, invalid, code: c.code, retryable: c.retryable && !invalid, uncertain: c.uncertain && !invalid };
      } catch (error) {
        const c = classifySendException(error);
        console.error("FCM client send uncertain", c.code);
        return { ok: false, invalid: false, code: c.code, retryable: false, uncertain: true };
      }
    };

    // In-call retry ONLY when FCM certainly did not accept the message
    // (429 / 503): a retry can never produce a duplicate.
    const results: SendResult[] = await Promise.all(
      devices.map(async ({ fcm_token, locale }) => {
        const message = buildMessage(fcm_token, locale);
        let result = await sendOnce(message);
        if (!result.ok && result.retryable) {
          await new Promise((r) => setTimeout(r, 500));
          result = await sendOnce(message);
        }
        return result;
      }),
    );

    const invalidTokens = devices
      .map((device, index) => ({ token: device.fcm_token, result: results[index] }))
      .filter((x) => x.result?.invalid && x.token)
      .map((x) => x.token);

    if (invalidTokens.length) {
      await admin.from("client_app_devices").delete().in("fcm_token", invalidTokens);
    }

    const sent = results.filter((x) => x.ok).length;
    const failed = results.length - sent;
    const uncertain = results.filter((x) => x.uncertain).length;
    const errorCodes = [...new Set(results.filter((x) => !x.ok).map((x) => x.code || "UNKNOWN"))].join(",");
    await finishDelivery(admin, tracked, dedupKey, {
      status: deliveryStatus({ devices: devices.length, sent, failed, uncertain }),
      devices: devices.length,
      sent,
      failed,
      removed: invalidTokens.length,
      ttl,
      error: errorCodes || null,
    });

    return json({ ok: true, sent, failed, uncertain, removed: invalidTokens.length, ttl });
  } catch (error) {
    console.error("client-push", error);
    if (admin) {
      await finishDelivery(admin, tracked, dedupKey, {
        status: "failed",
        error: String((error as Error)?.message ?? error).slice(0, 200),
      });
    }
    return json({ error: "PUSH_FAILED" }, 500);
  }
});

function mustEnv(name: string): string {
  const value = Deno.env.get(name)?.trim();
  if (!value) throw new Error(`MISSING_${name}`);
  return value;
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers });
}

function constantTimeEqual(a: string, b: string): boolean {
  const aa = new TextEncoder().encode(a);
  const bb = new TextEncoder().encode(b);
  if (aa.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < aa.length; i++) diff |= aa[i] ^ bb[i];
  return diff === 0;
}

let cachedGoogleToken: { token: string; expiresAtMs: number } | null = null;

async function getGoogleAccessToken(serviceAccount: ServiceAccount): Promise<string> {
  if (cachedGoogleToken && cachedGoogleToken.expiresAtMs > Date.now() + 120_000) return cachedGoogleToken.token;
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64Url(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: serviceAccount.token_uri ?? "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  }));
  const unsigned = `${header}.${claim}`;
  const key = await importPrivateKey(serviceAccount.private_key);
  const signature = await crypto.subtle.sign(
    { name: "RSASSA-PKCS1-v1_5" },
    key,
    new TextEncoder().encode(unsigned),
  );
  const assertion = `${unsigned}.${base64UrlBytes(new Uint8Array(signature))}`;

  const tokenResponse = await fetch(serviceAccount.token_uri ?? "https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  if (!tokenResponse.ok) throw new Error(`GOOGLE_TOKEN_${tokenResponse.status}`);
  const tokenJson = await tokenResponse.json();
  if (!tokenJson.access_token) throw new Error("GOOGLE_TOKEN_MISSING");
  const expiresIn = Number(tokenJson.expires_in) > 0 ? Number(tokenJson.expires_in) : 3600;
  cachedGoogleToken = { token: String(tokenJson.access_token), expiresAtMs: Date.now() + expiresIn * 1000 };
  return cachedGoogleToken.token;
}

async function importPrivateKey(pem: string): Promise<CryptoKey> {
  const clean = pem
    .replace(/\\n/g, "\n")
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  const bytes = Uint8Array.from(atob(clean), (c) => c.charCodeAt(0));
  return await crypto.subtle.importKey(
    "pkcs8",
    bytes,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

function base64Url(text: string): string {
  return base64UrlBytes(new TextEncoder().encode(text));
}

function base64UrlBytes(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
