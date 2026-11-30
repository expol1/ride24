import { createClient } from "npm:@supabase/supabase-js@2";
import { verifiedPremtimiEvent } from "../_shared/premtimi-sandbox.mjs";

Deno.serve(async (req) => {
  const reply = (status: number) => new Response(null, {status});
  if (req.method !== "POST") return reply(405);
  if (!req.headers.has("X-Signature")) return reply(401);
  const reader = req.body?.getReader();
  if (!reader) return reply(400);
  const body = new Uint8Array(32768);
  let length = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (length + chunk.value.length > body.length) {
        await reader.cancel();
        return reply(413);
      }
      body.set(chunk.value, length);
      length += chunk.value.length;
    }
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const key = await db.rpc("premtimi_sandbox_webhook_key");
    if (key.error || !key.data) return reply(503);
    let event;
    try {
      event = await verifiedPremtimiEvent(key.data, req.headers, body.subarray(0, length));
    } catch (error) {
      return reply(error instanceof Error && error.message === "INVALID_SIGNATURE" ? 401 : 400);
    }
    const {booking, id} = event;
    const stored = await db.rpc("premtimi_sandbox_record", {p_id:id, p_supplier:booking.reference,
      p_partner:booking.partner_reference, p_status:booking.status, p_changed:booking.changed_at});
    return reply(stored.error ? 503 : 200);
  } catch {
    return reply(503);
  }
});
