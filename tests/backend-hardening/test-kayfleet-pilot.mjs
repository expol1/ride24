import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  KAYFLEET_PARTNER_ID as FAST,
  KAYFLEET_TEST_USER_ID as TESTER,
  isKayfleetPilot, kayfleetBookingAllowed,
} from "../../supabase/functions/_shared/kayfleet-pilot.mjs";
const partner={id:FAST,api_provider:"kayfleet",api_enabled:true,api_status:"pilot",
  api_settings:{pilot_enabled:true,pilot_user_id:TESTER}};
test("Fast Rent pilot is scoped to the exact stored account, not a supplied email",()=>{
 assert.equal(isKayfleetPilot(partner),true);
 assert.equal(kayfleetBookingAllowed(partner,TESTER),true);
 assert.equal(kayfleetBookingAllowed(partner,"ffffffff-ffff-4fff-8fff-ffffffffffff"),false);
 assert.equal(isKayfleetPilot({...partner,api_settings:{pilot_enabled:true,pilot_user_id:"spoofed"}}),false);
 assert.equal(isKayfleetPilot({...partner,api_enabled:false}),false);
 assert.equal(isKayfleetPilot({...partner,api_status:"draft"}),false);
 assert.equal(isKayfleetPilot({...partner,api_settings:{pilot_enabled:false,pilot_user_id:TESTER}}),false);
 assert.equal(isKayfleetPilot({...partner,id:"ffffffff-ffff-4fff-8fff-ffffffffffff"}),false);
});
test("Full production release requires certified active state; the pilot does not grant it",()=>{
 assert.equal(kayfleetBookingAllowed({...partner,api_status:"active"},TESTER),false);
 assert.equal(kayfleetBookingAllowed({...partner,api_status:"active",
   api_settings:{kayfleet_certified:true}}, "ffffffff-ffff-4fff-8fff-ffffffffffff"),true);
 assert.equal(kayfleetBookingAllowed({...partner,api_status:"active",
   api_enabled:false,api_settings:{kayfleet_certified:true}}, TESTER),false);
 assert.equal(kayfleetBookingAllowed({...partner,api_status:"synced",
   api_settings:{kayfleet_certified:true}}, TESTER),false);
 assert.equal(kayfleetBookingAllowed({id:"unrelated",api_provider:"arvent_kolaycar"},TESTER),true);
});
test("Quote, extras, booking, checkout and fulfillment gate the exact test user",async()=>{
 const paths=[
  "supabase/functions/booking-options/index.ts",
  "supabase/functions/create-booking-request/index.ts",
  "supabase/functions/create_checkout_session/index.ts",
  "supabase/functions/_shared/api-payment-runtime.ts",
 ];
 for(const file of paths){
  const src=await readFile(new URL("../../"+file,import.meta.url),"utf8");
  assert.match(src,/kayfleetBookingAllowed/,"missing pilot access guard: "+file);
  assert.match(src,/KAYFLEET_PARTNER_ID/,"missing partner-specific check: "+file);
 }
});
test("Pilot search can quote unlisted Fast groups without marking them active for local €0 results",async()=>{
 const search=await readFile(new URL("../../supabase/functions/search-api/index.ts",import.meta.url),"utf8");
 assert.match(search,/const pilotFast = isKayfleetPilot\(partner\)/);
 assert.match(search,/if \(!allowStagedFast\) query = query.eq\("active", true\)/);
 assert.match(search,/if \(!carClass \|\| \(carClass.active !== true && !pilotFast\)\) continue/);
 const page=await readFile(new URL("../../results.html",import.meta.url),"utf8");
 assert.match(page,/\.neq\('partner_id', '776e8e67-0d41-4349-801c-f48fecfdc1d5'\)/);
});
test("Both environment flags remain mandatory before the pilot can write a LIVE supplier booking",async()=>{
 const s=await readFile(new URL("../../supabase/functions/_shared/kayfleet-paid-fulfillment.ts",import.meta.url),"utf8");
 assert.match(s,/KAYFLEET_STRIPE_FIRST_APPROVED/);
 assert.match(s,/KAYFLEET_LIVE_WRITE_ALLOWED/);
 const c=await readFile(new URL("../../supabase/functions/_shared/api-provider-fulfillment.ts",import.meta.url),"utf8");
 assert.match(c,/provider==='kayfleet'&&kayfleetPaymentApproved\(\)/);
});
