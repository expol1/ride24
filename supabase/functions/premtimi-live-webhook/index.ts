// LIVE only. No raw payload storage; no Stripe calls, supplier creates or cancellation writes.
import {createClient} from "npm:@supabase/supabase-js@2";
import {verifiedPremtimiEvent} from "../_shared/premtimi-sandbox.mjs";
const events=new Set(["booking.confirmed","booking.rejected","booking.expired","booking.cancelled","booking.changed","booking.picked_up","booking.completed"]);
const liveReference=/^R24-PRM-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const supplierReference=/^[A-Za-z0-9_-]{1,64}$/;
async function wake(bookingId:string){
  const key=Deno.env.get("RIDE24_INTERNAL_SECRET");
  if(!key)return;
  try{
    const url=new URL("/functions/v1/api-booking-dispatch",Deno.env.get("SUPABASE_URL")!);
    const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json","x-internal-secret":key},body:JSON.stringify({booking_id:bookingId}),redirect:"error",signal:AbortSignal.timeout(30000)});
    await r.body?.cancel().catch(()=>undefined);
    if(!r.ok)console.warn("PREMTIMI_LIVE_WAKE_FAILED",r.status);
  }catch{console.warn("PREMTIMI_LIVE_WAKE_FAILED");}
}
Deno.serve(async req=>{
  const reply=(status:number)=>new Response(null,{status,headers:{"Cache-Control":"no-store"}});
  if(req.method!=="POST")return reply(405);
  if(!req.headers.has("X-Signature")||!req.headers.has("X-Timestamp")||!req.headers.has("X-Webhook-Id"))return reply(401);
  const reader=req.body?.getReader();
  if(!reader)return reply(400);
  const raw=new Uint8Array(32768);
  let length=0;
  try{
    while(true){
      const chunk=await reader.read();
      if(chunk.done)break;
      if(length+chunk.value.length>raw.length){await reader.cancel();return reply(413);}
      raw.set(chunk.value,length);length+=chunk.value.length;
    }
    const db=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const secret=await db.rpc("premtimi_live_webhook_key");
    if(secret.error||!secret.data)return reply(503);
    let parsed;
    const body=raw.subarray(0,length);
    try{
      parsed=await verifiedPremtimiEvent(secret.data,req.headers,body);
    }catch(error){return reply(error instanceof Error&&error.message==="INVALID_SIGNATURE"?401:400);}
    const event=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(body));
    const {id,booking}=parsed;
    if(id<1||!events.has(event.event)||!liveReference.test(booking.partner_reference)||!supplierReference.test(booking.reference))return reply(400);
    const stored=await db.rpc("premtimi_live_record",{p_id:id,p_event:event.event,p_supplier:booking.reference,p_partner:booking.partner_reference,p_status:booking.status,p_changed:booking.changed_at});
    if(stored.error){console.error("PREMTIMI_LIVE_RECORD_FAILED",stored.error.code);return reply(503);}
    // The durable inbox is authoritative for delivery dedup. The existing five-minute
    // paid workflow poll remains the recovery path if this best-effort wake fails.
    if(stored.data?.disposition==="wake_pending"&&typeof stored.data.booking_id==="string"){
      const runtime=(globalThis as any).EdgeRuntime;
      if(runtime?.waitUntil)runtime.waitUntil(wake(stored.data.booking_id));
    }
    return reply(200);
  }catch{return reply(503);}
});
