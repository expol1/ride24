import test from "node:test";
import assert from "node:assert/strict";
import {gcGroupId,gcSearchParams,gcQuery,gcList,gcLocation,gcCatalogGroup,gcQuoteParams,gcPricedGroup,gcBookingStatus} from "./gocars-contract.mjs";
const input={pickup_date:"2027-06-01",return_date:"2027-06-05",pickup_time:"10:00",return_time:"11:00",pickup_location_id:"2",dropoff_location_id:"3"};
const search=gcSearchParams(input,4);
const row={id:4,type_id:2,make:"Kia",model:"Picanto",image_url:"https://example.com/car.jpg"};
const group=gcCatalogGroup(row,{approved:true,external_id:"2:4",class_code:"A",currency:"EUR"});
const available={type_id:2,model_id:4,available_vehicles:1};
const quote={type_id:2,from:search.from,to:search.to,real_rental_days:4,car_rental_fee:100,age_fee:0,location_fee:5,out_of_hours_fee:0,extra_price:0,insurance:20,total_price:125,extras:[{extra_id:9,quantity:1}]};
const reviewed={rental_terms_verified:true,currency:"EUR",full_insurance:true,deposit_amount:0,no_credit_card:true,no_card_hold:true,unlimited_mileage:true,required_insurance_ids:[9]};
test("composite ID preserves supplier type and model",()=>{assert.equal(gcGroupId(2,4),"2:4");assert.throws(()=>gcGroupId("x",4));});
test("local times, locations and age group are explicit",()=>{assert.equal(search.from,"2027-06-01 10:00:00");assert.equal(search.return_id,3);assert.throws(()=>gcSearchParams({...input,pickup_date:"2027-02-30"},4));assert.throws(()=>gcSearchParams(input,null));});
test("query encodes extras and both locations",()=>{const p=gcQuoteParams(search,2,4,[9,9]);assert.equal(p.extras,"9,9");assert.match(gcQuery("/quote",p),/extras=9%2C9/);});
test("pagination rejects truncated results",async()=>{assert.deepEqual(await gcList(async()=>({page:1,total:1,data:[{id:1}]}),"/models"),[{id:1}]);await assert.rejects(gcList(async()=>({page:1,total:1,data:[]}),"/models"));});
test("unapproved locations and catalog models withheld",()=>{assert.equal(gcLocation({id:1,front_active:"T",status:"T"},null),null);assert.equal(gcCatalogGroup(row,null),null);assert.equal(group.public_price,0);assert.equal(group.external_id,"2:4");});
test("price uses supplier total and includes disclosed fees",()=>{const r=gcPricedGroup(group,available,quote,search,reviewed,[9]);assert.equal(r.public_price_total,125);assert.equal(r.price_is_total,true);assert.equal(r.provider_quote_data.fees.location_fee,5);});
test("no quote without verified terms or insurance",()=>{assert.throws(()=>gcPricedGroup(group,available,quote,search,{...reviewed,no_credit_card:false},[9]));assert.throws(()=>gcPricedGroup(group,available,quote,search,reviewed,[]));});
test("wrong model, currency or stale dates fail closed",()=>{assert.throws(()=>gcPricedGroup(group,{...available,model_id:5},quote,search,reviewed,[9]));assert.throws(()=>gcPricedGroup(group,available,quote,search,{...reviewed,currency:"USD"},[9]));assert.throws(()=>gcPricedGroup(group,available,{...quote,to:"2027-07-01 11:00:00"},search,reviewed,[9]));});
test("negative or missing prices, unavailable cars and missing extras withheld",()=>{assert.throws(()=>gcPricedGroup(group,available,{...quote,total_price:null},search,reviewed,[9]));assert.throws(()=>gcPricedGroup(group,{...available,available_vehicles:0},quote,search,reviewed,[9]));assert.throws(()=>gcPricedGroup(group,available,{...quote,extras:[]},search,reviewed,[9]));});
test("status requires matching numeric reference and known status",()=>{assert.deepEqual(gcBookingStatus({id:1,status:"confirmed"},1),{reference:"1",booking_reference:"1",status:"confirmed"});assert.throws(()=>gcBookingStatus({id:2,status:"confirmed"},1));assert.throws(()=>gcBookingStatus({id:1,status:"OK"},1));});

import {gcAgeGroup,gcApprovedMinimumDays,gcInsuranceIds,gcSelectedExtras,gcReservationRequest,gcReceipt} from "./gocars-contract.mjs";
import {gcPricingSnapshot} from "./gocars-pricing.mjs";
import {gcRateBudget,gcRateCooldown} from "./gocars-rate.mjs";
const terms={...reviewed,insurance_terms_verified:true,insurance_age_verified:true,insurance_excess:0,
  additional_driver_id:10,additional_driver_free_verified:true,extras:[{id:11,code:"EQ-GPS",approved:true,max_quantity:2}]};
test("driver age uses actual range and rejects overlap and outside allowed age",()=>{
  const cfg={minimum_age:25,maximum_age:78};
  assert.equal(gcAgeGroup([{id:2,age_range:"25-64"},{id:3,age_range:"65-78"}],68,cfg),3);
  assert.throws(()=>gcAgeGroup([{id:2,age_range:"25-64"}],24,cfg));
  assert.throws(()=>gcAgeGroup([{id:2,age_range:"25-64"},{id:3,age_range:"60-78"}],60,cfg));
});
test("insurance requires known zero excess and preauthorisation, not a marketing name",()=>{
  assert.deepEqual(gcInsuranceIds([{id:9,excess_price:0,preauth_price:0}],terms,45),[9]);
  assert.throws(()=>gcInsuranceIds([{id:9,excess_price:800,preauth_price:0}],terms,45));
  assert.throws(()=>gcInsuranceIds([{id:9,excess_price:0}],terms,45));
});
test("selected supplier extras respect multiplicity, reviewed IDs and free driver selection",()=>{
  const rows=[{id:11,max_number_of_extra:2},{id:10,max_number_of_extra:1}];
  assert.deepEqual(gcSelectedExtras(rows,terms,[{id:"11",quantity:2}],true,[9]),[9,11,11,10]);
  assert.throws(()=>gcSelectedExtras(rows,terms,[{id:11,quantity:3}],false,[9]));
  assert.throws(()=>gcSelectedExtras(rows,terms,[{id:10,quantity:1}],false,[9]));
});
const pricedQuote={...quote,extras:[{extra_id:9,quantity:1,extra_total_price:20},{extra_id:11,quantity:2,extra_total_price:10,extra_name:"GPS"}],extra_price:10,total_price:135};
test("existing Ride24 snapshot sums rental, supplier charges, insurance and extras once",()=>{
  const s=gcPricingSnapshot(pricedQuote,terms,{marginPercent:10,loyaltyPercent:0,exchangeRate:4.2,days:4});
  assert.equal(s.partner_cents,13500);assert.equal(s.gross_cents,14850);assert.equal(s.online_pln_cents,5670);
  assert.equal(s.items.reduce((sum,x)=>sum+x.partner_cents,0),s.partner_cents);
  assert.throws(()=>gcPricingSnapshot({...pricedQuote,total_price:140},terms,{marginPercent:10,loyaltyPercent:0,exchangeRate:4.2,days:4}));
});
const prepared={ride24_booking_id:"e02efbac-4b3b-4533-9bc5-123456789abc",offer:gcPricedGroup(group,available,quote,search,reviewed,[9]),
  customer:{first_name:"Test",last_name:"Driver",email:"test@example.com",phone:"+300000000000"}};
const cfg={model_based_verified:true,customer_fields_verified:true,customer_fields:{first_name:"c_name",last_name:"c_surname",email:"c_email",phone:"c_phone"}};
test("booking request is model based, pending and has stable idempotency without price override",()=>{
  const a=gcReservationRequest(prepared,cfg);
  assert.equal(a.status,"pending");assert.equal(a.model_id,4);assert.deepEqual(a.extras,[9]);
  assert.match(a.idempotency_key,/^ride24-[a-f0-9-]+$/);assert.equal(a.idempotency_key,gcReservationRequest(prepared,cfg).idempotency_key);
  assert.equal(a.car_registration,undefined);assert.equal(a.total_price,undefined);assert.throws(()=>gcReservationRequest(prepared,{...cfg,model_based_verified:false}));
});
const receipt={id:25,status:"pending",car_model_id:4,car_type_id:2,pickup_location_id:2,return_location_id:3,
  from:search.from,to:search.to,total_price:125,extras:[{extra_id:9,quantity:1}]};
test("booking receipt requires exact identity, route, price and extras before status is accepted",()=>{
  assert.equal(gcReceipt(receipt,"25",prepared).status,"pending");
  assert.equal(gcReceipt({...receipt,status:"confirmed"},"25",prepared).status,"confirmed");
  assert.equal(gcReceipt({...receipt,status:"cancelled"},"25",prepared).status,"cancelled");
  assert.throws(()=>gcReceipt({...receipt,total_price:126},"25",prepared));
  assert.throws(()=>gcReceipt({...receipt,extras:[]},"25",prepared));
  assert.throws(()=>gcReceipt({...receipt,car_model_id:5},"25",prepared));
});
test("local budget stays under supplier pricing limit and honors Retry-After",()=>{
  for(let i=0;i<25;i++)gcRateBudget("test","/quote",1000);
  assert.throws(()=>gcRateBudget("test","/cars/available",1000));
  gcRateBudget("test","/models",1000);
  gcRateCooldown("test",Error("PARTNER_API_ERROR:HTTP:429:RETRY_AFTER:90"),1000);
  assert.throws(()=>gcRateBudget("test","/models",80000));
  gcRateBudget("test","/models",91000);
});
import {gcSandboxCheckoutEnabled,gcSandboxCredentialAllowed} from "./gocars-environment.mjs";
test("isolated checkout refuses production, live host, live Stripe and absent switches",()=>{
  const vals={SUPABASE_URL:"http://localhost:54321",RIDE24_DEPLOYMENT_ENVIRONMENT:"test",GOCARS_SANDBOX_CHECKOUT_ENABLED:"true",
    GOCARS_SANDBOX_WRITE_ALLOWED:"true",STRIPE_SECRET_KEY:"sk_test_fixture"};
  const env=k=>vals[k];
  assert.equal(gcSandboxCheckoutEnabled(env),true);
  assert.equal(gcSandboxCredentialAllowed({api_url:"https://sandbox.gocars.gr/api/v2",auth_type:"bearer",
    gocars_config:{host:"sandbox.gocars.gr",reviewed:true,sandbox_checkout_approved:true}},env),true);
  assert.equal(gcSandboxCredentialAllowed({api_url:"https://autorentcorfu.gocars.gr/api/v2",auth_type:"bearer",
    gocars_config:{host:"autorentcorfu.gocars.gr",reviewed:true,sandbox_checkout_approved:true}},env),false);
  assert.equal(gcSandboxCheckoutEnabled(k=>({...vals,SUPABASE_URL:"https://zwyerdeuvyzgkgwglowr.supabase.co"})[k]),false);
  assert.equal(gcSandboxCheckoutEnabled(k=>({...vals,STRIPE_SECRET_KEY:"sk_live_fixture"})[k]),false);
  assert.equal(gcSandboxCheckoutEnabled(k=>({...vals,GOCARS_SANDBOX_WRITE_ALLOWED:"false"})[k]),false);
});
test("GoCars explicit null preauthorization remains blocked unless separately confirmed for the tenant",()=>{
  const terms={rental_terms_verified:true,insurance_terms_verified:true,insurance_age_verified:true,no_card_hold:true,deposit_amount:0,insurance_excess:0,required_insurance_ids:[77]};
  const row={id:77,excess_price:"0",preauth_price:null,per_preauth:"booking",display_preauth_on_checkout:"F"};
  assert.throws(()=>gcInsuranceIds([row],terms,40),/GOCARS_INSURANCE_PREAUTH_UNVERIFIED/);
  assert.deepEqual(gcInsuranceIds([row],{...terms,null_preauth_means_none_verified:true},40),[77]);
  assert.throws(()=>gcInsuranceIds([{...row,preauth_price:undefined}],{...terms,null_preauth_means_none_verified:true},40));
  assert.throws(()=>gcInsuranceIds([{...row,display_preauth_on_checkout:"T"}],{...terms,null_preauth_means_none_verified:true},40));
});

test("a documented but unreviewed group minimum cannot authorize an offer",()=>{
  assert.equal(gcApprovedMinimumDays({minimum_rental_days:3}),null);
  assert.equal(gcApprovedMinimumDays({minimum_rental_days:3,minimum_rental_days_verified:true}),3);
  assert.equal(gcApprovedMinimumDays({minimum_rental_days:1,minimum_rental_days_verified:true}),1);
  assert.equal(gcApprovedMinimumDays({minimum_rental_days:"3",minimum_rental_days_verified:true}),null);
  assert.equal(gcApprovedMinimumDays({minimum_rental_days:0,minimum_rental_days_verified:true}),null);
});
