import { createClient } from "npm:@supabase/supabase-js@2";
import { cancellationConfirmed, cancellationPushText } from "../_shared/client-cancellation-notice.mjs";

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

const headers = { "content-type": "application/json; charset=utf-8" };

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

  try {
    const payload = await req.json().catch(() => ({}));
    const notificationId = String(payload?.notification_id ?? "").trim();
    if (!notificationId) return json({ error: "NOTIFICATION_ID_REQUIRED" }, 400);

    const supabaseUrl = mustEnv("SUPABASE_URL");
    const serviceRole = mustEnv("SUPABASE_SERVICE_ROLE_KEY");
    const admin = createClient(supabaseUrl, serviceRole, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: notification, error: notificationError } = await admin
      .from("client_app_notifications")
      .select("id,client_id,booking_id,type")
      .eq("id", notificationId)
      .maybeSingle<ClientNotificationRow>();

    if (notificationError) throw notificationError;
    if (!notification) return json({ ok: true, skipped: "NOT_FOUND" });
    if (!["payment_required", "booking_rejected", "booking_confirmed", "booking_cancelled"].includes(notification.type)) return json({ ok: true, skipped: "TYPE" });
    // Cancellation: re-check at delivery that the cancellation is effective
    // (local partner, or supplier-confirmed for an API booking).
    if (notification.type === "booking_cancelled") {
      const { data: c, error: ce } = await admin.from("bookings")
        .select("client_id,status,provider_type,api_status,api_booking_reference")
        .eq("id", notification.booking_id ?? "").maybeSingle();
      if (ce) throw ce;
      if (!c || c.client_id !== notification.client_id || !cancellationConfirmed(c)) {
        return json({ ok: true, skipped: "CANCELLATION_NOT_CONFIRMED" });
      }
    }
    // Confirmation is restricted to the verified FAST Stripe-first workflow.
    // Re-check the booking and ready voucher at delivery; never notify a
    // cancelled or merely requested reservation as confirmed.
    if (notification.type === "booking_confirmed") {
      const { data: b, error: be } = await admin.from("bookings")
        .select("id,client_id,partner_id,status,api_status,manual_review,cancelled_at,api_booking_reference")
        .eq("id", notification.booking_id ?? "").maybeSingle();
      if (be) throw be;
      if (!b || b.client_id !== notification.client_id ||
          b.partner_id !== "776e8e67-0d41-4349-801c-f48fecfdc1d5" ||
          b.status !== "paid" || b.api_status !== "confirmed" || b.manual_review === true ||
          b.cancelled_at || !b.api_booking_reference) return json({ ok: true, skipped: "BOOKING_NOT_CONFIRMED" });
      const { data: w, error: we } = await admin.from("api_booking_workflows")
        .select("state,paid_at,provider_reference,prepared_quote").eq("booking_id",b.id).maybeSingle();
      if (we) throw we;
      if (!w || w.state !== "confirmed" || !w.paid_at || w.provider_reference !== b.api_booking_reference ||
          w.prepared_quote?.provider !== "kayfleet") return json({ ok: true, skipped: "WORKFLOW_NOT_CONFIRMED" });
      const { data: voucher, error: ve } = await admin.from("vouchers")
        .select("id").eq("booking_id",b.id).eq("status","ready").not("pdf_path","is",null).limit(1).maybeSingle();
      if (ve) throw ve;
      if (!voucher) return json({ ok: true, skipped: "VOUCHER_NOT_READY" });
    }

    const { data: devices, error: deviceError } = await admin
      .from("client_app_devices")
      .select("fcm_token,locale")
      .eq("user_id", notification.client_id)
      .eq("payment_enabled", true);
    if (deviceError) throw deviceError;
    if (!devices?.length) return json({ ok: true, sent: 0 });

    let reservationCode = "Ride24";
    let paymentDeadline = "";
    let onlinePaymentPln = "";
    if (notification.booking_id) {
      const { data: booking } = await admin
        .from("bookings")
        .select("reservation_code,payment_deadline,online_payment_pln")
        .eq("id", notification.booking_id)
        .maybeSingle();
      reservationCode = String(booking?.reservation_code ?? reservationCode);
      paymentDeadline = String(booking?.payment_deadline ?? "");
      onlinePaymentPln = String(booking?.online_payment_pln ?? "");
    }

    const serviceAccount = JSON.parse(mustEnv("FIREBASE_SERVICE_ACCOUNT_JSON")) as ServiceAccount;
    const accessToken = await getGoogleAccessToken(serviceAccount);

    const results = await Promise.all(
      devices.map(async ({ fcm_token, locale }) => {
        const token = String(fcm_token ?? "").trim();
        if (!token) return { ok: false, invalid: true };

        const isEn = String(locale ?? "").toLowerCase().startsWith("en");
        const rejected = notification.type === "booking_rejected";
        const confirmed = notification.type === "booking_confirmed";
        const cancelled = notification.type === "booking_cancelled";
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

        const fcmResponse = await fetch(
          `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(serviceAccount.project_id)}/messages:send`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${accessToken}`,
              "content-type": "application/json; charset=utf-8",
            },
            body: JSON.stringify({
              message: {
                token,
                notification: {
                  title,
                  body,
                },
                data: {
                  type: notification.type,
                  notification_id: notification.id,
                  booking_id: notification.booking_id ?? "",
                  reservation_code: reservationCode,
                  payment_deadline: confirmed || cancelled ? "" : paymentDeadline,
                  online_payment_pln: confirmed || cancelled ? "" : onlinePaymentPln,
                },
                android: {
                  priority: "HIGH",
                  ttl: "3600s",
                  notification: {
                    channel_id: "ride24_client_payments",
                    sound: "default",
                  },
                },
              },
            }),
          },
        );

        if (fcmResponse.ok) return { ok: true, invalid: false };
        const text = await fcmResponse.text();
        const invalid = fcmResponse.status === 404 ||
          text.includes("UNREGISTERED") ||
          text.includes("registration-token-not-registered");
        if (!invalid) console.error("FCM client send failed", fcmResponse.status, text);
        return { ok: false, invalid };
      }),
    );

    const invalidTokens = devices
      .map((device, index) => ({ token: String(device.fcm_token ?? ""), result: results[index] }))
      .filter((x) => x.result?.invalid && x.token)
      .map((x) => x.token);

    if (invalidTokens.length) {
      await admin.from("client_app_devices").delete().in("fcm_token", invalidTokens);
    }

    return json({ ok: true, sent: results.filter((x) => x.ok).length, removed: invalidTokens.length });
  } catch (error) {
    console.error("client-push", error);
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

async function getGoogleAccessToken(serviceAccount: ServiceAccount): Promise<string> {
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
  return String(tokenJson.access_token);
}

async function importPrivateKey(pem: string): Promise<CryptoKey> {
  const clean = pem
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
