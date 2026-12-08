// Rent a Car Zone signed webhook receiver. Dedicated to this partner only.
// Verifies the HMAC on the raw body before parsing, records the delivery
// idempotently, answers within the supplier's 10-second window and only then
// wakes the existing payment workflow, which re-reads GET /bookings itself.
// No raw payload, driver data or secret is stored or logged.
import {createClient} from "npm:@supabase/supabase-js@2";
import {verifyRczWebhook, RczWebhookError, RCZ_WEBHOOK_MAX_BYTES} from "../_shared/rentacarzone-webhook.mjs";

const reply = (status: number) => new Response(null, {status, headers: {"Cache-Control": "no-store"}});

async function wake(bookingId: string) {
  const key = Deno.env.get("RIDE24_INTERNAL_SECRET");
  if (!key) return;
  try {
    const url = new URL("/functions/v1/api-booking-dispatch", Deno.env.get("SUPABASE_URL")!);
    const r = await fetch(url, {method: "POST", headers: {"Content-Type": "application/json", "x-internal-secret": key},
      body: JSON.stringify({booking_id: bookingId}), redirect: "error", signal: AbortSignal.timeout(30000)});
    await r.body?.cancel().catch(() => undefined);
    if (!r.ok) console.warn("RCZ_WEBHOOK_WAKE_FAILED", r.status);
  } catch { console.warn("RCZ_WEBHOOK_WAKE_FAILED"); }
}

Deno.serve(async req => {
  if (req.method !== "POST") return reply(405);
  for (const h of ["X-Rcz-Signature", "X-Rcz-Timestamp", "X-Rcz-Delivery", "X-Rcz-Event"])
    if (!req.headers.has(h)) return reply(401);
  const declared = Number(req.headers.get("Content-Length") ?? "0");
  if (declared > RCZ_WEBHOOK_MAX_BYTES) return reply(413);
  const reader = req.body?.getReader();
  if (!reader) return reply(400);
  const buffer = new Uint8Array(RCZ_WEBHOOK_MAX_BYTES);
  let length = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (length + chunk.value.length > buffer.length) { await reader.cancel(); return reply(413); }
      buffer.set(chunk.value, length); length += chunk.value.length;
    }
  } catch { return reply(400); }

  // Secret only from the Edge secret store; fail closed when it is missing.
  const secret = Deno.env.get("RENTACARZONE_WEBHOOK_SECRET")?.trim() ?? "";
  let event;
  try {
    event = await verifyRczWebhook(secret, req.headers, buffer.subarray(0, length));
  } catch (error) {
    if (error instanceof RczWebhookError) {
      // 422: signed but not ours to apply (foreign reference / wrong mode).
      // Answer 200 so the supplier stops retrying; nothing is changed.
      if (error.status === 422) { console.warn("RCZ_WEBHOOK_IGNORED", error.code); return reply(200); }
      return reply(error.status);
    }
    return reply(400);
  }
  try {
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const b = event.booking;
    const stored = await db.rpc("rentacarzone_record_webhook", {
      p_delivery: event.id, p_event: event.event, p_booking_number: b?.bookingNumber ?? null,
      p_partner_reference: b?.partnerReference ?? null, p_status: b?.status ?? null,
      p_environment: b?.environment ?? null, p_changed_by: event.changedBy, p_created: event.createdAtUtc,
    });
    if (stored.error) { console.error("RCZ_WEBHOOK_RECORD_FAILED", stored.error.code); return reply(503); }
    const bookingId = stored.data?.booking_id;
    if (typeof bookingId === "string" && ["wake", "verify"].includes(stored.data?.disposition)) {
      const runtime = (globalThis as any).EdgeRuntime;
      if (runtime?.waitUntil) runtime.waitUntil(wake(bookingId));
    }
    return reply(200);
  } catch { return reply(503); }
});
