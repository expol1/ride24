import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import ts from "typescript";
import {sharedCyprusAirportCriteria} from "../../supabase/functions/_shared/provider-normalization.mjs";
const read=async p=>readFile(new URL("../../"+p,import.meta.url),"utf8");
const adapter=await read("supabase/functions/_shared/kayfleet-adapter.ts");
const js=ts.transpileModule(adapter,{compilerOptions:{
  target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,
}}).outputText;
const sandbox={exports:{},require:n=>{
  assert.match(n,/partner-api/);
  return {partnerApiRequest:async()=>{throw Error("Read-only offline tests do not call partner API");}};
},URL,URLSearchParams,Intl,Date,console,Number,Math,String,Object,Error};
vm.runInNewContext(js,sandbox);
const {normalizeKayFleetLocations,normalizeKayFleetGroups}=sandbox.exports;
const supplierLocations=[
 ["Larnaca Airport","Larnaca Airport",0,0],
 ["Paphos Airport","Paphos Airport",25,25],
 ["Nicosia HQ","Nicosia HQ",0,0],
 ["Limassol","Limassol",20,20],
 ["Protaras","Protaras",20,20],
 ["Agia Napa","Agia Napa",20,20],
].map(([location_id,name,pickup_fee,dropoff_fee])=>({location_id,name,currency:"EUR",pickup_fee,dropoff_fee}));
const supplierGroups=[
 ["mini","Mini","A","Mini"],["economy","Economy","A","Ekonomiczny"],
 ["compact-hybrid","Compact-Hybrid","B","Kompakt hybrydowy"],
 ["midsize","Midsize","C","Klasa średnia"],
 ["standard-suv","Standard SUV","D","SUV standardowy"],
 ["full-size-suv","Fullsize SUV","D","Duży SUV"],
 ["luxury","Luxury","E","Klasa premium"],
 ["passenger-van","Passenger Van","F","Van osobowy"],
 ["van","VAN","F","Van"],
];
test("All six KayFleet IDs map to stable Cyprus Ride24 public pickup points",()=>{
  const locations=normalizeKayFleetLocations({locations:supplierLocations});
  assert.equal(locations.length,6);
  assert.deepEqual(locations.map(x=>x.external_id),supplierLocations.map(x=>x.location_id));
  assert.deepEqual(locations.map(x=>x.location_name),
    ["Larnaca Airport (LCA)","Paphos Airport (PFO)","Nicosia HQ","Limassol","Protaras","Agia Napa"]);
  assert.deepEqual(locations.map(x=>x.type),["airport","airport","office","city","city","city"]);
  assert.ok(locations.every(x=>x.region===""&&x.country==="Cyprus"));
  assert.equal(locations[1].extra_fee_amount,25);
  assert.equal(locations[1].return_fee_amount,25);
  assert.ok(locations.every(x=>x.display_name===x.location_name));
});
test("Laima and Fast Rent share one public LCA/PFO search identity, not supplier foreign keys",()=>{
 const locations=normalizeKayFleetLocations({locations:supplierLocations});
 const laima=[
  {country:"Cyprus",city:"Larnaca",region:"",location_name:"Larnaca Airport (LCA)",type:"airport"},
  {country:"Cyprus",city:"Paphos",region:"",location_name:"Paphos Airport (PFO)",type:"airport"},
 ];
 const searchKey=x=>[x.country,x.city,x.location_name,x.type].map(v=>String(v||"").toLowerCase()).join("|");
 assert.equal(new Set([...laima,...locations.slice(0,2)].map(searchKey)).size,2);
 assert.notEqual(locations[0].external_id,laima[0].location_name);
 assert.notEqual(locations[1].external_id,laima[1].location_name);
 for(const l of laima) {
  const identity=sharedCyprusAirportCriteria({...l,locationName:l.location_name,
    id:"laima-uuid",displayName:l.location_name});
  assert.equal(identity.id,"");
  assert.equal(identity.locationName,l.location_name);
 }
 assert.equal(sharedCyprusAirportCriteria({country:"Turkey",type:"airport",city:"Larnaca",
   locationName:"Larnaca Airport (LCA)",id:"other-uuid"}).id,"other-uuid");
 assert.equal(sharedCyprusAirportCriteria({country:"Cyprus",type:"city",city:"Paphos",
   locationName:"Paphos City",id:"laima-city-uuid"}).id,"laima-city-uuid");
});
test("All nine KayFleet categories match Ride24 A Economy B Compact C Sedan D SUV E Premium F Van",()=>{
 const normalized=normalizeKayFleetGroups({vehicle_groups:supplierGroups.map(([group_id,name])=>({
   group_id,name,seats:null,bags:null,currency:"EUR",daily_price_from:50,
   image_url:null,insurance_excess:0,
 }))});
 assert.equal(normalized.length,9);
 assert.deepEqual(normalized.map(x=>x.class_code),supplierGroups.map(x=>x[2]));
 for(let i=0;i<normalized.length;i++) {
   assert.equal(normalized[i].external_id,supplierGroups[i][0]);
   assert.equal(normalized[i].features.kayfleet_category_name_pl,supplierGroups[i][3]);
   assert.notEqual(normalized[i].model,supplierGroups[i][1]);
   assert.ok(normalized[i].image?.startsWith("https://"));
   assert.equal(normalized[i].transmission,"automatic");
   assert.equal(normalized[i].public_price,0,"supplier price_from must never be treated as a live offer");
   assert.equal(normalized[i].seats,[null,5,5,5,5,5,5,7,null][i],"use published capacity only");
   assert.equal(normalized[i].bags,[null,2,3,3,3,4,3,6,null][i],"use published luggage capacity only");
 }
 assert.throws(()=>normalizeKayFleetGroups({vehicle_groups:[{
   group_id:"new-unmapped",name:"New",currency:"EUR",daily_price_from:60,
 }]}),/KAYFLEET_GROUP_UNMAPPED/);
 assert.throws(()=>normalizeKayFleetLocations({locations:[{
  location_id:"unknown-cyprus",name:"Unknown",currency:"EUR",pickup_fee:0,dropoff_fee:0,
 }]}),/KAYFLEET_LOCATION_UNMAPPED/);
});
test("KayFleet staged sync cannot publish active groups or points before approval",async()=>{
 const source=await read("supabase/functions/api-partner-admin/index.ts");
 assert.match(source,/partner\.api_provider === "kayfleet"\s*\?\s*\(partner\.api_enabled === true && location\.active !== false\)/);
 assert.match(source,/partner\.api_provider === "kayfleet"\s*\?\s*\(partner\.api_enabled === true && group\.active !== false\)/);
});
test("Ride24 result prices do not double-charge KayFleet location fees or guess capacity",async()=>{
 const source=await read("results.html");
 assert.match(source,/if \(\["caravel", "kayfleet"\]\.includes\(car\.partners\?\.api_provider\)\) return \[car, 0\]/);
 assert.match(source,/kayfleet_customer_total_cents/);
 assert.match(source,/kayfleet_category_name_pl/);
 assert.match(source,/\.neq\('partner_id', '776e8e67-0d41-4349-801c-f48fecfdc1d5'\)/,
   "Fast Rent placeholder 0 EUR category rows must never be sold as local listings");
 assert.match(source,/car\.partners\?\.api_provider === "kayfleet" \? "—" : fallbackFeat\.seats/);
 const search=await read("supabase/functions/search-api/index.ts");
 assert.match(search,/partner\.api_provider === "kayfleet" \? \{ api_provider: "kayfleet" \}/);
 assert.match(source,/car\.example_model \|\| car\.model/);
 assert.match(search,/sharedCyprusAirportCriteria\(criteriaFromBody\(body, "pickup"\)\)/);
 assert.match(search,/sharedCyprusAirportCriteria\(criteriaFromBody\(body, "dropoff"\)\)/);
});
