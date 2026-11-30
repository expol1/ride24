import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import ts from "typescript";
import * as kayfleetPilot from "../../supabase/functions/_shared/kayfleet-pilot.mjs";

const id="776e8e67-0d41-4349-801c-f48fecfdc1d5";
const live="kf_live_"+"L".repeat(48); // dummy, never a real credential
const sandboxTest="kf_test_"+"T".repeat(48);
const source=await readFile(new URL("../../supabase/functions/_shared/partner-api.ts",import.meta.url),"utf8");
const js=ts.transpileModule(source,{compilerOptions:{
  target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS
}}).outputText;
function fixture({partnerId=id,provider="kayfleet",enabled=true,
  certified=true,secret=live,host="https://kayfleet.fastrentcarcy.com"}={}){
  const events=[];
  const data={partner_id:partnerId,api_url:host,api_key:sandboxTest,
    api_secret:"sandbox-test-only",extra_headers:{"X-Other":"not-live"},
    auth_type:"custom_headers",endpoints:{groups:"/vehicle-groups"}};
  const partner={api_provider:provider,api_enabled:enabled,
    api_settings:{kayfleet_certified:certified}};
  const admin={from:table=>({
    select(){return this;},
    eq(){return this;},
    async maybeSingle(){events.push(table);return {data:table==="partners"?partner:data,error:null};},
  })};
  const sandbox={exports:{},URL,Headers,TextEncoder,AbortController,setTimeout,clearTimeout,
    require:name=>name.includes("kayfleet-pilot")?kayfleetPilot:(()=>{throw Error(name)})(),
    Deno:{env:{get:k=>k==="KAYFLEET_LIVE_API_KEY"?secret:undefined}},
    console,Number,String,Object,Array,Promise,Error};
  vm.runInNewContext(js,sandbox);
  return {load:()=>sandbox.exports.loadPartnerCredentials(admin,partnerId),events};
}
test("Fast Rent activated and certified resolves ONLY secure LIVE Edge secret",async()=>{
  const f=fixture();
  const c=await f.load();
  assert.equal(c.api_key,live);
  assert.equal(c.api_url,"https://kayfleet.fastrentcarcy.com");
  assert.equal(c.auth_type,"custom_headers");
  assert.equal(Object.keys(c.extra_headers||{}).length,0);
  assert.equal(c.api_secret,null);
  assert.equal(c.endpoints && Object.keys(c.endpoints).length,0);
  assert.equal(f.events.join(","),"partner_api_credentials,partners");
});
test("Fast Rent pre-launch TEST credentials stay intact while api_enabled is false",async()=>{
  const c=await fixture({enabled:false}).load();
  assert.equal(c.api_key,sandboxTest);
});
test("Another provider never receives KayFleet LIVE secret",async()=>{
  const c=await fixture({provider:"custom",enabled:true}).load();
  assert.equal(c.api_key,sandboxTest);
});
test("An uncertified active KayFleet account is never allowed to fall back to TEST",async()=>{
  await assert.rejects(fixture({certified:false}).load(),
    /KAYFLEET_LIVE_SCOPE_INVALID/);
});
test("Fast Rent LIVE key cannot be routed to another partner ID",async()=>{
  await assert.rejects(fixture({partnerId:"00000000-0000-4000-8000-000000000001"}).load(),
    /KAYFLEET_LIVE_SCOPE_INVALID/);
});
test("Fast Rent LIVE key cannot be routed to unapproved API host",async()=>{
  await assert.rejects(fixture({host:"https://other.example.com"}).load(),
    /KAYFLEET_LIVE_SCOPE_INVALID/);
});
test("Missing or malformed LIVE secret fails closed after activation",async()=>{
  for (const secret of [null,"","kf_test_123","wrong", "kf_live_short"]) {
    await assert.rejects(fixture({secret}).load(),/KAYFLEET_LIVE_KEY_UNAVAILABLE/);
  }
});
test("KayFleet partner activation gate checks LIVE secret and E2E flags",async()=>{
  const admin=await readFile(new URL("../../supabase/functions/api-partner-admin/index.ts",import.meta.url),"utf8");
  assert.match(admin,/Deno\.env\.get\("KAYFLEET_LIVE_API_KEY"\)/);
  assert.match(admin,/Deno\.env\.get\("KAYFLEET_STRIPE_FIRST_APPROVED"\)/);
  assert.match(admin,/Deno\.env\.get\("KAYFLEET_LIVE_WRITE_ALLOWED"\)/);
  assert.match(admin,/kayfleet_certified === true/);
  assert.ok(!admin.includes("credentials?.api_key?.startsWith(\"kf_live_\")"));
});
