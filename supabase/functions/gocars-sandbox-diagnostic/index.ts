// Service-role-only supplier sandbox acceptance. No business DB writes,
// no production supplier URL, no Stripe, no supplier POST/PATCH.
// Reuses the same GoCars contract, normalization, pricing and quota helpers.
import {gcList,gcQuery,gcSearchParams,gcQuoteParams,gcGroupId,gcAgeGroup,gcCatalogGroup,gcPricedGroup,gcInsuranceIds,gcBookingStatus} from "../_shared/gocars-contract.mjs";
import {gcCatalogProposal,GC_CORFU_GEOGRAPHY} from "../_shared/gocars-normalization.mjs";
import {gcPricingSnapshot} from "../_shared/gocars-pricing.mjs";
import {gcRateBudget,gcRateCooldown,gcSharedRateBudget} from "../_shared/gocars-rate.mjs";
const BASE="https://sandbox.gocars.gr/api/v2";
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"cache-control":"no-store"}});
const check=(condition:unknown,code:string)=>{if(!condition)throw Error(code);};
const id=(v:unknown)=>{const n=Number(v);check(Number.isSafeInteger(n)&&n>0,"INVALID_ID");return n;};
const str=(v:unknown)=>typeof v==="string"?v.replace(/[\x00-\x1f\x7f]/g," ").slice(0,120):null;
const fields=(v:unknown)=>v&&typeof v==="object"&&!Array.isArray(v)?Object.keys(v as object).slice(0,60):[];
Deno.serve(async req=>{
  if(req.method!=="POST")return json({error:"METHOD_NOT_ALLOWED"},405);
  const srv=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??"";
  if(!srv||req.headers.get("authorization")!=="Bearer "+srv)return json({error:"SERVICE_ROLE_REQUIRED"},403);
  const token=Deno.env.get("GOCARS_SANDBOX_API_KEY")?.trim();
  if(!token)return json({error:"GOCARS_SANDBOX_API_KEY_MISSING"},503);
  const url=Deno.env.get("SUPABASE_URL")??"";
  if(url!=="https://zwyerdeuvyzgkgwglowr.supabase.co")return json({error:"RIDE24_PROJECT_MISMATCH"},403);
  const action=(await req.json().catch(()=>({})))?.action;
  if(!["catalog","quote","scenarios","statuses","attributes","minimum_rental","image_check"].includes(action))return json({error:"INVALID_ACTION"},400);
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode("sandbox.gocars.gr|"+token));
  const key=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,"0")).join("");
  const checks:any[]=[],trace:any[]=[];
  const consume=async(scope:string,bucket:string,limit:number,seconds:number)=>{
    const r=await fetch(url+"/rest/v1/rpc/consume_rate_limit",{method:"POST",headers:{apikey:srv,Authorization:"Bearer "+srv,"Content-Type":"application/json"},body:JSON.stringify({p_scope:scope,p_key:bucket,p_limit:limit,p_window_seconds:seconds}),signal:AbortSignal.timeout(6000),redirect:"error"});
    if(!r.ok)throw Error("SHARED_RATE_RPC_FAILED");
    return await r.json()===true;
  };
  const request=async(path:string)=>{
    const route=path.split("?")[0];
    if(!/^\/(?:locations(?:\/front-active)?|car-types(?:\/\d+\/(?:insurances|extras))?|models(?:\/\d+\/details)?|age-groups|insurances|extras(?:\/\d+\/quote)?|cars\/available|quote|reservations\/(?:15|16|17|18)|options\/o_availability_mode)$/.test(route))throw Error("UNAPPROVED_ROUTE");
    gcRateBudget(key,path);
    await gcSharedRateBudget(consume,key,path);
    const response=await fetch(BASE+path,{method:"GET",headers:{Authorization:"Bearer "+token,Accept:"application/json"},redirect:"error",signal:AbortSignal.timeout(12000)});
    const meta:any={route,status:response.status,json:String(response.headers.get("content-type")).toLowerCase().includes("json")};
    trace.push(meta);
    if(!response.ok){
      const err=Error("PARTNER_API_ERROR:HTTP:"+response.status+(response.status===429&&/^\d+$/.test(response.headers.get("retry-after")||"")?":RETRY_AFTER:"+response.headers.get("retry-after"):""));
      gcRateCooldown(key,err);throw err;
    }
    if(!meta.json)throw Error("UPSTREAM_NOT_JSON");
    const payload=await response.json();
    // Return structure and types only; never raw provider bodies or customer data.
    meta.fields=fields(payload);
    if(Array.isArray(payload?.data)){
      meta.page_type=typeof payload.page;meta.total_type=typeof payload.total;
      meta.page=Number.isSafeInteger(Number(payload.page))?Number(payload.page):null;
      meta.total=Number.isSafeInteger(Number(payload.total))?Number(payload.total):null;
      meta.data_count=payload.data.length;meta.row_fields=fields(payload.data[0]);
    }
    return payload;
  };
  const list=async(path:string,params:Record<string,string|number>={})=>{
    const v=await gcList(request,path,params);
    if(!Array.isArray(v))throw Error("LIST_INVALID");return v;
  };
  const test=async(name:string,fn:()=>Promise<unknown>)=>{
    try{const detail=await fn();checks.push({name,pass:true,detail});}
    catch(e){const message=e instanceof Error?e.message:"UNKNOWN";checks.push({name,pass:false,error:/^[A-Z0-9_:]+$/.test(message)?message:"CHECK_FAILED"});}
  };
  const single=(rows:any[],pattern:RegExp,label:string)=>{
    const a=rows.filter(r=>pattern.test(String(r.location_name??r.name??"")));
    check(a.length===1,label);return a[0];
  };
  const safeCatalogue=(rows:any[])=>rows.map(r=>({id:Number(r.id),name:str(r.location_name??r.name),type_id:Number(r.type_id)||null,make:str(r.make),model:str(r.model),status:str(r.status),front_active:str(r.front_active)}));
  try{
    if(action==="image_check"){
      const d=await request("/models/6/details");
      if(!d.image_url)return json({environment:"sandbox",action,passed:true,detail:"NO_IMAGE_URL_EXPECTED_FALLBACK",trace});
      let img:URL;try{img=new URL(d.image_url);}catch{return json({environment:"sandbox",action,passed:false,detail:"IMAGE_URL_INVALID",trace});}
      if(img.protocol!=="https:"||!["sandbox.gocars.gr","gocars.gr","www.gocars.gr"].includes(img.hostname)||img.username||img.password||img.port)return json({environment:"sandbox",action,passed:false,detail:"IMAGE_HOST_NOT_APPROVED",trace});
      const r=await fetch(img,{method:"HEAD",redirect:"error",signal:AbortSignal.timeout(10000)});
      return json({environment:"sandbox",action,passed:r.ok&&String(r.headers.get("content-type")).startsWith("image/"),detail:{http_status:r.status,content_type:r.headers.get("content-type")},trace});
    }
    if(action==="statuses"){
      for(const [ref,status] of [[15,"pending"],[16,"confirmed"],[17,"cancelled"],[18,"cancelled"]] as const){
        await test("reservation_"+ref,async()=>{const r=gcBookingStatus(await request("/reservations/"+ref),String(ref));check(r.status===status,"STATUS_MISMATCH");return {reference:r.reference,status:r.status};});
      }
      return json({environment:"sandbox",action,passed:checks.every(x=>x.pass),checks,trace});
    }
    const locations=await list("/locations/front-active"),types=await list("/car-types"),models=await list("/models");
    let ages:any[]=[];
    if(action!=="catalog")ages=await list("/age-groups");
    if(action==="attributes"){
      const evidence:any[]=[];
      for(const mid of [6,68,69,72,70]){
        const d=await request("/models/"+mid+"/details");
        evidence.push({id:Number(d.id),type_id:Number(d.type_id),type:str(d.type),fuel:str(d.fuel),transmission:str(d.transmission),luggages:d.luggages??null,handbags:d.handbags??null,air_condition:d.air_condition??null,passengers:d.passengers??null,doors:d.doors??null,image_missing:!d.image_url,thumb_path:str(d.thumb_path),image_path:(()=>{try{return new URL(d.image_url).pathname.slice(0,200)}catch{return null}})()});
      }
      const compact=types.find(t=>/compact/i.test(String(t.name)));
      const ins=compact?await list("/car-types/"+id(compact.id)+"/insurances"):[];
      return json({environment:"sandbox",action,types:types.map(t=>({id:Number(t.id),name:str(t.name),system_code:str(t.system_code)})),evidence,insurance_evidence:ins.filter(x=>[76,77,78,79,80].includes(Number(x.id))).map(x=>({id:x.id,excess_price:x.excess_price??null,preauth_price:x.preauth_price??null,per_preauth:x.per_preauth??null,display_preauth_on_checkout:x.display_preauth_on_checkout??null,insurance_per_age:x.insurance_per_age??null,excess_per_age:x.excess_per_age??null,age_validation:x.age_validation??null})),trace});
    }
    if(action==="catalog"){
      const details:Record<string,unknown>={};
      for(const m of models){
        try{details[String(id(m.id))]=await request("/models/"+id(m.id)+"/details");}
        catch(e){if(e instanceof Error&&["PARTNER_API_ERROR:HTTP:404","PARTNER_API_ERROR:HTTP:405","PARTNER_API_ERROR:HTTP:403"].includes(e.message)){details[String(m.id)]=null;}else throw e;}
      }
      const proposal=gcCatalogProposal(locations,types,models,details,GC_CORFU_GEOGRAPHY);
      const summary=proposal.models.map(m=>({external_id:m.external_id,class_code:m.class_code,model:m.model,seats:m.seats,doors:m.features.number_of_doors??null,transmission:m.transmission,fuel_type:m.fuel_type,has_photo:!!m.image}));
      const active=locations.filter(l=>l.front_active==="T"&&l.status==="T");
      checks.push({name:"catalogue_counts",pass:active.length===6&&types.length===6&&models.length===14,detail:{active:active.length,types:types.length,models:models.length}});
      checks.push({name:"normalized_locations",pass:proposal.locations.length===6&&proposal.unmapped_locations.length===0,detail:proposal.locations.map(l=>({id:l.external_id,name:l.location_name,type:l.type,iata:l.iata_code}))});
      checks.push({name:"normalized_models",pass:summary.length===14&&proposal.unmapped_models.length===0,detail:summary});
      checks.push({name:"model_specs",pass:summary.every(m=>m.seats&&m.transmission&&m.fuel_type),detail:{missing:summary.filter(m=>!m.seats||!m.transmission||!m.fuel_type).map(m=>m.external_id)}});
      checks.push({name:"optional_photo_metadata",pass:summary.length===models.length,detail:{with_image_url:summary.filter(m=>m.has_photo).length,without_image_url:summary.filter(m=>!m.has_photo).length}});
      return json({environment:"sandbox",action,passed:checks.every(x=>x.pass),checks,catalogue:{locations:safeCatalogue(locations),types:safeCatalogue(types),models:safeCatalogue(models),unmapped_locations:proposal.unmapped_locations,unmapped_models:proposal.unmapped_models},trace});
    }
    const airport=single(locations,/^airport$|^corfu airport$/i,"AIRPORT_MISSING"),sidari=single(locations,/sidari.*hotel/i,"SIDARI_MISSING");
    const age=gcAgeGroup(ages,40,{minimum_age:25,maximum_age:78});
    const search=(start:string,end:string,from=airport,to=airport)=>gcSearchParams({pickup_date:start,return_date:end,pickup_time:"10:00",return_time:"10:00",pickup_location_id:String(id(from.id)),dropoff_location_id:String(id(to.id))},age);
    const avail=(type:unknown,start:string,end:string,from=airport,to=airport)=>list("/cars/available",{...search(start,end,from,to),type_id:id(type)});
    const stock=(rows:any[],m:any)=>Number(rows.find(x=>Number(x.model_id)===Number(m.id))?.available_vehicles??0);
    if(action==="minimum_rental"){
      const cabrio=single(types,/cabrio/i,"CABRIO_MISSING"),jimny=models.find(m=>/jimny/i.test(String(m.model)));
      check(jimny,"MODEL_FIXTURE_MISSING");
      const baseline=stock(await avail(jimny.type_id,"2027-01-03","2027-01-09"),jimny);
      const blocked=stock(await avail(jimny.type_id,"2027-01-10","2027-01-24"),jimny);
      checks.push({name:"jimny_reduced_stock",pass:baseline>0&&blocked===baseline-1,detail:{baseline,blocked}});
      const s=search("2027-07-12","2027-07-14"),a=(await avail(cabrio.id,"2027-07-12","2027-07-14")).find(x=>Number(x.available_vehicles)>0);
      if(!a)checks.push({name:"cabrio_min_3_days",pass:true,detail:{stage:"availability"}});
      else {
        try{
          const q=await request(gcQuery("/quote",gcQuoteParams(s,cabrio.id,a.model_id,[])));
          checks.push({name:"cabrio_min_3_days",pass:false,detail:{stage:"quote",available:Number(a.available_vehicles),price:Number(q.total_price),days:Number(q.real_rental_days)}});
        }catch(e){checks.push({name:"cabrio_min_3_days",pass:false,detail:{stage:"quote_rejected_needs_reason",error:e instanceof Error&&/^[A-Z0-9_:]+$/.test(e.message)?e.message:"CHECK_FAILED"}});}
      }
      return json({environment:"sandbox",action,passed:checks.every(x=>x.pass),checks,trace});
    }
    if(action==="quote"){
      const compact=single(types,/compact/i,"COMPACT_MISSING"),s=search("2027-07-12","2027-07-19",airport,sidari);
      const a=(await avail(compact.id,"2027-07-12","2027-07-19",airport,sidari)).find(x=>Number(x.type_id)===Number(compact.id)&&x.available_vehicles>0);
      check(a,"NO_COMPACT_AVAILABLE");const m=models.find(x=>Number(x.id)===Number(a.model_id));
      check(m,"MODEL_MISSING");
      const quote=await request(gcQuery("/quote",gcQuoteParams(s,compact.id,a.model_id,[77,81])));
      checks.push({name:"documented_quote",pass:Number(quote.total_price)===471&&Number(quote.location_fee)===30,detail:{total:Number(quote.total_price),location_fee:Number(quote.location_fee),car_rental_fee:Number(quote.car_rental_fee),insurance:Number(quote.insurance),extra_price:Number(quote.extra_price),days:Number(quote.real_rental_days),extras:Array.isArray(quote.extras)?quote.extras.map((x:any)=>({id:Number(x.extra_id),qty:Number(x.quantity),value:Number(x.extra_total_price),fields:fields(x)})):null}});
      const options=await list("/car-types/"+id(compact.id)+"/insurances"),extras=await list("/car-types/"+id(compact.id)+"/extras");
      checks.push({name:"extra_and_insurance_catalogue",pass:extras.some(x=>Number(x.id)===81)&&options.some(x=>Number(x.id)===77),detail:{insurance:options.map(x=>({id:x.id,name:str(x.name),excess:x.excess_price??null,preauth:x.preauth_price??null})),extras:extras.map(x=>({id:x.id,name:str(x.name),max_quantity:x.max_number_of_extra??null}))}});
      await test("ride24_price_snapshot",async()=>{
        const terms={...gcCatalogProposal([],types,[m],{},GC_CORFU_GEOGRAPHY).models[0],approved:true,currency:"EUR",rental_terms_verified:true,insurance_terms_verified:true,insurance_age_verified:true,insurance_excess:0,full_insurance:true,deposit_amount:0,no_credit_card:true,no_card_hold:true,unlimited_mileage:true,required_insurance_ids:[77],extras:[{id:81,code:"GOCARS_WIFI",approved:true,max_quantity:1}]};
        // Monetary-only test against synthetic sandbox terms; coverage verified separately.
        const group=gcCatalogGroup(m,terms,compact);
        gcPricedGroup(group,a,quote,s,terms,[77,81]);
        const snap=gcPricingSnapshot(quote,terms,{marginPercent:10,loyaltyPercent:0,exchangeRate:4.2,days:7});
        check(snap.partner_cents===47100,"PRICE_MISMATCH");return {partner_cents:snap.partner_cents,commission_cents:snap.commission_cents,gross_cents:snap.gross_cents};
      });
      await test("insurance_explicit_zero_excess_and_preauth",async()=>{
        const terms={rental_terms_verified:true,insurance_terms_verified:true,insurance_age_verified:true,no_card_hold:true,deposit_amount:0,insurance_excess:0,required_insurance_ids:[77]};
        return gcInsuranceIds(options,terms,40);
      });
      const mode=await request("/options/o_availability_mode");
      checks.push({name:"model_based_mode",pass:mode.value==="model_based",detail:{value:str(mode.value)}});
    }
    if(action==="scenarios"){
      const model=(pat:RegExp)=>{const a=models.filter(m=>pat.test([m.make,m.model].join(" ")));check(a.length===1,"MODEL_FIXTURE_MISSING");return a[0];};
      const vito=model(/mercedes.*vito/i),zafira=model(/opel.*zafira/i),duster=model(/dacia.*duster/i),jimny=model(/suzuki.*jimny/i);
      const cabrio=single(types,/cabrio/i,"CABRIO_MISSING"),minivan=single(types,/minivan/i,"MINIVAN_MISSING"),kavos=single(locations,/kavos.*hotel/i,"KAVOS_MISSING");
      await test("vito_blocked_zafira_available",async()=>{const a=await avail(minivan.id,"2027-08-10","2027-08-17");const v=stock(a,vito),z=stock(a,zafira);check(v===0&&z>0,"MINIVAN_AVAILABILITY_MISMATCH");return {vito:v,zafira:z};});
      await test("duster_reduced_stock",async()=>{const n=stock(await avail(duster.type_id,"2027-07-10","2027-07-20"),duster);check(n===1,"DUSTER_STOCK_MISMATCH");return n;});
      await test("jimny_maintenance",async()=>{const base=stock(await avail(jimny.type_id,"2027-01-03","2027-01-09"),jimny);const n=stock(await avail(jimny.type_id,"2027-01-10","2027-01-24"),jimny);check(base>0&&n===base-1,"JIMNY_STOCK_MISMATCH");return {baseline:base,blocked:n};});
      for(const [name,type,start,end] of [["cabrio_winter",cabrio.id,"2027-01-10","2027-01-17"],["cabrio_min_3_days",cabrio.id,"2027-07-12","2027-07-14"],["minivan_february",minivan.id,"2027-02-01","2027-02-14"]] as const)
        await test(name,async()=>{const rows=await avail(type,start,end);check(!rows.some(r=>Number(r.available_vehicles)>0),"BLACKOUT_MISMATCH");return {available:0};});
      for(const [name,m,from,to] of [["jimny_kavos_pickup",jimny,kavos,airport],["zafira_sidari_pickup",zafira,sidari,airport],["zafira_kavos_return",zafira,airport,kavos]] as const)
        await test(name,async()=>{const n=stock(await avail(m.type_id,"2027-07-12","2027-07-19",from,to),m);check(n===0,"LOCATION_RESTRICTION_MISMATCH");return n;});
    }
    return json({environment:"sandbox",action,passed:checks.every(x=>x.pass),checks,trace});
  }catch(e){const message=e instanceof Error?e.message:"UNKNOWN";return json({environment:"sandbox",action,passed:false,checks,trace,error:/^[A-Z0-9_:]+$/.test(message)?message:"SANDBOX_CHECK_FAILED"},422);}
});
