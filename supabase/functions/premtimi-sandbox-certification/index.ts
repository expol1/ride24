// Certification writes a fictional supplier booking. Restrict invocation to service_role.
import {certifyPremtimi,officeScenarios} from "../_shared/premtimi-certification.mjs";
import {allowedPremtimiRoute,expectedPlaceFees,shopTime} from "../_shared/premtimi-catalog.mjs";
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
    // Sandbox-only. Never reads or writes LIVE: premtimiSandbox() is pinned to the sandbox host.
    if(body.action === "stripe-test") {
      const {stripeCertification}=await import("../_shared/premtimi-stripe-certification.mjs");
      const key=["STRIPE_TEST_SECRET_KEY","STRIPE_SECRET_KEY_TEST","STRIPE_TEST_KEY","STRIPE_SECRET_KEY"]
        .map(name=>Deno.env.get(name)).find(k=>/^(sk|rk)_test_/.test(k||""));
      return Response.json(await stripeCertification(premtimiSandbox(Deno.env.get("PREMTIMI_SANDBOX_API_KEY")),key));
    }
    if(body.action === "catalogue-audit") {
      const api=premtimiSandbox(Deno.env.get("PREMTIMI_SANDBOX_API_KEY"));
      const [models,locations,extras]=await Promise.all([api.vehicles(),api.locations(),api.extras()]);
      const cityQuotes=[];
      if(body.city_quotes === true) {
        const dateAfter=(days:number)=>new Date(Date.now()+days*86400000).toISOString().slice(0,10);
        const pickup_at=shopTime(dateAfter(60),"10:00");
        const return_at=shopTime(dateAfter(62),"10:00");
        const city=locations.data.find((r:any)=>r.country==="XK" && r.airport===false && ["Pristina","Prishtina City"].includes(r.name));
        const bus=locations.data.find((r:any)=>r.country==="XK" && r.airport===false && r.name==="Prishtina Bus Station");
        if(!city || !bus) throw Error("CITY_CATALOGUE_INCOMPLETE");
        for(const [pickup,dropoff] of [[city,city],[bus,bus],[city,bus],[bus,city]]) {
          if(!allowedPremtimiRoute(locations.data,pickup.id,dropoff.id)) throw Error("CITY_ROUTE_UNAVAILABLE");
          const query={pickup_at,return_at,pickup_location:pickup.id,return_location:dropoff.id,border:"none"};
          const {data}=await api.offers(query);
          cityQuotes.push({pickup:pickup.name,dropoff:dropoff.name,pickup_at,return_at,
            offers:data.offers.filter((o:any)=>o.available).map((o:any)=>({model:o.model,days:o.days,
              currency:o.currency,total:o.total,kasko:o.breakdown?.kasko}))});
        }
      }
      const images=[];
      for(const model of models.data) {
        const photo=model.photos?.find((p:any)=>p.credit===null && /^https:\/\//.test(p.url));
        if(!photo) continue;
        const uri=new URL(photo.url);
        if(uri.username||uri.password||!(uri.hostname==="rentacarpremtimi.com"||uri.hostname.endsWith(".rentacarpremtimi.com"))) {
          images.push({model:model.code,status:"outside_supplier_host"}); continue;
        }
        const res=await fetch(uri,{method:"HEAD",redirect:"error",signal:AbortSignal.timeout(4000)});
        images.push({model:model.code,status:res.status,type:res.headers.get("content-type")});
      }
      const testKeys=["STRIPE_TEST_SECRET_KEY","STRIPE_SECRET_KEY_TEST","STRIPE_TEST_KEY","STRIPE_SECRET_KEY"];
      return Response.json({images,cityQuotes,testStripeAvailable:testKeys.some(name=>/^(sk|rk)_test_/.test(Deno.env.get(name)||"")),
        models:models.data.map((m:any)=>({code:m.code,name:m.name,category:m.category,
          ownPhotos:m.photos?.filter((p:any)=>p.credit===null && /^https:\/\//.test(p.url)).length??0,
          creditedPhotos:m.photos?.filter((p:any)=>p.credit!=null).length??0})),
        locations:locations.data.map((x:any)=>({name:x.name,country:x.country,airport:x.airport})),
        extras:extras.data.extras});
    }
    // Read-only check of the agreed place fees once the partner confirms they
    // are live in sandbox. Ride24 never adds fees; it only compares.
    if(body.action === "place-fee-audit") {
      const api=premtimiSandbox(Deno.env.get("PREMTIMI_SANDBOX_API_KEY"));
      const rows=(await api.locations()).data.filter((r:any)=>r.country==="XK");
      const airport=rows.find((r:any)=>r.airport===true);
      const city=rows.find((r:any)=>r.airport===false && ["Pristina","Prishtina City"].includes(r.name));
      const bus=rows.find((r:any)=>r.airport===false && r.name==="Prishtina Bus Station");
      if(!airport||!city||!bus) throw Error("CATALOGUE_INCOMPLETE");
      const dateAfter=(days:number)=>new Date(Date.now()+days*86400000).toISOString().slice(0,10);
      const checks=[];
      for(const days of [1,4,5]) for(const [pickup,dropoff] of [[airport,airport],[airport,city],[city,airport],[bus,airport],[city,bus]]) {
        const query={pickup_at:shopTime(dateAfter(60),"10:00"),return_at:shopTime(dateAfter(60+days),"10:00"),
          pickup_location:pickup.id,return_location:dropoff.id,border:"none"};
        const {data}=await api.offers(query);
        const offer=data.offers.find((o:any)=>o.available);
        const expected=expectedPlaceFees(pickup,dropoff,days);
        const reported=offer?.breakdown?.place_fees;
        checks.push({days,pickup:pickup.name,dropoff:dropoff.name,model:offer?.model??null,total:offer?.total??null,
          place_fees:reported??null,expected,oneWayExtraOffered:!!offer?.extras?.some((e:any)=>e.code==="return_to_a_different_location"),
          pass:!!offer && Number(reported??NaN)===expected && !offer.extras?.some((e:any)=>e.code==="return_to_a_different_location")});
      }
      return Response.json({passed:checks.every(c=>c.pass),checks});
    }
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
