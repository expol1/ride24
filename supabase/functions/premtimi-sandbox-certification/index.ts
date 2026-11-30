// Certification writes a fictional supplier booking. Restrict invocation to service_role.
import {certifyPremtimi,officeScenarios} from "../_shared/premtimi-certification.mjs";
import {premtimiSandbox} from "../_shared/premtimi-sandbox.mjs";
import {createClient} from "npm:@supabase/supabase-js@2";
import {reconcilePremtimi} from "../_shared/premtimi-reconcile.mjs";
Deno.serve(async req => {
  const serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!serviceKey || req.headers.get("Authorization") !== "Bearer "+serviceKey)
    return new Response(null,{status:403});
  if (req.method !== "POST") return new Response(null,{status:405});
  const evidence={requests:[],prices:[]};
  try {
    const body = await req.json();
    if(body.action === "read-office") {
      const api=premtimiSandbox(Deno.env.get("PREMTIMI_SANDBOX_API_KEY"));
      const refs=["PR-2026-0002","PR-2026-0003","PR-2026-0004"];
      const summary=(r:any)=>({reference:r.reference,partner_reference:r.partner_reference,status:r.status,
        changed_at:r.changed_at,pickup_at:r.pickup_at,return_at:r.return_at,total:r.total});
      const direct=await Promise.all(refs.map(async ref=>summary((await api.booking(ref)).data)));
      const since="2026-11-30T15:17:00Z";
      const polled=[];
      for await (const row of api.changes(since)) if(refs.includes(row.reference)) polled.push(summary(row));
      return Response.json({read_at:new Date().toISOString(),direct,polled});
    }
    if(body.action === "poll") {
      const db=createClient(Deno.env.get("SUPABASE_URL")!,serviceKey);
      return Response.json(await reconcilePremtimi(db,Deno.env.get("PREMTIMI_SANDBOX_API_KEY")));
    }
    if(body.action === "office") return Response.json(await officeScenarios(Deno.env.get("PREMTIMI_SANDBOX_API_KEY")));
    if(body.action !== "cycle") return new Response(null,{status:400});
    await certifyPremtimi(Deno.env.get("PREMTIMI_SANDBOX_API_KEY"),evidence);
    return Response.json({passed:true,evidence});
  } catch (error) {
    const e=error as {reason?:string;fields?:string[];message?:string};
    return Response.json({passed:false,evidence,reason:e.reason,fields:e.fields,
      failure:String(e.message).slice(0,400)}, {status:422});
  }
});
