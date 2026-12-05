// Isolated LIVE read-only auditor. Never creates/cancels bookings, updates DB, or calls Stripe.
// Deploy with verify_jwt=true. Service-role authorization is mandatory.
import {PREMTIMI_PARTNER_ID,premtimiEnvironment,assertPremtimiIdentity} from "../_shared/premtimi-environment.mjs";
import {premtimiClient,supplierTotal} from "../_shared/premtimi-sandbox.mjs";
import {auditPlaceFees,shopTime,modelGroups} from "../_shared/premtimi-catalog.mjs";
const LIVE_URL="https://rentacarpremtimi.com/api/partner/v1";
const json=(value:unknown,status=200)=>Response.json(value,{status,headers:{"Cache-Control":"no-store"}});
Deno.serve(async req=>{
  const serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if(!serviceKey || req.headers.get("Authorization")!=="Bearer "+serviceKey) return new Response(null,{status:403});
  if(req.method!=="POST")return new Response(null,{status:405});
  const key=Deno.env.get("PREMTIMI_LIVE_API_KEY")?.trim();
  const url=Deno.env.get("PREMTIMI_LIVE_API_URL")?.trim();
  const configured=Boolean(key && url===LIVE_URL && key!==Deno.env.get("PREMTIMI_SANDBOX_API_KEY")?.trim());
  const gates={key_present:Boolean(key),url_pinned:url===LIVE_URL,key_distinct:Boolean(key && key!==Deno.env.get("PREMTIMI_SANDBOX_API_KEY")?.trim()),controlled_access:Deno.env.get("PREMTIMI_CONTROLLED_ACCESS_ENABLED")==="true",airport_one_way:Deno.env.get("PREMTIMI_AIRPORT_ONE_WAY_ENABLED")==="live",stripe_live:/^sk_live_/.test(Deno.env.get("STRIPE_SECRET_KEY")||""),fulfillment_approved:Deno.env.get("PREMTIMI_LIVE_FULFILLMENT_APPROVED")==="true",public_sales:Deno.env.get("PREMTIMI_LIVE_PUBLIC_SALES")==="true"};
  try{
    const body=await req.json();
    if(body.action==="status")return json({configured,gates});
    if(body.action!=="audit"&&body.action!=="catalogue"&&body.action!=="post-sale-check")return json({error:"UNSUPPORTED_ACTION"},400);
    if(!configured)return json({passed:false,error:"LIVE_CONFIGURATION_REQUIRED",gates},409);
    if(gates.public_sales&&body.action!=="post-sale-check")return json({passed:false,error:"PUBLIC_SALES_MUST_BE_CLOSED"},409);
    const environment=premtimiEnvironment({partner_id:PREMTIMI_PARTNER_ID,api_url:LIVE_URL,premtimi_environment:"live"});
    const api=premtimiClient(environment);
    const identity=assertPremtimiIdentity(await api.ping(),environment);
    if(body.action==="post-sale-check"){
      // Read-only on a booking already created through Ride24. No create/cancel/Stripe call.
      if(typeof body.reference!=="string"||!/^PR-[0-9]{4}-[0-9]{1,12}$/.test(body.reference))
        return json({error:"INVALID_REFERENCE"},400);
      const booking=(await api.booking(body.reference)).data;
      if(booking.reference!==body.reference||typeof booking.partner_reference!=="string"||!/^R24-PRM-[0-9a-f-]{36}$/i.test(booking.partner_reference))
        return json({error:"BOOKING_REFERENCE_MISMATCH"},422);
      const catalogue=(await api.extras()).data;
      const date=(n:number)=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
      const loc=(await api.locations()).data.find((r:any)=>r.country==="XK"&&r.airport===true);
      if(!loc)return json({error:"AIRPORT_MISSING"},422);
      const checks=[];
      for(const [border,fee] of [["none",0],["regional",10],["serbia",10],["regional_serbia",20],["schengen",65]]){
        const {data}=await api.offers({pickup_at:shopTime(date(60),"10:00"),return_at:shopTime(date(63),"10:00"),pickup_location:loc.id,return_location:loc.id,border});
        const available=data.offers.filter((o:any)=>o.available===true);
        const pass=available.filter((o:any)=>o.days===3&&o.currency==="EUR"&&o.breakdown?.border_fee===fee&&
          o.extras?.find((e:any)=>e.code==="roof_box")?.price_for_rental===21&&
          Math.round(supplierTotal(o,[{code:"roof_box",quantity:1},{code:"child_seat",quantity:1},{code:"additional_driver",quantity:1}])*100)===Math.round(o.total*100)+2100&&
          (border!=="schengen"||o.breakdown.rental>=150));
        checks.push({border,quoted:available.length,passed:pass.length,roof_box_eur:21,pass:available.length>0&&pass.length===available.length&&data.border===border});
      }
      return json({reference:booking.reference,status:booking.status,cancelled_by:booking.cancelled_by??null,changed_at:booking.changed_at,
        border_options:catalogue.border_options?.map((r:any)=>({code:r.code,name:r.name,price:r.price,per:r.per})),checks,passed:checks.every(x=>x.pass)});
    }
    const [loc,vehicles,extras]=await Promise.all([api.locations(),api.vehicles(),api.extras()]);
    const rows=loc.data.filter((r:any)=>r.country==="XK");
    const airport=rows.find((r:any)=>r.airport===true && r.name==="Prishtina International Airport");
    const city=rows.find((r:any)=>r.airport===false && ["Pristina","Prishtina City"].includes(r.name));
    const bus=rows.find((r:any)=>r.airport===false && r.name==="Prishtina Bus Station");
    if(!airport||!city||!bus)return json({passed:false,error:"CATALOGUE_INCOMPLETE",identity},422);
    const selected=[airport,city,bus];
    const locationFeesValid=Number(airport.place_fee)===10 && Number(airport.place_fee_free_from_days)===5 && [city,bus].every(r=>(r.place_fee===null||r.place_fee===0) && r.place_fee_free_from_days===null);
    const list=extras.data.extras;
    const extrasValid=Array.isArray(list)&&list.length===3&&
      [["roof_box",7,"day",1],["child_seat",0,"rental",4],["additional_driver",0,"rental",1]].every(([code,price,per,max])=>list.some((e:any)=>e.code===code&&e.price===price&&e.per===per&&e.max_quantity===max));
    const groups=modelGroups(vehicles.data,null,"live");
    if(body.action==="catalogue")return json({identity,locationFeesValid,extrasValid,locations:selected.map(r=>({id:r.id,name:r.name,city:r.city,airport:r.airport,place_fee:r.place_fee,place_fee_free_from_days:r.place_fee_free_from_days})),modelCount:vehicles.data.length,groups});
    const dateAfter=(days:number)=>new Date(Date.now()+days*86400000).toISOString().slice(0,10);
    const checks=[];
    for(const days of [1,4,5])for(const pickup of selected)for(const dropoff of selected){
      const {data}=await api.offers({pickup_at:shopTime(dateAfter(60),"10:00"),return_at:shopTime(dateAfter(60+days),"10:00"),pickup_location:pickup.id,return_location:dropoff.id,border:"none"});
      const c=auditPlaceFees(data.offers,pickup,dropoff,days);
      checks.push({days,pickup:pickup.name,dropoff:dropoff.name,expected:c.expected,pass:c.pass,models:c.offers.length,failed:c.offers.filter(o=>!o.pass).length});
    }
    // Read only; never return customer records. A successful empty page is valid.
    const iterator=api.changes(new Date().toISOString());
    await iterator.next();
    await iterator.return(undefined);
    const passed=locationFeesValid&&extrasValid&&Array.isArray(vehicles.data)&&vehicles.data.length>0&&groups.length===vehicles.data.length&&checks.length===27&&checks.every(c=>c.pass);
    return json({passed,identity,locationFeesValid,extrasValid,pollingAvailable:true,modelCount:vehicles.data.length,locations:selected.map(r=>({id:r.id,name:r.name,airport:r.airport,place_fee:r.place_fee,place_fee_free_from_days:r.place_fee_free_from_days})),checks},passed?200:422);
  }catch(error){
    const e=error as {message?:string;status?:number};
    // Do not return request bodies, secrets, or supplier customer data.
    const code=/^[A-Z0-9_]{1,100}$/.test(e.message||"")?e.message:"LIVE_AUDIT_FAILED";
    return json({passed:false,error:code,supplierStatus:Number.isInteger(e.status)?e.status:undefined},422);
  }
});
