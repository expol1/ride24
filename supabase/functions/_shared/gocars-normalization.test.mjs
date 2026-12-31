import test from "node:test";
import assert from "node:assert/strict";
import {gcClassSuggestion,gcModelDisplay,gcDetailRow,gcCatalogProposal,gcLocationSuggestion,GC_CORFU_GEOGRAPHY} from "./gocars-normalization.mjs";
import {gcCatalogGroup,gcLocation,gcPricedGroup,gcSearchParams} from "./gocars-contract.mjs";
import {gcSharedRateBudget} from "./gocars-rate.mjs";
import {gcLiveBindingAllowed,gcLiveActivationAllowed,gcLiveCredentialAllowed,gcCheckoutAllowed} from "./gocars-environment.mjs";
const types=["Type A (economy)","Type B Compact","Type C Family Estate","Type D SUV","Type E Cabrio","Type F Minivan 9 Seats"].map((name,i)=>({id:i+1,name}));
const locs=["Airport","Port","Main Office","Corfu Town Office","Kavos Hotel Delivery","Sidari Hotel Delivery","Retired Office"].map((location_name,i)=>({id:i+101,location_name,status:i===6?"F":"T",front_active:i===6?"F":"T"}));
const models=types.map((t,i)=>({id:i+20,type_id:t.id,make:"Test Make",model:"Synthetic "+i,image_url:i===0?null:"https://sandbox.gocars.gr/model/"+i+".jpg"}));
const detail=Object.fromEntries(models.map((m,i)=>[m.id,{id:m.id,make:m.make,model:m.model,passengers:i===5?9:5,doors:5,transmission:i%2?"Automatic":"Manual",fuel:["Petrol","Diesel","Hybrid","LPG","Electric","Petrol"][i]}]));
test("six sandbox groups map to original Ride24 A–F, convertible receives descriptive category, not invented luxury",()=>{
  assert.deepEqual(types.map(t=>gcClassSuggestion(t.name)),["A","B","C","D","E","F"]);
  assert.equal(gcClassSuggestion("Type A"),null);
  const c=gcCatalogProposal(locs,types,models,detail,GC_CORFU_GEOGRAPHY);
  assert.deepEqual(c.models.map(m=>m.class_code),["A","B","C","D","E","F"]);
  assert.equal(c.models[4].features.body_type,"cabrio");
  assert.equal(c.models[5].seats,9);
  assert.equal(c.models[0].image,null);
  assert.equal(c.models[0].transmission,"manual");
  assert.equal(c.models[1].transmission,"automatic");
  assert.equal(c.models[1].fuel_type,"diesel");
  assert.equal(c.models[2].fuel_type,"hybrid");
  assert.equal(c.models[3].fuel_type,"lpg");
  assert.equal(c.models[0].bags,null);
  assert.ok(c.models.every(m=>!m.approved));
});
test("canonical Corfu points keep original IDs, hide inactive, port is seaport, no duplicated local fees",()=>{
  const c=gcCatalogProposal(locs,types,models,detail,GC_CORFU_GEOGRAPHY);
  assert.equal(c.locations.length,6);
  assert.equal(c.locations[0].location_name,"Corfu Airport (CFU)");
  assert.equal(c.locations[0].display_name,"Corfu Airport (CFU)");
  assert.equal(c.locations[1].type,"seaport");
  assert.equal(c.locations[1].location_name,"Corfu Port");
  assert.equal(c.locations[4].city,"Kavos");
  assert.equal(c.locations[5].city,"Sidari");
  assert.equal(c.locations[4].extra_fee_amount,null);
  assert.equal(c.locations[0].external_id,"101");
  assert.equal(gcLocationSuggestion({id:9,status:"T",front_active:"T",location_name:"Mystery Point"},GC_CORFU_GEOGRAPHY),null);
  assert.equal(gcLocation(locs[1],{...c.locations[1],approved:true}).type,"seaport");
  assert.equal(gcLocation(locs[6],{...c.locations[1],approved:true}),null);
});
test("wrong model detail, unknown attributes and unsafe photo never leak into another vehicle",()=>{
  const m=models[0];
  assert.equal(gcDetailRow({...detail[m.id],id:99},m),null);
  assert.equal(gcDetailRow({passengers:9},m),null);
  const d=gcModelDisplay({...m,image_url:"javascript:alert(1)"},types[0],{id:m.id,passengers:"x",transmission:"weird",fuel:"?"});
  assert.equal(d.image,null);assert.equal(d.seats,null);assert.equal(d.transmission,null);assert.equal(d.fuel_type,null);
  assert.equal(gcModelDisplay(m,types[0],{id:m.id,passengers:"3",doors:"2",fuel:"Petrol"}).seats,3);
  assert.throws(()=>gcCatalogGroup(m,{approved:true,external_id:"1:20",class_code:"A",category_name:"Different",currency:"EUR"},types[0]));
});
test("normalization metadata survives supplier period price and keeps real distinct model identity",()=>{
  const m=models[0],terms={approved:true,external_id:"1:20",class_code:"A",currency:"EUR",rental_terms_verified:true,full_insurance:true,deposit_amount:0,no_credit_card:true,no_card_hold:true,unlimited_mileage:true,required_insurance_ids:[77]};
  const g=gcCatalogGroup(m,terms,types[0],detail[m.id]);
  const s=gcSearchParams({pickup_date:"2027-07-12",return_date:"2027-07-19",pickup_time:"10:00",return_time:"10:00",pickup_location_id:"101",dropoff_location_id:"106"},2);
  const q={type_id:1,from:s.from,to:s.to,real_rental_days:7,car_rental_fee:300,age_fee:0,location_fee:30,out_of_hours_fee:0,extra_price:0,insurance:126,total_price:456,extras:[{extra_id:77,quantity:1}]};
  const priced=gcPricedGroup(g,{type_id:1,model_id:20,available_vehicles:1},q,s,terms,[77]);
  assert.equal(priced.features.number_of_doors,5);assert.equal(priced.features.category_name,types[0].name);
  assert.equal(priced.public_price_total,456);assert.equal(priced.driver_included,false);
});
test("shared rate limiter counts all calls and pricing subset and fails closed before HTTP",async()=>{
  const calls=[];const consume=async(...v)=>{calls.push(v);return true;};
  await gcSharedRateBudget(consume,"digest","/quote?from=abc");
  await gcSharedRateBudget(consume,"digest","/models");
  assert.deepEqual(calls,[["gocars_general","digest",50,60],["gocars_pricing","digest",12,60],["gocars_general","digest",50,60]]);
  await assert.rejects(gcSharedRateBudget(undefined,"digest","/quote"));
  await assert.rejects(gcSharedRateBudget(async()=>false,"digest","/quote"));
});
test("live release requires sandbox E2E, live tenant approval, actual active account, explicit Stripe and provider gate",()=>{
  const flags={SUPABASE_URL:"https://zwyerdeuvyzgkgwglowr.supabase.co",STRIPE_SECRET_KEY:"sk_live_fixture",
    GOCARS_LIVE_SALES_APPROVED:"true",GOCARS_LIVE_WRITE_ALLOWED:"true",GOCARS_STRIPE_FIRST_APPROVED:"true",GOCARS_LIVE_CANCELLATION_ALLOWED:"true"};
  const env=k=>flags[k];
  const c={api_url:"https://autorentcorfu.gocars.gr/api/v2",auth_type:"bearer",bearer_token:"test-fixture",
    gocars_consume_rate:async()=>true,gocars_account_active:true,gocars_api_enabled:false,
    gocars_config:{host:"autorentcorfu.gocars.gr",reviewed:true,currency:"EUR",live_read_verified:true,
       sandbox_e2e_verified:true,shared_rate_verified:true,commercial_terms_verified:true,model_based_verified:true,customer_fields_verified:true}};
  assert.equal(gcLiveBindingAllowed(c,env),true);assert.equal(gcLiveActivationAllowed(c,env),true);
  assert.equal(gcLiveCredentialAllowed(c,env),false);
  assert.equal(gcCheckoutAllowed({...c,gocars_api_enabled:true},env,"customer@example.net"),true);
  assert.equal(gcLiveCredentialAllowed({...c,gocars_api_enabled:true,gocars_account_active:false},env),false);
  assert.equal(gcLiveCredentialAllowed({...c,gocars_api_enabled:true,gocars_config:{...c.gocars_config,sandbox_e2e_verified:false}},env),false);
  assert.equal(gcLiveBindingAllowed({...c,api_url:"https://sandbox.gocars.gr/api/v2"},env),false);
  assert.equal(gcLiveCredentialAllowed({...c,gocars_api_enabled:true},k=>({...flags,GOCARS_LIVE_SALES_APPROVED:"false"})[k]),false);
});
test("actual GoCars enum values, luggages and Type A alias reviewed by tenant",()=>{
  const mini={id:6,type_id:48,make:"Fiat",model:"Panda"};
  const detail={id:6,type_id:48,make:"Fiat",model:"Panda",passengers:"3",doors:"3",luggages:"3",handbags:"44",air_condition:"aircondition",transmission:"manual",fuel:"hybrid_petrol"};
  const result=gcCatalogProposal([],[{id:48,name:"Type A"}],[mini],{6:detail},GC_CORFU_GEOGRAPHY);
  assert.equal(result.models[0].class_code,"A");assert.equal(result.models[0].fuel_type,"hybrid");
  assert.equal(result.models[0].bags,3);assert.equal(result.models[0].features.air_conditioning,true);assert.equal(result.models[0].approved,false);
  assert.equal(gcModelDisplay(mini,{name:"Type A"},{...detail,fuel:"gas_petrol",air_condition:"clima"}).fuel_type,"lpg");
  assert.equal(gcCatalogProposal([],[{id:48,name:"Type A"}],[mini],{6:detail},null).unmapped_models.length,1);
});
