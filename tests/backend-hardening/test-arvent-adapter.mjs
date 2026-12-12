import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import ts from "typescript";
import * as contract from "../../supabase/functions/_shared/arvent-kolaycar-contract.mjs";
import * as license from "../../supabase/functions/_shared/arvent-driver-eligibility.mjs";
import * as arventExtrasPricing from "../../supabase/functions/_shared/arvent-extras-pricing.mjs";

const source=await readFile(new URL("../../supabase/functions/_shared/arvent-kolaycar.ts",import.meta.url),"utf8");
const transformed=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},reportDiagnostics:true});
assert.equal(transformed.diagnostics?.length||0,0,"Arvent adapter must parse as TypeScript");
const durationSource=await readFile(new URL("../../supabase/functions/_shared/rental-duration.ts",import.meta.url),"utf8");
const durationCompiled=ts.transpileModule(durationSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const durationSandbox={exports:{}};vm.runInNewContext(durationCompiled,durationSandbox);

function setup({licenseYears=0,allowWrites=false,savedStatus=0,savedSipp="CDAR",savedRef="A-1",requiredExtras=null,supplierDays=null,extrasDays=null,savedPrice=100,savedDeposit=0,savedPickupLocation=9,savedReservationExtras=null,savedGetAgencyRef=null,save401=false,cancelResponse=null,pickupLocation=9,dropoffLocation=9,returnDay=19,rentalTotal=100,oneWayFee=0,oneWayCertified=false,receiptPayAtPickup=false,bookingPrice=100,quoteExtraCents=0,cancelChangesStatus=false}={}){
 const calls=[];
 let cancellationClaimed=false, evidence=null;
 const transport={
  sanitizePartnerPayload:x=>x,
  partnerApiRequest:async (credentials,path,request={})=>{
   calls.push({auth_type:credentials.auth_type,username:credentials.username,password:credentials.password,
    bearer_token:credentials.bearer_token,path,request});
   if(path==="/users/authenticate")return {success:true,resultCode:0,data:{token:"SYNTHETIC_BEARER_TOKEN"}};
   if(path.startsWith("/locations/cities"))return {success:true,resultCode:0,data:[{CityId:7,CityName:"Example City"}]};
   if(path.startsWith("/locations"))return {success:true,resultCode:0,data:[{locationId:9,
    countryCode:"TR",cityId:7,locationName:"Example Airport",isPickup:true,isAirport:true,iataCode:"AYT"}]};
   if(path.startsWith("/vehicles/list"))return {success:true,resultCode:0,data:[{
    vehicleId:100,vehicleName:"Example Category",sippCode:"CDAR"}]};
   if(path.startsWith("/vehicles?"))return {success:true,resultCode:0,data:[{
    vehicleId:100,vehicleName:"Example Category",sippCode:"CDAR",
    currencyCode:"EUR",isAvailable:true,depositPrice:0,depositCreditCardRequired:false,
    excess:0,rentalConditions:[{conditionCode:"7",conditionName:"Full Insurance"}],
    vendorMinimumDriverAge:21,vendorMinimumDrivingLicenseAge:licenseYears,totalKMLimit:0,totalPrice:rentalTotal,oneWayFee,rentalDuration:supplierDays,reservationToken:"00000000-0000-4000-8000-000000000001"}]};
   if(path.startsWith("/extras?"))return {success:true,resultCode:0,
    data:{vehicle:{vehicleId:100,sippCode:"CDAR",currencyCode:"EUR",isAvailable:true,
     excess:0,rentalConditions:[{conditionCode:"7",conditionName:"Full Insurance"}],
     depositPrice:0,depositCreditCardRequired:false,vendorMinimumDriverAge:21,vendorMinimumDrivingLicenseAge:licenseYears,totalKMLimit:0,
     totalPrice:rentalTotal,oneWayFee,rentalDuration:extrasDays,reservationToken:"00000000-0000-4000-8000-000000000001",
     pickupLocationId:pickupLocation,returnLocationId:dropoffLocation,
     pickupDateTime:"2030-12-16T10:00:00",returnDateTime:`2030-12-${returnDay}T10:00:00`},
     extras:requiredExtras}};
   if(path==="/reservations/save"&&save401)throw Error("PARTNER_API_ERROR:HTTP:401");
   if(path==="/reservations/save")return {success:true,resultCode:0,
    data:{reservationNumber:savedRef,sippCode:savedSipp,agencyReservationReference:"R24-XYZ",reservationStatusType:savedStatus,
     excess:0,rentalConditions:[{conditionName:"Full Insurance"}],totalPrice:savedPrice,currencyCode:"EUR",depositPrice:savedDeposit,
     reservationExtras:savedReservationExtras,
     pickupLocationId:savedPickupLocation,returnLocationId:dropoffLocation,pickupDate:"2030-12-16T10:00:00",returnDate:`2030-12-${returnDay}T10:00:00`,
     oneWayFee, ...(receiptPayAtPickup?{oneWayFeePayToDelivery:true,extraPricePayToDelivery:true,paidAmount:0}:{}),
     depositCreditCardRequired:false,totalKMLimit:0}};
   if(path.startsWith("/reservations?")&&path.includes("agencyReservationReference="))
    return {success:true,resultCode:0,data:{reservationNumber:savedRef,sippCode:savedSipp,
     agencyReservationReference:"R24-XYZ",reservationStatusType:0}};
   if(path.startsWith("/reservations?"))return {success:true,resultCode:0,
    data:{reservationNumber:savedRef,sippCode:savedSipp,reservationStatusType:savedStatus,
     ...(evidence?{reservationTokenText:"00000000-0000-4000-8000-000000000001",agencyReservationReference:"R24-XYZ"}:{}),
     ...(savedGetAgencyRef!==null?{agencyReservationReference:savedGetAgencyRef}:{}),
     excess:0,rentalConditions:[{conditionName:"Full Insurance"}],totalPrice:savedPrice,currencyCode:"EUR",depositPrice:savedDeposit,
     reservationExtras:savedReservationExtras,
     pickupLocationId:savedPickupLocation,returnLocationId:dropoffLocation,pickupDate:"2030-12-16T10:00:00",returnDate:`2030-12-${returnDay}T10:00:00`,
     oneWayFee, ...(receiptPayAtPickup?{oneWayFeePayToDelivery:true,extraPricePayToDelivery:true,paidAmount:0}:{}),
     depositCreditCardRequired:false,totalKMLimit:0}};
   if(path.startsWith("/reservations/cancel?")){if(cancelChangesStatus)savedStatus=3;return cancelResponse||{success:true,data:{reservationNumber:"A-1",reservationStatusType:3}};}
   throw Error("Unexpected supplier endpoint "+path.split("?")[0]);
  },
 };
 const supabase={serviceClient:()=>({from:(table)=>({insert:async(row)=>{
   if(table==="arvent_dispatch_evidence"){if(evidence)return {error:{code:"23505"}};evidence=row;return {error:null};}
   assert.equal(table,"arvent_cancel_attempts");
   if(cancellationClaimed)return {error:{code:"23505"}};
   cancellationClaimed=true;return {error:null};
  },select:()=>({
   eq(){return this;},limit(){return this;},
   async maybeSingle(){return {data:table==="arvent_dispatch_evidence"?evidence:table==="api_quotes"?
    {external_group_id:"CDAR",pickup_location_external_id:String(pickupLocation),dropoff_location_external_id:String(dropoffLocation),raw_response:{ride24_options:{arvent_extra:{extras_cents:quoteExtraCents}}}}:
    {reservation_code:"R24-XYZ",client_email:"synthetic@example.invalid",partner_currency:"EUR",
     partner_net_price_snapshot:bookingPrice,api_quote_id:"10000000-0000-4000-8000-000000000001",
     start_date:"2030-12-16",end_date:`2030-12-${returnDay}`,pickup_time:"10:00:00",return_time:"10:00:00"},
    error:null};}
  })})})};
 const require=name=>name==="./partner-api.ts"?transport:
  name==="./ride24-security.ts"?supabase:
  name==="./arvent-kolaycar-contract.mjs"?contract:
  name==="./arvent-driver-eligibility.mjs"?license:
  name==="./arvent-extras-pricing.mjs"?arventExtrasPricing:
  name==="./rental-duration.ts"?durationSandbox.exports:
  (()=>{throw Error("Unexpected import "+name)})();
 const sandbox={exports:{},require,Deno:{env:{get:key=>key==="ARVENT_ONE_WAY_CERTIFIED"&&oneWayCertified?"true":allowWrites&&["ARVENT_KOLAYCAR_WRITE_ALLOWED","ARVENT_STRIPE_FIRST_APPROVED"].includes(key)?"true":undefined}},URLSearchParams,URL,console,crypto,TextEncoder};
 vm.runInNewContext(transformed.outputText,sandbox);
 return {...sandbox.exports,calls};
}
const creds={partner_id:"00000000-0000-4000-8000-000000000099",
 api_url:"https://racapi.arventcarrental.com",auth_type:"custom_headers",
 username:"dummy_user",password:"dummy_password"};
const input={pickup_location_id:"9",dropoff_location_id:"9",pickup_date:"2030-12-16",
 return_date:"2030-12-19",pickup_time:"10:00",return_time:"10:00",currency:"EUR"};

test("auth is JSON-only without Authorization headers, then Bearer for GET",async()=>{
 const a=setup();
 await a.arventTestConnection(creds);
 assert.equal(a.calls[0].path,"/users/authenticate");
 assert.equal(a.calls[0].request.method,"POST");
 assert.equal(a.calls[0].request.body.username,"dummy_user");
 assert.equal(a.calls[0].auth_type,"custom_headers");
 assert.equal(a.calls[0].username,null);
 assert.equal(a.calls[1].auth_type,"bearer");
 assert.equal(a.calls[1].bearer_token,"SYNTHETIC_BEARER_TOKEN");
 assert.equal(a.calls[1].password,null);
});
test("locations and catalog work read-only and do not trigger mutations",async()=>{
 const a=setup();
 const locations=await a.arventFetchLocations(creds);
 assert.equal(locations[0].city,"Antalya");
 assert.equal(locations[0].display_name,"Antalya Airport (AYT)");
 const groups=await a.arventFetchGroups(creds);
 assert.equal(groups[0].public_price,0);
 assert.ok(a.calls.every(call=>call.path!=="/reservations/save"));
});
test("live search sends EUR and dd.MM.yyyy then strips token",async()=>{
 const a=setup();
 const offers=await a.arventSearch(creds,input);
 assert.equal(offers.length,1);
 assert.equal(offers[0].public_price_total,100);
 assert.ok(a.calls.find(c=>c.path.includes("pickupDate=16.12.2030")));
 assert.ok(a.calls.find(c=>c.path.includes("currencyCode=EUR")));
 assert.ok(!JSON.stringify(offers).includes("00000000-0000-4000-8000-000000000001"));
});
test("offer extras read returns supplier codes, prices and one additional driver without posting a reservation",async()=>{
 const a=setup({requiredExtras:[
  {code:2,name:"IMM insurance",price:4.99,extraRentalType:3,extraQuantityIncreasable:false,isRequired:false},
  {code:6,name:"Bebek Koltuğu",price:8,extraRentalType:1,extraQuantityIncreasable:true,isRequired:false},
 ]});
 const result=await a.arventReadOfferExtras(creds,input,{vehicle_id:"100",sipp:"CDAR",total_amount:100});
 assert.equal(result.status,"present");
 assert.equal(result.items.length,2);
 assert.equal(result.items[0].code,"2");
 assert.equal(result.items[0].kind,"other");
 assert.equal(result.items[0].price_eur,4.99);
 assert.equal(result.items[0].booking_confirmed,false);
 assert.equal(result.items[1].code,"6");
 assert.ok(a.calls.some(x=>x.path.startsWith("/extras?")));
 assert.ok(a.calls.every(x=>x.path!=="/reservations/save"));
 assert.ok(!JSON.stringify(result).includes("00000000-0000-4000-8000-000000000001"));
});

test("supplier extras null remains an empty, read-only offer, not a failed booking",async()=>{
 const a=setup({requiredExtras:null});
 const result=await a.arventReadOfferExtras(creds,input,{vehicle_id:"100",sipp:"CDAR",total_amount:100});
 assert.equal(result.status,"none");
 assert.deepEqual(result.items,[]);
 assert.ok(a.calls.every(x=>x.path!=="/reservations/save"));
});

test("mismatched group or price cannot access offer extras nor create a booking",async()=>{
 for(const quote of [{vehicle_id:"100",sipp:"EDMR",total_amount:100},{vehicle_id:"100",sipp:"CDAR",total_amount:101}]){
  const a=setup();
  await assert.rejects(()=>a.arventReadOfferExtras(creds,input,quote),/ARVENT_OFFER_CHANGED/);
  assert.ok(!a.calls.some(x=>x.path.startsWith("/extras?")));
 }
});

test("supplier-confirmed rental duration determines day-based billing; disagreement blocks the quote",async()=>{
 const a=setup({supplierDays:3,extrasDays:3,requiredExtras:[{code:"TEST-driver",name:"Extra driver",
   price:7,extraRentalType:1,extraQuantityIncreasable:false,isRequired:false}]});
 const preview=await a.arventReadOfferExtras(creds,input,{vehicle_id:"100",sipp:"CDAR",total_amount:100});
 assert.equal(preview.billed_days,3);
 const changed=setup({supplierDays:3,extrasDays:4,requiredExtras:[]});
 await assert.rejects(()=>changed.arventReadOfferExtras(creds,input,{vehicle_id:"100",sipp:"CDAR",total_amount:100}),
   /ARVENT_EXTRAS_QUOTE_CHANGED/);
});
test("Arvent does not misclassify unknown mandatory extras as optional",async()=>{
 const a=setup({requiredExtras:[{code:6,name:"Infant seat",price:9,
   extraRentalType:"rental",extraQuantityIncreasable:false}]});
 await assert.rejects(()=>a.arventReadOfferExtras(creds,input,
   {vehicle_id:"100",sipp:"CDAR",total_amount:100}),/REQUIRED_EXTRAS_UNVERIFIED/);
 assert.ok(a.calls.every(x=>x.path!=="/reservations/save"));
});
test("server guard prevents any supplier creation or cancellation in unapproved environment",async()=>{
 const a=setup();
 await assert.rejects(()=>a.arventCreateBooking(creds,{...input,partner_discount_percent:0,
  partner_amount:100}),/WRITES_NOT_CERTIFIED/);
 await assert.rejects(()=>a.arventCancelBooking(creds,"A-1"),/WRITES_NOT_CERTIFIED/);
 assert.equal(a.calls.length,0);
});
test("origin allowlist blocks sending auth credentials to other hosts",async()=>{
 const a=setup();
 await assert.rejects(()=>a.arventTestConnection({...creds,api_url:"https://attacker.invalid"}),/ARVENT_ORIGIN/);
 assert.equal(a.calls.length,0);
});
test("reservation status lookup uses server-side stored email and stays pending",async()=>{
 const a=setup();
 const result=await a.arventBookingStatus(creds,"A-1");
 assert.equal(result.status,"pending");
 const lookup=a.calls.find(c=>c.path.startsWith("/reservations?"));
 assert.ok(lookup.path.includes("customerEmail=synthetic%40example.invalid"));
});

test("timeout recovery reads by reference and surname, then verifies by supplier number and email",async()=>{
 const a=setup({savedGetAgencyRef:"R24-XYZ"});
 const recovered=await a.arventLookupByAgencyReference(creds,syntheticBooking);
 assert.equal(recovered.booking_reference,"A-1");
 assert.equal(recovered.status,"pending");
 assert.ok(a.calls.some(x=>x.path.includes("agencyReservationReference=R24-XYZ&customerSurname=Customer&languageType=EN")));
 assert.ok(a.calls.some(x=>x.path.includes("reservationNumber=A-1&customerEmail=")));
 const mismatch=await setup({savedGetAgencyRef:"OTHER"}).arventLookupByAgencyReference(creds,syntheticBooking);
 assert.equal(mismatch.needs_manual_review,true);
 assert.equal(mismatch.booking_reference,undefined);
 assert.ok(a.calls.every(x=>x.path!=="/reservations/save"));
});
const syntheticBooking={...input,partner_discount_percent:0,partner_amount:100,
 idempotency_key:"ride24:synthetic",ride24_booking_id:"R24-XYZ",reservation_code:"R24-XYZ",
 vehicle_group_id:"CDAR",main_driver:{name:"Example Customer",age:30,license_first_issued:"2024-01-01"},client_email:"example@example.com",
 client_phone:"000000000",provider_quote_data:{provider:"arvent_kolaycar",vehicle_id:"100",sipp:"CDAR",total_amount:100}};
test("approved status 1 only clears review after price and contract verification",async()=>{
 const a=setup({allowWrites:true,savedStatus:1});
 const result=await a.arventCreateBooking(creds,syntheticBooking);
 assert.equal(result.status,"pending");
 assert.equal((await a.arventBookingStatus(creds,"A-1")).status,"confirmed");
 assert.equal(result.needs_manual_review,false);
 assert.equal(a.calls.filter(c=>c.path==="/reservations/save").length,1);
});
test("Arvent rejects IMM code 2 before any supplier reservation write",async()=>{
 const inputWithDriver={...syntheticBooking,partner_amount:112,rental_amount:100,extras_amount:12,
   extras_pricing_certified:true,extra_billing_map:{},
   extra_selections:[{code:'2',quantity:1,total_cents:1200,required:false,billing:'day'}],
   additional_driver:null,supplier_note:'Additional driver included'};
 const a=setup({allowWrites:true,savedStatus:1,savedPrice:112,supplierDays:3,extrasDays:3,
   requiredExtras:[{code:2,name:'IMM',price:4,extraRentalType:1,extraQuantityIncreasable:false,isRequired:false}]});
 await assert.rejects(()=>a.arventCreateBooking(creds,inputWithDriver),/ARVENT_FAILED_BEFORE_SAVE/);
 assert.equal(a.calls.filter(c=>c.path==="/reservations/save").length,0);
});
test("received 0 stays in provider_pending for safe polling, never triggers voucher",async()=>{
 const a=setup({allowWrites:true,savedStatus:0});
 const result=await a.arventCreateBooking(creds,syntheticBooking);
 assert.equal(result.status,"pending");
 assert.equal(result.needs_manual_review,false);
 assert.ok(result.booking_reference);
});
test("changed amount or deposit in saved reservation requires manual review",async()=>{
 for(const options of [{savedPrice:101},{savedDeposit:2000}]){
  const a=setup({allowWrites:true,savedStatus:1,...options});
  const result=await a.arventCreateBooking(creds,syntheticBooking);
  assert.equal(result.needs_manual_review,true,JSON.stringify(options));
 }
});

test("status 1 returns confirmed only if actual supplier EUR price and terms match booking",async()=>{
 const a=setup({savedStatus:1});
 const confirmed=await a.arventBookingStatus(creds,"A-1");
 assert.equal(confirmed.status,"confirmed");
 assert.equal(confirmed.needs_manual_review,false);
 for(const options of [{savedStatus:1,savedPrice:115},{savedStatus:1,savedDeposit:50}]){
  const changed=setup(options);
  const row=await changed.arventBookingStatus(creds,"A-1");
  assert.equal(row.status,"pending",JSON.stringify(options));
  assert.equal(row.needs_manual_review,true,JSON.stringify(options));
 }
});

test("approved supplier confirmation with changed pickup must never reach voucher",async()=>{
 const a=setup({savedStatus:1,savedPickupLocation:10});
 const status=await a.arventBookingStatus(creds,"A-1");
 assert.equal(status.status,"pending");
 assert.equal(status.needs_manual_review,true);
 const b=setup({allowWrites:true,savedStatus:1,savedPickupLocation:10});
 const created=await b.arventCreateBooking(creds,syntheticBooking);
 assert.equal(created.status,"pending");
 assert.equal(created.route_mismatch,true);
});

test("HTTP 401 cannot replay SaveReservation POST and risk double-booking",async()=>{
 const a=setup({allowWrites:true,save401:true});
 await assert.rejects(()=>a.arventCreateBooking(creds,syntheticBooking),/HTTP:401/);
 assert.equal(a.calls.filter(c=>c.path==="/reservations/save").length,1);
});

test("live extras:null with verified token-bound vehicle does not prevent booking",async()=>{
 const a=setup({allowWrites:true,savedStatus:1});
 const created=await a.arventCreateBooking(creds,syntheticBooking);
 assert.equal(created.status,"pending");
 const save=a.calls.find(x=>x.path==="/reservations/save");
 assert.ok(save);
 assert.equal(JSON.stringify(save.request.body.extras),"[]");
});

test("customer SIPP group cannot be swapped for a different supplier vehicle category",async()=>{
 const a=setup({allowWrites:true,savedStatus:1});
 const wrong={...syntheticBooking,vehicle_group_id:"MDMR"};
 await assert.rejects(()=>a.arventCreateBooking(creds,wrong),/ARVENT_FAILED_BEFORE_SAVE/);
 assert.equal(a.calls.filter(c=>c.path==="/reservations/save").length,0);
});

test("changed saved SIPP cannot confirm in either adapter path",async()=>{
 // Absent sippCode is the real live Arvent shape and is covered separately.
 for(const savedSipp of ["EDMR"]){
  const a=setup({allowWrites:true,savedStatus:1,savedSipp});
  for(const result of [await a.arventCreateBooking(creds,syntheticBooking),await a.arventBookingStatus(creds,"A-1")]){
   assert.equal(result.status,"pending");
   assert.equal(result.needs_manual_review,true);
  }
 }
});
test("Arvent status 1 cannot confirm a different Ride24 agency reference, despite matching amount and route",async()=>{
 const ok=await setup({savedStatus:1,savedGetAgencyRef:"R24-XYZ"}).arventBookingStatus(creds,"A-1");
 assert.equal(ok.status,"confirmed");
 assert.equal(ok.agency_reference_verified,true);
 const missing=await setup({savedStatus:1,savedGetAgencyRef:null}).arventBookingStatus(creds,"A-1");
 assert.equal(missing.status,"confirmed");
 assert.equal(missing.agency_reference_verified,null);
 const mismatch=await setup({savedStatus:1,savedGetAgencyRef:"R24-OTHER"}).arventBookingStatus(creds,"A-1");
 assert.equal(mismatch.status,"pending");
 assert.equal(mismatch.needs_manual_review,true);
 assert.equal(mismatch.agency_reference_verified,false);
 assert.equal(mismatch.terms_verified,false);
});

test("supplier status 3 with wrong agency reference is NOT enough to authorize an automatic refund",async()=>{
 const a=setup({allowWrites:true,savedStatus:3,savedGetAgencyRef:"R24-OTHER"});
 const s=await a.arventBookingStatus(creds,"A-1");
 assert.equal(s.status,"cancelled");
 assert.equal(s.needs_manual_review,true);
 const cancelled=await a.arventCancelBooking(creds,"A-1");
 assert.equal(cancelled.status,"cancelled");
 assert.equal(cancelled.needs_manual_review,true);
 assert.equal(a.calls.filter(x=>x.path.startsWith("/reservations/cancel?")).length,1);
});
test("different reservation number cannot confirm or trigger refund through polling",async()=>{
 for(const savedStatus of [1,3])
  await assert.rejects(setup({savedStatus,savedRef:"OTHER"}).arventBookingStatus(creds,"A-1"),/REFERENCE_MISMATCH/);
});
test("mandatory supplement without explicit zero price blocks supplier POST",async()=>{
 for(const price of [undefined,null,"",1]){
  const a=setup({allowWrites:true,requiredExtras:[{isRequired:true,code:"EX",price}]});
  await assert.rejects(a.arventCreateBooking(creds,syntheticBooking),/ARVENT_FAILED_BEFORE_SAVE/);
  assert.equal(a.calls.some(x=>x.path==="/reservations/save"),false);
 }
});
test("live reservation responses without sippCode confirm only on matching money, route and terms",async()=>{
 const a=setup({allowWrites:true,licenseYears:2,savedStatus:1,savedSipp:null});
 assert.equal((await a.arventCreateBooking(creds,syntheticBooking)).status,"pending");
 assert.equal((await a.arventBookingStatus(creds,"A-1")).status,"confirmed");
 const other=setup({allowWrites:true,licenseYears:2,savedStatus:1,savedSipp:"PDAR"});
 assert.equal((await other.arventCreateBooking(creds,syntheticBooking)).status,"pending");
 assert.equal((await other.arventBookingStatus(creds,"A-1")).status,"pending");
});
test("a one-cent increase cannot confirm a supplier booking",async()=>{
 const a=setup({allowWrites:true,savedStatus:1,savedPrice:100.01});
 assert.equal((await a.arventCreateBooking(creds,syntheticBooking)).status,"pending");
 assert.equal((await a.arventBookingStatus(creds,"A-1")).status,"pending");
});

test("overlapping cancellations issue one supplier POST and then reconcile by GET",async()=>{
 const a=setup({allowWrites:true,savedStatus:3});
 const results=await Promise.all([a.arventCancelBooking(creds,"A-1"),a.arventCancelBooking(creds,"A-1")]);
 assert.ok(results.every(result=>result.status==="cancelled"));
 assert.equal(a.calls.filter(call=>call.path.startsWith("/reservations/cancel?")).length,1);
 // Both the claimant (read-back after POST) and the overlapping caller confirm by GET.
 assert.equal(a.calls.filter(call=>call.path.startsWith("/reservations?")).length,2);
});
test("Arvent status 3 requires exact supplier price, deposit, route and agency reference before refund",async()=>{
 const ok=await setup({savedStatus:3,savedPrice:100,savedDeposit:0,savedPickupLocation:9,
  savedGetAgencyRef:"R24-XYZ"}).arventBookingStatus(creds,"A-1");
 assert.equal(ok.status,"cancelled");
 assert.equal(ok.needs_manual_review,false);
 for(const mismatch of [
  {savedPrice:101},
  {savedDeposit:50},
  {savedPickupLocation:10},
  {savedGetAgencyRef:"R24-OTHER"}
 ]){
  const a=setup({savedStatus:3,...mismatch});
  const result=await a.arventBookingStatus(creds,"A-1");
  assert.equal(result.status,"cancelled",JSON.stringify(mismatch));
  assert.equal(result.needs_manual_review,true,JSON.stringify(mismatch));
  assert.equal(result.terms_verified,false,JSON.stringify(mismatch));
 }
});
test("cancellation is confirmed only by supplier status 3 read back after the POST",async()=>{
 // Undocumented success body without reservation data is still verified by GET.
 const ok=setup({allowWrites:true,savedStatus:3,cancelResponse:{success:true,resultCode:0,data:true}});
 const done=await ok.arventCancelBooking(creds,"A-1");
 assert.equal(done.status,"cancelled");
 assert.equal(done.booking_reference,"A-1");
 // A cancel POST claiming success while the supplier still shows "approved" is not a cancellation.
 const stale=setup({allowWrites:true,savedStatus:1,cancelResponse:{success:true,data:{reservationNumber:"A-1",reservationStatusType:3}}});
 const pending=await stale.arventCancelBooking(creds,"A-1");
 assert.equal(pending.status,"pending");
 assert.equal(pending.needs_manual_review,true);
 // A business failure is never read back as success and never retried.
 const refused=setup({allowWrites:true,savedStatus:3,cancelResponse:{success:false,resultCode:5,data:null}});
 await assert.rejects(refused.arventCancelBooking(creds,"A-1"),/ARVENT_BUSINESS_FAILURE/);
 assert.equal(refused.calls.filter(call=>call.path.startsWith("/reservations/cancel?")).length,1);
});
test("checkout validates token-bound extras without saving a supplier booking",async()=>{
 const a=setup({requiredExtras:[{code:"INS",isRequired:true,price:5}]});
 await assert.rejects(a.arventVerifyCheckout(creds,syntheticBooking),/REQUIRED_EXTRAS/);
 assert.equal(a.calls.some(call=>call.path==="/reservations/save"),false);
});

test("positive supplier driving-licence tenure is checked before SaveReservation",async()=>{
 const approved=setup({allowWrites:true,licenseYears:10});
 await assert.rejects(()=>approved.arventCreateBooking(creds,syntheticBooking),/ARVENT_FAILED_BEFORE_SAVE/);
 assert.equal(approved.calls.filter(c=>c.path==="/reservations/save").length,0);
 const eligible=setup({allowWrites:true,licenseYears:2,savedStatus:1});
 const confirmed=await eligible.arventCreateBooking(creds,syntheticBooking);
 assert.equal(confirmed.status,"pending");
 assert.equal(eligible.calls.filter(c=>c.path==="/reservations/save").length,1);
});

test("a persisted dispatch claim permits only one SaveReservation",async()=>{
 const a=setup({allowWrites:true});
 const results=await Promise.allSettled([a.arventCreateBooking(creds,syntheticBooking),a.arventCreateBooking(creds,syntheticBooking)]);
 assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
 assert.equal(a.calls.filter(x=>x.path==="/reservations/save").length,1);
});
test("verified offer product is sent as an exact string with one piece",async()=>{
 const code="TEST-driver-007";
 const a=setup({allowWrites:true,supplierDays:3,extrasDays:3,savedPrice:112,
   requiredExtras:[{code,name:"Additional driver",price:4,extraRentalType:1,isRequired:false}],
   savedReservationExtras:[{code,piece:1}]});
 const result=await a.arventCreateBooking(creds,{...syntheticBooking,rental_amount:100,partner_amount:112,
   extras_amount:12,extras_pricing_certified:true,driver_code:code,
   extra_selections:[{code,quantity:1,billing:"day",total_cents:1200}]});
 assert.equal(result.needs_manual_review,false);
 const body=a.calls.find(x=>x.path==="/reservations/save").request.body;
 assert.deepEqual(JSON.parse(JSON.stringify(body.extras)),[{code,piece:1}]);
 assert.equal(body.payment.paymentType,3);
 assert.equal(body.pricing.paidAmount,0);
});
test("status 6 only releases the refund after verified readback",async()=>{
 for(const [price,ok] of [[100,true],[101,false]]){
   const result=await setup({savedStatus:6,savedPrice:price}).arventBookingStatus(creds,"A-1");
   assert.equal(result.definitive_rejection,ok);
   assert.equal(result.needs_manual_review,!ok);
 }
});

test("combined Ankara-Antalya and live-priced Mn41: verify, save, confirm and cancel in isolated supplier simulation",async()=>{
 const code="Mn41", rental=269.49, fee=160.05, extra=14.48, pickup=283.97;
 const scenario={allowWrites:true,oneWayCertified:true,pickupLocation:7,dropoffLocation:12,
  savedPickupLocation:7,returnDay:20,rentalTotal:rental,oneWayFee:fee,supplierDays:4,extrasDays:4,
  savedStatus:1,savedPrice:pickup,bookingPrice:pickup,quoteExtraCents:1448,
  receiptPayAtPickup:true,cancelChangesStatus:true,
  requiredExtras:[{code,name:"Ek Sürücü",price:3.62,extraRentalType:1,isRequired:false,extraQuantityIncreasable:false}],
  savedReservationExtras:[{code,piece:1}]};
 const booking={...syntheticBooking,pickup_location_id:"7",dropoff_location_id:"12",
  return_date:"2030-12-20",partner_amount:pickup,rental_amount:rental,extras_amount:extra,
  provider_quote_data:{...syntheticBooking.provider_quote_data,total_amount:rental,one_way_fee:fee},
  extras_pricing_certified:true,driver_code:code,
  extra_selections:[{code,quantity:1,billing:"day",total_cents:1448}]};
 const a=setup(scenario);
 const offers=await a.arventSearch(creds,booking);
 assert.equal(offers.length,1);
 assert.equal(offers[0].public_price_total,rental);
 assert.equal(offers[0].provider_quote_data.one_way_fee,fee);
 await a.arventVerifyCheckout(creds,booking);
 assert.equal(a.calls.filter(x=>x.path==="/reservations/save").length,0);
 const created=await a.arventCreateBooking(creds,booking);
 assert.equal(created.needs_manual_review,false);
 const saves=a.calls.filter(x=>x.path==="/reservations/save");
 assert.equal(saves.length,1);
 assert.deepEqual(JSON.parse(JSON.stringify(saves[0].request.body.extras)),[{code,piece:1}]);
 assert.equal(saves[0].request.body.payment.paymentType,3);
 assert.equal(saves[0].request.body.payment.extraPricePayToDelivery,true);
 assert.equal(saves[0].request.body.payment.oneWayFeePayToDelivery,true);
 assert.equal(saves[0].request.body.pricing.paidAmount,0);
 const confirmed=await a.arventBookingStatus(creds,"A-1");
 assert.equal(confirmed.status,"confirmed");
 assert.equal(confirmed.terms_verified,true);
 assert.equal(confirmed.extras_verified,true);
 const cancelled=await a.arventCancelBooking(creds,"A-1");
 assert.equal(cancelled.status,"cancelled");
 assert.equal(cancelled.needs_manual_review,false);
 for(const mismatch of [{receiptPayAtPickup:false},{savedReservationExtras:[]},{savedPrice:283.98}]){
  const b=setup({...scenario,...mismatch});
  await b.arventCreateBooking(creds,booking);
  const result=await b.arventBookingStatus(creds,"A-1");
  assert.notEqual(result.status,"confirmed");
  assert.equal(result.needs_manual_review,true);
 }
 const blocked=setup({...scenario,oneWayCertified:false});
 assert.equal((await blocked.arventSearch(creds,booking)).length,0);
 await assert.rejects(()=>blocked.arventVerifyCheckout(creds,booking),/ARVENT_ONE_WAY_PAYMENT_UNVERIFIED/);
 assert.equal(blocked.calls.length,0);
});
