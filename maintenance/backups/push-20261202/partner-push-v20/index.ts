import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

type JsonRecord = Record<string, unknown>;

const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
const MAX_DEVICES = 20;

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
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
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
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

async function createSignedJwt(
  clientEmail: string,
  privateKey: string,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);

  const header = base64UrlJson({
    alg: "RS256",
    typ: "JWT",
  });

  const payload = base64UrlJson({
    iss: clientEmail,
    scope: FCM_SCOPE,
    aud: OAUTH_TOKEN_URL,
    iat: now,
    exp: now + 3600,
  });

  const unsigned = `${header}.${payload}`;

  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToPkcs8(privateKey),
    {
      name: "RSASSA-PKCS1-v1_5",
      hash: "SHA-256",
    },
    false,
    ["sign"],
  );

  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(unsigned),
  );

  return `${unsigned}.${base64Url(new Uint8Array(signature))}`;
}

async function getAccessToken(
  clientEmail: string,
  privateKey: string,
): Promise<string> {
  if (
    cachedAccessToken
    && cachedAccessToken.expiresAtMs > Date.now() + 120_000
  ) {
    return cachedAccessToken.token;
  }

  const assertion = await createSignedJwt(clientEmail, privateKey);

  const response = await fetch(OAUTH_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });

  const payload = await response.json().catch(() => ({})) as JsonRecord;
  const accessToken =
    typeof payload.access_token === "string" ? payload.access_token : null;
  const expiresIn =
    typeof payload.expires_in === "number" ? payload.expires_in : 3600;

  if (!response.ok || !accessToken) {
    console.error("partner-push oauth failed", response.status);
    throw new Error("FCM_AUTH_FAILED");
  }

  cachedAccessToken = {
    token: accessToken,
    expiresAtMs: Date.now() + Math.max(60, expiresIn) * 1000,
  };

  return accessToken;
}

function fcmErrorCode(payload: unknown): string | null {
  if (
    typeof payload !== "object"
    || payload === null
    || !("error" in payload)
  ) return null;

  const error = (payload as JsonRecord).error;
  if (typeof error !== "object" || error === null) return null;

  const details = (error as JsonRecord).details;
  if (!Array.isArray(details)) return null;

  for (const detail of details) {
    if (
      typeof detail === "object"
      && detail !== null
      && typeof (detail as JsonRecord).errorCode === "string"
    ) {
      return String((detail as JsonRecord).errorCode);
    }
  }
  return null;
}

serve(async (req) => {
  if (req.method !== "POST") {
    return json({ error: "METHOD_NOT_ALLOWED" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const firebaseProjectId = Deno.env.get("FIREBASE_PROJECT_ID");
  const firebaseClientEmail = Deno.env.get("FIREBASE_CLIENT_EMAIL");
  const firebasePrivateKey = Deno.env.get("FIREBASE_PRIVATE_KEY");

  if (
    !supabaseUrl
    || !serviceRoleKey
    || !firebaseProjectId
    || !firebaseClientEmail
    || !firebasePrivateKey
  ) {
    console.error("partner-push missing configuration");
    return json({ error: "SERVER_CONFIGURATION_MISSING" }, 500);
  }

  const authorization = req.headers.get("authorization") || "";
  if (!safeEqual(authorization, `Bearer ${serviceRoleKey}`)) {
    return json({ error: "UNAUTHORIZED" }, 401);
  }

  let body: JsonRecord;
  try {
    const parsed = await req.json();
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("INVALID_BODY");
    }
    body = parsed as JsonRecord;
  } catch {
    return json({ error: "INVALID_JSON" }, 400);
  }

  const bookingId =
    typeof body.booking_id === "string" ? body.booking_id.trim() : "";
  const type =
    typeof body.type === "string" && body.type.trim()
      ? body.type.trim().slice(0, 50)
      : "new_booking";

  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
      .test(bookingId)
  ) {
    return json({ error: "INVALID_BOOKING_ID" }, 400);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  const { data: booking, error: bookingError } = await admin
    .from("bookings")
    .select("id, partner_id, reservation_code, pickup_location")
    .eq("id", bookingId)
    .maybeSingle();

  if (bookingError) {
    console.error("partner-push booking lookup failed", bookingId);
    return json({ error: "BOOKING_LOOKUP_FAILED" }, 500);
  }

  if (!booking || !booking.partner_id) {
    return json({ error: "BOOKING_NOT_FOUND" }, 404);
  }

  const { data: devices, error: devicesError } = await admin
    .from("partner_app_devices")
    .select("id, fcm_token")
    .eq("partner_id", booking.partner_id)
    .order("updated_at", { ascending: false })
    .limit(MAX_DEVICES);

  if (devicesError) {
    console.error("partner-push device lookup failed", bookingId);
    return json({ error: "DEVICE_LOOKUP_FAILED" }, 500);
  }

  if (!devices?.length) {
    return json({
      success: true,
      booking_id: bookingId,
      sent: 0,
      failed: 0,
      reason: "NO_REGISTERED_DEVICES",
    });
  }

  const accessToken = await getAccessToken(
    firebaseClientEmail,
    firebasePrivateKey,
  );

  const endpoint =
    `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(firebaseProjectId)}/messages:send`;

  let sent = 0;
  let failed = 0;
  const staleTokenIds: string[] = [];

  for (const device of devices) {
    const token =
      typeof device.fcm_token === "string" ? device.fcm_token.trim() : "";
    if (!token) continue;

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify({
        message: {
          token,
          data: {
            type,
            booking_id: String(booking.id),
            reservation_code: String(booking.reservation_code || ""),
            pickup_location: String(booking.pickup_location || ""),
          },
          android: {
            priority: "HIGH",
          },
        },
      }),
    });

    if (response.ok) {
      sent += 1;
      await response.body?.cancel().catch(() => undefined);
      continue;
    }

    failed += 1;
    const errorPayload = await response.json().catch(() => null);
    const code = fcmErrorCode(errorPayload);

    console.error(
      "partner-push FCM send failed",
      response.status,
      code || "UNKNOWN",
    );

    if (
      code === "UNREGISTERED"
      && typeof device.id === "string"
    ) {
      staleTokenIds.push(device.id);
    }
  }

  if (staleTokenIds.length > 0) {
    const { error: cleanupError } = await admin
      .from("partner_app_devices")
      .delete()
      .in("id", staleTokenIds);

    if (cleanupError) {
      console.error("partner-push stale token cleanup failed");
    }
  }

  return json({
    success: failed === 0,
    booking_id: bookingId,
    sent,
    failed,
    stale_tokens_removed: staleTokenIds.length,
  });
});
