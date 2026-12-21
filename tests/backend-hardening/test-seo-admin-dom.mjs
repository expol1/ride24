// Actual admin markup and UI module, isolated from external services and Auth.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {JSDOM,VirtualConsole} from 'jsdom';
import * as core from '../../assets/js/seo-content.js';
const read=path=>readFileSync(new URL('../../'+path,import.meta.url),'utf8');
const seed=JSON.parse(read('supabase/functions/admin-seo/legacy-seed.json'))[0];
async function fixture(options={}){
 const dom=new JSDOM(read('admin/index.html'),{url:'https://ride24.invalid/admin/',runScripts:'outside-only',virtualConsole:new VirtualConsole()});
 const w=dom.window,d=w.document,calls=[],history=[],clipboard=[];
 const doc={...structuredClone(seed),id:'11111111-1111-4111-8111-111111111111',state:'published',revision:1,review_note:'',last_error:'',google:{inspection:{results:{pl:{verdict:'NEUTRAL',coverage:'Wykryto — obecnie niezindeksowana'}}},business:{state:'needs_correction',posts:{pl:{state:'REJECTED'},en:{state:'LIVE'}}}}};
 const published=structuredClone(doc.published),original=structuredClone(doc.content);
 function save(pair,note){history.push({id:'22222222-2222-4222-8222-222222222222',revision:doc.revision,content:structuredClone(doc.content),created_at:'2026-10-24T10:00:00Z'});doc.content=structuredClone(pair);doc.review_note=note;doc.revision++;doc.state='changed';}
 w.testSeoCore=core;w.confirm=()=>true;
 Object.defineProperty(w.navigator,'clipboard',{value:{writeText:async value=>clipboard.push(value)}});
 w.db={functions:{async invoke(name,{body}){
  assert.equal(name,'admin-seo');calls.push(structuredClone(body));
  if(body.action==='list')return {data:{documents:[structuredClone(doc),...(options.extraDocuments||[])],catalog:options.catalog||{state:'unavailable',keys:[]},settings:{enabled:true,auto_generate:true,auto_review_enabled:true,correction_used_today:false,free_tier_confirmed:true,daily_limit:5,used_today:5,search_performance:options.performance||{},business_target:'accounts/1/locations/2'},connections:{github:true,gemini:true,search:true,business:true}}};
  if(body.action==='review'){doc.google.review={state:'needs_correction',revision:doc.revision,checked_at:'2026-10-24T10:00:00Z',summary:'Google odrzuciło wpis. Przygotowanie szkicu wymaga sprawdzenia.',issues:[{code:'google_post_rejected',message:'Wpis PL wymaga poprawienia nagłówka i wstępu.'}]};return {data:{checked:1,document:structuredClone(doc)}};}
  if(body.action==='configure')return {data:{saved:true}};
  if(body.action==='save'){save(body.content,body.note);return {data:{document:structuredClone(doc)}};}
  if(body.action==='generate'){const pair=structuredClone(doc.content);pair.pl.h1='Poprawiony nagłówek';pair.en.h1='Corrected heading';save(pair,body.note);return {data:{document:structuredClone(doc),warnings:[]}};}
  if(body.action==='publish'){assert.equal(body.approved,true);doc.published={...doc.published,revision:doc.revision,content:structuredClone(doc.content)};doc.state='published';doc.google.search={state:'pending',note:'Oczekiwanie na wdrożenie'};return {data:{published:structuredClone(doc.published),google:structuredClone(doc.google)}};}
  if(body.action==='history')return {data:{revisions:structuredClone(history)}};
  if(body.action==='restore'){save(history[0].content,'Przywrócony szkic');return {data:{document:structuredClone(doc)}};}
  if(body.action==='submit'){doc.google.search={state:'submitted',note:'Mapa zgłoszona. Google decyduje o indeksowaniu.'};return {data:{google:structuredClone(doc.google)}};}
  if(body.action==='inspect'||body.action==='business_check')return {data:{google:structuredClone(doc.google)}};
  throw Error('Unexpected UI request '+body.action);
 }}};
 w.eval(read('assets/js/admin-seo.js').replace(/^import[^\n]*\n/,'const {esc,validatePair,renderPage,makePrompt}=window.testSeoCore;\n'));
 await w.loadSeo();d.querySelector('.seo-entry').click();
 return {dom,w,d,doc,calls,history,clipboard,published,original};
}
test('admin displays automation settings, quota, non-indexed URLs and rejected Google posts accurately',async()=>{
 const f=await fixture();try{
  assert.equal(f.d.getElementById('seo-auto').checked,true);assert.match(f.d.getElementById('seo-ai-usage').textContent,/5 \/ 5/);
  const status=f.d.getElementById('seo-google-status').textContent;assert.match(status,/niezindeksowana/);assert.match(status,/odrzucony/);
  assert.equal(f.d.getElementById('seo-publish').disabled,true);assert.equal(f.d.getElementById('seo-business-publish').disabled,true);
 }finally{f.dom.window.close();}
});
test('Google feedback clears approval, saves a draft and is forwarded to PL/EN regeneration',async()=>{
 const f=await fixture();try{
  const approval=f.d.getElementById('seo-approved');approval.checked=true;f.w.seoButtons();
  const note=f.d.getElementById('seo-note');note.value='Google: popraw nagłówek i wstęp.';note.dispatchEvent(new f.w.Event('input',{bubbles:true}));
  assert.equal(approval.checked,false);assert.equal(f.d.getElementById('seo-business-publish').disabled,true);
  await f.w.seoGenerate();const actions=f.calls.filter(c=>['save','generate'].includes(c.action));assert.deepEqual(actions.map(c=>c.action),['save','generate']);assert.equal(actions[1].note,note.value);
  assert.equal(f.d.getElementById('seo-pl-h1').value,'Poprawiony nagłówek');assert.equal(f.d.getElementById('seo-en-h1').value,'Corrected heading');
  for(const lang of ['pl','en'])assert.equal(f.d.getElementById('seo-'+lang+'-slug').value,f.original[lang].slug);
  assert.deepEqual(f.doc.published,f.published);assert.equal(f.doc.state,'changed');assert.ok(!f.calls.some(c=>c.action==='publish'));
 }finally{f.dom.window.close();}
});
test('a correction is published only after renewed approval, then can be resubmitted to Google',async()=>{
 const f=await fixture();try{
  await f.w.seoGenerate();await f.w.seoPublish();assert.equal(f.calls.filter(c=>c.action==='publish').length,0);
  f.d.getElementById('seo-approved').checked=true;f.w.seoButtons();await f.w.seoPublish();
  assert.equal(f.doc.state,'published');assert.equal(f.doc.published.revision,f.doc.revision);
  for(const lang of ['pl','en'])assert.equal(f.doc.published.content[lang].slug,f.original[lang].slug);
  assert.match(f.d.getElementById('seo-google-status').textContent,/Oczekiwanie na wdrożenie/);
  await f.w.seoGoogle('submit');assert.equal(f.doc.google.search.state,'submitted');assert.match(f.d.getElementById('seo-google-status').textContent,/Google decyduje o indeksowaniu/);
 }finally{f.dom.window.close();}
});
test('history restoration remains a draft and preserves the public version',async()=>{
 const f=await fixture();try{
  f.d.getElementById('seo-en-h1').value='Manual correction';await f.w.seoSave();await f.w.seoHistory();
  assert.equal(f.d.querySelectorAll('#seo-history button').length,1);await f.w.seoRestore(f.history[0].id);
  assert.equal(f.doc.state,'changed');assert.deepEqual(f.doc.published,f.published);assert.deepEqual(f.doc.content,f.original);assert.ok(!f.calls.some(c=>c.action==='publish'));
 }finally{f.dom.window.close();}
});
test('copied browser prompt includes current offer-fact and refundable-cash safeguards',async()=>{
 const f=await fixture();try{
  await f.w.seoCopyPrompt();assert.equal(f.clipboard.length,1);assert.match(f.clipboard[0],/rental_offer_facts/);assert.match(f.clipboard[0],/all_three_confirmed_classes = 0/);assert.match(f.clipboard[0],/NIE blokadę na karcie/);
  assert.deepEqual(f.doc.published,f.published);assert.ok(!f.calls.some(c=>c.action==='generate'));
 }finally{f.dom.window.close();}
});
test('manual review shows the reason in Polish without editing or publishing the article',async()=>{
 const f=await fixture();try{const old=structuredClone(f.doc.content);assert.equal(f.d.getElementById('seo-review-auto').checked,true);await f.w.seoReview();assert.match(f.d.getElementById('seo-google-status').textContent,/Wpis PL wymaga/);assert.deepEqual(f.doc.content,old);assert.deepEqual(f.doc.published,f.published);assert.ok(!f.calls.some(c=>['save','generate','publish'].includes(c.action)));}finally{f.dom.window.close();}
});
test('unsaved notes prevent review from replacing the editor',async()=>{
 const f=await fixture();try{const note=f.d.getElementById('seo-note');note.value='Moja niezapisana uwaga';note.dispatchEvent(new f.w.Event('input',{bubbles:true}));await f.w.seoReview();assert.equal(f.d.getElementById('seo-note').value,'Moja niezapisana uwaga');assert.ok(!f.calls.some(c=>c.action==='review'));assert.equal(f.d.getElementById('seo-review-now').disabled,true);}finally{f.dom.window.close();}
});
test('automatic correction drafts still require a fresh publication approval',async()=>{
 const f=await fixture();try{f.doc.state='changed';f.doc.revision=2;f.doc.google.review={state:'draft_ready',summary:'Poprawka gotowa do sprawdzenia',draft_revision:2};await f.w.loadSeo();assert.match(f.d.getElementById('seo-google-status').textContent,/poprawka gotowa do zatwierdzenia/);assert.equal(f.d.getElementById('seo-approved').checked,false);assert.equal(f.d.getElementById('seo-publish').disabled,true);assert.ok(!f.calls.some(c=>c.action==='publish'));}finally{f.dom.window.close();}
});
test('review switch is saved without replacing connection secrets or the shared daily limit',async()=>{
 const f=await fixture();try{await f.w.seoSaveSettings({preventDefault(){}});const c=f.calls.find(c=>c.action==='configure');assert.equal(c.auto_review_enabled,true);assert.equal(c.daily_limit,5);assert.equal(c.gemini_key,'');assert.equal(c.google_client_secret,'');assert.match(f.d.getElementById('seo-review-summary').textContent,/poprawki dziś: 0 \/ 1/);}finally{f.dom.window.close();}
});
test('missing Business post confirmation is not described as Google processing',async()=>{const f=await fixture();try{f.doc.google.business={state:'not_published',posts:{}};await f.w.loadSeo();const status=f.d.getElementById('seo-google-status').textContent;assert.match(status,/brak potwierdzonych wpisów/);assert.doesNotMatch(status,/Google przetwarza wpisy/);}finally{f.dom.window.close();}});


test('SEO admin separates historical proposals and blocks duplicate AI generation',async()=>{
 const stale={...structuredClone(seed),id:'33333333-3333-4333-8333-333333333333',topic_key:'airport|italy|catania',label:'Lotnisko Katania (stare)',state:'queued',content:null,published:null,revision:1,last_error:'Ten kierunek nie ma obecnie aktywnych lokalizacji z ofertami.',google:{}};
 const f=await fixture({extraDocuments:[stale],catalog:{state:'ready',keys:[frozenKey()],active_count:1}});
 try{
  const select=f.d.getElementById('seo-filter');
  assert.match(f.d.getElementById('seo-queue-summary').textContent,/Historyczne wpisy.*: 1/);
  select.value='queued';f.w.seoRenderList();assert.equal(f.d.querySelectorAll('#seo-list button').length,0);
  select.value='outdated';f.w.seoRenderList();assert.equal(f.d.querySelectorAll('#seo-list button').length,1);
  f.d.querySelector('#seo-list button').click();
  assert.equal(f.d.getElementById('seo-generate').disabled,true);
  assert.match(f.d.getElementById('seo-source').textContent,/Historyczny wpis/);
  const before=f.calls.filter(c=>c.action==='generate').length;
  await f.w.seoGenerate();
  assert.equal(f.calls.filter(c=>c.action==='generate').length,before);
  assert.match(f.d.getElementById('seo-message').textContent,/historyczny wariant/);
 }finally{f.dom.window.close();}
});
function frozenKey(){return 'airport|italy|cta';}

test('performance queue shows observed metrics and opens the correct published language without writes or automatic generation',async()=>{
 const p={checked_at:'2026-12-21T09:00:00Z',start_date:'2026-11-21',end_date:'2026-12-18',totals:{clicks:6,impressions:400,ctr:0.015,position:6},seo_pages:1,page_rows_received:1,page_row_limit:1000,recommendation_count:1,
 recommendations:[{url:'https://ride24.pl'+seed.published.content.en.slug,lang:'en',kind:'near_top3',clicks:6,impressions:400,ctr:0.015,position:6,score:800}],top_queries:[{query:'<img src=x onerror=alert(1)>',clicks:6,impressions:400,position:6}]};
 const f=await fixture({performance:p});try{
  const area=f.d.getElementById('seo-performance');
  assert.match(area.textContent,/Priorytety poprawy pozycji/);
  assert.match(area.textContent,/Pozycja blisko TOP 3/);
  assert.match(area.textContent,/400 wyśw/);
  assert.equal(area.querySelector('img'),null);
  const edit=area.querySelector('button');assert.ok(edit);edit.click();
  assert.equal(f.d.getElementById('seo-fields-en').hidden,false);
  assert.equal(f.d.getElementById('seo-approved').checked,false);
  assert.ok(f.calls.every(c=>c.action==='list'));
 }finally{f.dom.window.close();}
});
test('previous performance snapshots retain their existing recommendations and prompt refresh',async()=>{
 const f=await fixture({performance:{checked_at:'2026-12-20T09:00:00Z',opportunities:[{url:'https://ride24.pl/seo/old',impressions:50,ctr:0.01,position:9}]}});try{
  const area=f.d.getElementById('seo-performance');
  assert.match(area.textContent,/starszy raport/);assert.match(area.textContent,/\/seo\/old/);
 }finally{f.dom.window.close();}
});
