import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const html=readFileSync(new URL('../../partner-dashboard.html',import.meta.url),'utf8');
const script=[...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m=>m[1]).find(s=>s.includes('async function showSignedAgreement()'));
const fn=script.slice(script.indexOf('async function showSignedAgreement()'),script.indexOf('window.showReviewModal ='));
test('panel script parses and partner selects omit private data and wildcard returns',()=>{
  new vm.Script(script);
  assert.doesNotMatch(html,/^\s*agreement_snapshot,\s*$/m);
  assert.doesNotMatch(html,/\.from\(["']partners["']\)\s*\.update\([^\n]*\)\s*\.eq\([^\n]*\)\s*\.select\(\)/);
});
function fixture(response,partner={id:'own',agreement_snapshot:'{"content":"stale"}'}){
  const alerts=[],calls=[],nodes=new Map(),custom=[];
  const ctx=vm.createContext({partnerData:partner,db:{rpc:async(name,args)=>{calls.push([name,args.p_partner_id]);if(response instanceof Error)throw response;return response;}},alert:x=>alerts.push(x), partnerText:(_,en)=>en, getPartnerLang:()=> 'en', partnerLabel:()=>{},sanitizeAgreementHtml:s=>s,document:{getElementById:id=>{if(!nodes.has(id))nodes.set(id,{style:{},innerHTML:''});return nodes.get(id)}},window:{Ride24CustomAgreement:{showSigned:async(s,d)=>{custom.push([s,d]);}}}});
  vm.runInContext(fn,ctx);
  return {run:()=>ctx.showSignedAgreement(),alerts,calls,nodes,custom};
}
test('legacy signed agreement is shown from RPC without using cached snapshot',async()=>{
  const f=fixture({data:{partner_id:'own',agreement_snapshot:JSON.stringify({lang:'en',content:'<p>original</p>'})}});
  await f.run();assert.deepEqual(f.calls,[['ride24_get_partner_private_agreement','own']]);assert.equal(f.nodes.get('signed-agreement-content').innerHTML,'<p>original</p>');assert.equal(f.nodes.get('view-agreement-modal').style.display,'flex');
});
test('custom PDF uses unchanged renderer',async()=>{
  const doc={sha256:'test'};const f=fixture({data:{partner_id:'own',agreement_snapshot:{source:'custom_pdf'}}},{id:'own',custom_agreement_document:doc});
  await f.run();assert.equal(f.custom.length,1);assert.equal(f.custom[0][1],doc);assert.equal(f.alerts.length,0);
});
test('missing, denied, foreign, corrupt or failing RPC results never open preview',async()=>{
  for(const response of [{data:null},{error:{code:'42501'}},{data:{partner_id:'foreign',agreement_snapshot:{content:'wrong'}}},{data:{partner_id:'own',agreement_snapshot:'invalid'}},{data:{partner_id:'own',agreement_snapshot:null}},new Error('network')]){
    const f=fixture(response);await f.run();assert.equal(f.alerts.length,1);assert.notEqual(f.nodes.get('view-agreement-modal')?.style.display,'flex');
  }
});
test('missing partner ID never calls RPC',async()=>{const f=fixture({data:null},{});await f.run();assert.equal(f.calls.length,0);assert.equal(f.alerts.length,1);});
