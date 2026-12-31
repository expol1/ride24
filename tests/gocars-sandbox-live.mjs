// Manual acceptance on the supplier's ISOLATED sandbox only. Uses the same
// contract and normalization as Ride24, never a production key/URL or Supabase.
// No raw response, credentials, PII or curl Authorization output is printed.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {gcList,gcQuery,gcSearchParams,gcQuoteParams,gcGroupId,gcAgeGroup,gcCatalogGroup,gcPricedGroup,gcInsuranceIds,gcReservationRequest,gcReceipt} from "../supabase/functions/_shared/gocars-contract.mjs";
import {gcCatalogProposal,GC_CORFU_GEOGRAPHY} from "../supabase/functions/_shared/gocars-normalization.mjs";
import {gcPricingSnapshot} from "../supabase/functions/_shared/gocars-pricing.mjs";
import {gcRateBudget,gcRateCooldown} from "../supabase/functions/_shared/gocars-rate.mjs";
const token=process.env.GOCARS_SANDBOX_API_KEY?.trim();
const BASE="https://sandbox.gocars.gr/api/v2";
async function request(path,method="GET",body=null,headers={}){
  if(!/^\/(?:locations(?:\/front-active)?|car-types(?:\/\d+\/(?:insurances|extras))?|models(?:\/\d+\/details)?|age-groups|insurances|extras(?:\/\d+\/quote)?|cars\/available|quote|reservations(?:\/\d+)?|options\/o_availability_mode)(?:\?.*)?$/.test(path))throw Error("UNAPPROVED_ROUTE");
  if(method!=="GET"&&process.env.GOCARS_SANDBOX_WRITE!=="1")throw Error("WRITE_NOT_APPROVED");
  gcRateBudget("single_sandbox_runner",path);
  const response=await fetch(BASE+path,{method,headers:{Authorization:"Bearer "+token,Accept:"application/json",...(body?{"Content-Type":"application/json"}:{}),...headers},body:body?JSON.stringify(body):undefined,redirect:"error",signal:AbortSignal.timeout(15000)});
  if(!response.ok){
    const err=Error("PARTNER_API_ERROR:HTTP:"+response.status+(response.status===429&&/^\d+$/.test(response.headers.get("retry-after")||"")?":RETRY_AFTER:"+response.headers.get("retry-after"):""));
    gcRateCooldown("single_sandbox_runner",err);throw err;
  }
  if(!String(response.headers.get("content-type")).toLowerCase().includes("json"))throw Error("RESPONSE_NOT_JSON: supplier verification or unexpected content; stopped");
  return await response.json();
}
const list=(path,params={})=>gcList(request,path,params);
const pass=x=>console.log("PASS: "+x);
const sameName=(rows,pattern)=>{const a=rows.filter(r=>pattern.test(String(r.location_name??r.name??"")));assert.equal(a.length,1,"Fixture name unique");return a[0];};
async function run(){
  const [locations,types,models,ages]=await Promise.all([list("/locations/front-active"),list("/car-types"),list("/models"),list("/age-groups")]);
  assert.equal(locations.filter(x=>x.front_active==="T"&&x.status==="T").length,6);
  assert.equal(types.length,6);assert.equal(models.length,14);
  const details={};
  for(const model of models){
    try{details[String(model.id)]=await request("/models/"+model.id+"/details");}
    catch(e){if(!["PARTNER_API_ERROR:HTTP:404","PARTNER_API_ERROR:HTTP:405","PARTNER_API_ERROR:HTTP:403"].includes(e.message))throw e;details[String(model.id)]=null;}
  }
  const normalized=gcCatalogProposal(locations,types,models,details,GC_CORFU_GEOGRAPHY);
  assert.equal(normalized.locations.length,6);assert.equal(normalized.models.length,14);
  assert.equal(normalized.unmapped_locations.length,0);assert.equal(normalized.unmapped_models.length,0);
  // The supplier has since populated a photo URL for the Panda; missing-photo behavior is tested with a local fixture.
  assert.ok(normalized.models.find(m=>m.external_id.endsWith(":6")));
  assert.ok(normalized.models.every(x=>x.class_code&&x.seats&&x.transmission&&x.fuel_type),"Model attributes must be available from supplier, not guessed");
  pass("14 models, 6 normalized locations, classes, photos/specs");
  const airport=sameName(locations,/^airport$|^corfu airport$/i),sidari=sameName(locations,/sidari.*hotel/i);
  const compact=sameName(types,/compact/i);
  const age=gcAgeGroup(ages,40,{minimum_age:25,maximum_age:78});
  const search=gcSearchParams({pickup_date:"2027-07-12",return_date:"2027-07-19",pickup_time:"10:00",return_time:"10:00",pickup_location_id:String(airport.id),dropoff_location_id:String(sidari.id)},age);
  const avail=await list("/cars/available",{...search,type_id:compact.id});
  const selected=avail.find(x=>Number(x.type_id)===Number(compact.id)&&x.available_vehicles>0);
  assert.ok(selected,"Compact available");
  const quote=await request(gcQuery("/quote",gcQuoteParams(search,compact.id,selected.model_id,[77,81])));
  assert.equal(Number(quote.total_price),471,"Supplier's documented example, using 10:00–10:00");
  assert.equal(Number(quote.location_fee),30);
  pass("EUR 471 quoted example (airport to Sidari, full protection and Wi-Fi), EUR 30 return fee");
  for(const [id,status] of [[15,"pending"],[16,"confirmed"],[17,"cancelled"],[18,"cancelled"]]){
    const r=await request("/reservations/"+id);
    assert.equal(Number(r.id),id);assert.equal(r.status,status);
  }
  pass("Four supplier-owned fixtures read only");
  const [minivans,summer]=[sameName(types,/minivan/i),gcSearchParams({pickup_date:"2027-08-10",return_date:"2027-08-17",pickup_time:"10:00",return_time:"10:00",pickup_location_id:String(airport.id),dropoff_location_id:String(airport.id)},age)];
  const vans=await list("/cars/available",{...summer,type_id:minivans.id});
  assert.ok(!vans.some(v=>Number(v.model_id)===79&&v.available_vehicles>0));
  assert.ok(vans.some(v=>v.available_vehicles>0));pass("Vito blocked; alternative van available");
  const modelBy=(pattern)=>{
    const found=models.filter(m=>pattern.test([m.make,m.model].join(" ")));
    assert.equal(found.length,1,"Supplier fixture model is unique");return found[0];
  };
  const duster=modelBy(/dacia.*duster/i),jimny=modelBy(/suzuki.*jimny/i),zafira=modelBy(/opel.*zafira/i);
  const cabrio=sameName(types,/cabrio/i),kavos=sameName(locations,/kavos.*hotel/i);
  const availability=async (type,start,end,from=airport,to=airport)=>list("/cars/available",{
    ...gcSearchParams({pickup_date:start,return_date:end,pickup_time:"10:00",return_time:"10:00",
      pickup_location_id:String(from.id),dropoff_location_id:String(to.id)},age),
    type_id:Number(type)
  });
  const stock=(rows,model)=>rows.find(r=>Number(r.model_id)===Number(model.id))?.available_vehicles??0;
  assert.equal(stock(await availability(duster.type_id,"2027-07-10","2027-07-20"),duster),1);
  pass("Duster reduced availability");
  const baselineJimny=stock(await availability(jimny.type_id,"2027-01-03","2027-01-09"),jimny);
  assert.ok(baselineJimny>0);
  assert.equal(stock(await availability(jimny.type_id,"2027-01-10","2027-01-24"),jimny),baselineJimny-1);
  pass("Jimny maintenance reduces stock by one");
  assert.ok(!(await availability(cabrio.id,"2027-01-10","2027-01-17")).some(r=>r.available_vehicles>0));
  assert.ok(!(await availability(cabrio.id,"2027-07-12","2027-07-14")).some(r=>r.available_vehicles>0));
  assert.ok(!(await availability(minivans.id,"2027-02-01","2027-02-14")).some(r=>r.available_vehicles>0));
  pass("Cabrio season and minimum duration; minivan February blackout");
  assert.equal(stock(await availability(jimny.type_id,"2027-07-12","2027-07-19",kavos,airport),jimny),0);
  assert.equal(stock(await availability(zafira.type_id,"2027-07-12","2027-07-19",sidari,airport),zafira),0);
  assert.equal(stock(await availability(zafira.type_id,"2027-07-12","2027-07-19",airport,kavos),zafira),0);
  pass("Hotel delivery location restrictions");
  const mode=await request("/options/o_availability_mode");
  assert.equal(mode.value,"model_based");
  const insurance=await list("/car-types/"+compact.id+"/insurances");
  const extras=await list("/car-types/"+compact.id+"/extras");
  assert.ok(extras.some(x=>Number(x.id)===81));
  const terms={...normalized.models.find(m=>m.external_id===gcGroupId(compact.id,selected.model_id)),approved:true,currency:"EUR",
    rental_terms_verified:true,insurance_terms_verified:true,insurance_age_verified:true,insurance_excess:0,
    full_insurance:true,deposit_amount:0,no_credit_card:true,no_card_hold:true,unlimited_mileage:true,required_insurance_ids:[77],
    extras:[{id:81,code:"GOCARS_WIFI",approved:true,max_quantity:1}]};
  const ids=gcInsuranceIds(insurance,terms,40);assert.deepEqual(ids,[77]);
  const m=models.find(x=>Number(x.id)===Number(selected.model_id));
  const group=gcCatalogGroup(m,terms,compact,details[String(m.id)]);
  const offer=gcPricedGroup(group,selected,quote,search,terms,[77,81]);
  const pricing=gcPricingSnapshot(quote,terms,{marginPercent:10,loyaltyPercent:0,exchangeRate:4.2,days:7});
  assert.equal(pricing.partner_cents,47100);pass("same Ride24 item snapshot and supplier total without double charges");
  if(process.env.GOCARS_SANDBOX_WRITE!=="1"){
    console.log("READ-ONLY PASS; reservation lifecycle and Stripe E2E NOT certified.");return;
  }
  let fields;
  try{fields=JSON.parse(process.env.GOCARS_SANDBOX_CUSTOMER_FIELDS||"");}catch{throw Error("Review actual sandbox c_* fields; configure GOCARS_SANDBOX_CUSTOMER_FIELDS before enabling writes.");}
  const p={ride24_booking_id:randomUUID(),offer,customer:{first_name:"Ride24",last_name:"Sandbox",email:"ride24.sandbox@example.com",phone:"+300000000000"}};
  const body=gcReservationRequest(p,{customer_fields_verified:true,model_based_verified:true,customer_fields:fields});
  let ref=null;
  try{
    const reply=await request("/reservations","POST",body,{"Idempotency-Key":body.idempotency_key});
    assert.equal(reply.status,"OK");
    ref=String(reply.id);assert.match(ref,/^[1-9]\d*$/);assert.ok(!["1","15","16","17","18"].includes(ref));
    assert.equal(gcReceipt(await request("/reservations/"+ref),ref,p).status,"pending");
    const replay=await request("/reservations","POST",body,{"Idempotency-Key":body.idempotency_key});
    assert.equal(String(replay.id),ref);pass("pending booking and idempotent replay");
    await request("/reservations/"+ref,"PATCH",{status:"confirmed"});
    assert.equal(gcReceipt(await request("/reservations/"+ref),ref,p).status,"confirmed");pass("confirmed own sandbox reservation");
  }finally{
    if(ref&&/^[1-9]\d*$/.test(ref)&&!["1","15","16","17","18"].includes(ref)){
      // Only a reference created in this process and exactly reconciled may be cancelled.
      gcReceipt(await request("/reservations/"+ref),ref,p);
      await request("/reservations/"+ref,"PATCH",{status:"cancelled"});
      assert.equal(gcReceipt(await request("/reservations/"+ref),ref,p).status,"cancelled");pass("own reservation cancelled and read back");
    }
  }
  console.log("Supplier sandbox lifecycle passed. Independent Ride24 Stripe test, voucher, refund and LIVE tenant checks remain required.");
}

if(!token){
  console.log("SKIPPED: GOCARS_SANDBOX_API_KEY not configured; no supplier requests; not certification.");
  process.exitCode=2;
} else {
  try{await run();}
  catch(e){console.error("GoCars sandbox FAILED: "+(e?.code||e?.message||"UNKNOWN").replaceAll(token,"[REDACTED]").slice(0,250));process.exitCode=1;}
}
