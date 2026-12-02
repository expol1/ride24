import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { generateKeyPairSync, webcrypto } from 'node:crypto';
import ts from 'typescript';
import * as notice from '../../supabase/functions/_shared/client-cancellation-notice.mjs';
import * as pushDelivery from '../../supabase/functions/_shared/push-delivery.mjs';
import * as pushTracking from '../../supabase/functions/_shared/push-tracking.mjs';

const { cancellationConfirmed, clientLanguage, cancellationRefund, cancellationEmailText, cancellationPushText } = notice;
const ID='30000000-0000-4000-8000-000000000001', CLIENT='10000000-0000-4000-8000-000000000001';

test('effective cancellation rule', ()=>{
  assert.equal(cancellationConfirmed({status:'cancelled',provider_type:'local'}),true);
  assert.equal(cancellationConfirmed({status:'cancelled',provider_type:'api',api_booking_reference:null}),true);
  assert.equal(cancellationConfirmed({status:'cancelled',provider_type:'api',api_booking_reference:'R',api_status:'cancel_error'}),false);
  assert.equal(cancellationConfirmed({status:'cancelled',provider_type:'api',api_booking_reference:'R',api_status:'cancelled'}),true);
  for(const s of ['paid','rejected','expired']) assert.equal(cancellationConfirmed({status:s,provider_type:'local'}),false);
  assert.equal(cancellationConfirmed(null),false);
});

test('client language: app locale first, then profile country, Polish default', ()=>{
  assert.equal(clientLanguage({locales:['en-GB'],country:'PL'}),'en');
  assert.equal(clientLanguage({locales:['pl'],country:'Cyprus'}),'pl');
  for(const c of [null,'null','PL','pl','Poland','Polska']) assert.equal(clientLanguage({country:c}),'pl');
  for(const c of ['Cyprus','XK','España','Oman']) assert.equal(clientLanguage({country:c}),'en');
});

test('refund presented exactly as stored', ()=>{
  assert.deepEqual(cancellationRefund({booking:{refund_status:'pending',refund_amount_pln:21.74},paid:true}),{kind:'manual',state:'pending',amount_pln:21.74});
  assert.deepEqual(cancellationRefund({booking:{refund_status:'completed',refund_amount_pln:'7.50'},paid:true}),{kind:'manual',state:'completed',amount_pln:7.5});
  assert.deepEqual(cancellationRefund({booking:{},paid:true,workflow:{state:'refunded',amount_cents:1514,currency:'pln'}}),{kind:'card',state:'completed',amount_pln:15.14});
  assert.equal(cancellationRefund({booking:{},paid:true,workflow:{state:'refunding',amount_cents:1514,currency:'pln'}}).state,'pending');
  assert.equal(cancellationRefund({booking:{},paid:true,workflow:{state:'refund_failed',amount_cents:1514,currency:'pln'}}).state,'failed');
  assert.deepEqual(cancellationRefund({booking:{refund_status:null},paid:true,workflow:{state:'confirmed'}}),{kind:'none_policy',state:null,amount_pln:null});
  assert.deepEqual(cancellationRefund({booking:{},paid:false}),{kind:'none_unpaid',state:null,amount_pln:null});
  // a refund without a stored amount is never invented
  assert.equal(cancellationEmailText({lang:'pl',code:'X',refund:{kind:'manual',state:'pending',amount_pln:null}}),null);
});

test('e-mail and push text PL/EN', ()=>{
  const pl=cancellationEmailText({lang:'pl',code:'R24-AAA',supplierConfirmed:true,refund:{kind:'manual',state:'pending',amount_pln:21.74}});
  assert.equal(pl.subject,'Ride24 – rezerwacja R24-AAA została anulowana');
  assert.ok(pl.lines.some(l=>l.includes('potwierdzone przez wypożyczalnię')));
  assert.ok(pl.lines.some(l=>l.includes('Zwrot 21.74 PLN jest w toku')));
  assert.equal(pl.refundAmount,'21.74 PLN');
  const en=cancellationEmailText({lang:'en',code:'R24-AAA',supplierConfirmed:false,refund:{kind:'none_policy'}});
  assert.equal(en.subject,'Ride24 – booking R24-AAA has been cancelled');
  assert.ok(en.lines.includes('Under the cancellation terms, the booking fee is not refundable.'));
  assert.ok(!en.lines.some(l=>l.includes('rental company')));
  assert.equal(en.refundAmount,null);
  assert.deepEqual(cancellationPushText('pl','R24-AAA'),{title:'Rezerwacja anulowana',body:'Rezerwacja R24-AAA została anulowana. Szczegóły i status zwrotu znajdziesz w Ride24.'});
  assert.deepEqual(cancellationPushText('en','R24-AAA'),{title:'Booking cancelled',body:'Booking R24-AAA has been cancelled. See the details and refund status in Ride24.'});
});

// --- email-worker: run the real buildCancellationEmail / buildEmail ---------
function chain(result){const c={select:()=>c,eq:()=>c,order:()=>c,limit:()=>c,in:()=>c,not:()=>c,
  maybeSingle:async()=>result, then:(r,j)=>Promise.resolve(result).then(r,j)};return c;}
async function loadWorker(){
  const src=await readFile(new URL('../../supabase/functions/email-worker/index.ts',import.meta.url),'utf8');
  const code=ts.transpileModule(src+'\nexport const __test={buildCancellationEmail,buildEmail,SUPPORTED_TYPES};',
    {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const escapeHtml=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#039;');
  const sandbox={exports:{},console,URL,Deno:{env:{get:()=>undefined}},
    require:(n)=>n.includes('server.ts')?{serve:()=>{}}:n.includes('ride24-security')?{escapeHtml,
      isUuid:v=>typeof v==='string'&&/^[0-9a-f-]{36}$/i.test(v),corsHeaders:()=>({}),jsonResponse:()=>null,
      publicErrorMessage:()=>({}),requireSecret:()=>{},serviceClient:()=>null,authenticatedUser:async()=>null}
      :n.includes('client-cancellation-notice')?notice:(()=>{throw Error('unexpected '+n)})()};
  vm.runInNewContext(code,sandbox);return sandbox.exports.__test;
}
const adminFor=({locales=[],paid=true,workflow=null}={})=>({from:(t)=>t==='client_app_devices'?chain({data:locales.map(locale=>({locale})),error:null})
  :t==='payments'?chain({data:paid?{id:'p'}:null,error:null}):chain({data:workflow,error:null})});
const bookingRow=(o={})=>({id:ID,reservation_code:'R24-1F6A28',client_email:'c@example.com',partner_email:null,client_phone:null,partner_phone:null,
  partner_type:'local',status:'cancelled',api_status:null,api_booking_reference:null,class_code:'A',client_id:CLIENT,provider_type:'local',
  refund_amount_pln:21.74,refund_status:'pending',client_country:null,...o});

test('email-worker: PL e-mail, local partner, manual refund in progress', async()=>{
  const w=await loadWorker();
  assert.ok(w.SUPPORTED_TYPES.has('client_booking_cancelled'));
  for(const t of ['client_payment_required','booking_confirmation','client_booking_rejected','partner_new_request','partner_booking_confirmed','api_refund_pending','api_refund_completed','api_refund_failed'])
    assert.ok(w.SUPPORTED_TYPES.has(t),t);
  const m=await w.buildCancellationEmail(adminFor(),bookingRow());
  assert.equal(m.recipient,'c@example.com');
  assert.equal(m.subject,'Ride24 – rezerwacja R24-1F6A28 została anulowana');
  assert.match(m.html,/<html lang="pl">/);
  assert.match(m.html,/R24-1F6A28/); assert.match(m.html,/Zwrot 21\.74 PLN jest w toku/); assert.match(m.html,/21\.74 PLN/);
  assert.match(m.html,/bez\.png/); assert.match(m.html,/#73D700/); // same Ride24 layout
  assert.match(m.html,/panel\?reservation=R24-1F6A28/);
  assert.doesNotMatch(m.html,/wypożyczalnię/);
});

test('email-worker: EN e-mail for API partner only after supplier confirmation', async()=>{
  const w=await loadWorker();
  const api={partner_type:'api',provider_type:'api',api_booking_reference:'9a64528c',refund_status:null,refund_amount_pln:0,client_country:'Cyprus'};
  assert.equal(await w.buildCancellationEmail(adminFor(),bookingRow({...api,api_status:'cancel_error'})),null);
  const m=await w.buildCancellationEmail(adminFor({workflow:{state:'refunded',amount_cents:1514,currency:'pln'}}),bookingRow({...api,api_status:'cancelled'}));
  assert.equal(m.subject,'Ride24 – booking R24-1F6A28 has been cancelled');
  assert.match(m.html,/<html lang="en">/); assert.match(m.html,/confirmed by the rental company/);
  assert.match(m.html,/refund of 15\.14 PLN to the original payment method has been completed/);
  const unpaid=await w.buildCancellationEmail(adminFor({locales:['en'],paid:false}),bookingRow({refund_status:null,refund_amount_pln:0}));
  assert.match(unpaid.html,/No payment was taken/);
  assert.equal(await w.buildCancellationEmail(adminFor(),bookingRow({status:'paid'})),null);
  assert.equal(await w.buildCancellationEmail(adminFor(),bookingRow({client_email:null})),null);
});

test('email-worker: existing templates unchanged by the change', async()=>{
  const w=await loadWorker();
  const b=bookingRow({status:'paid',partner_type:'local'});
  assert.equal(w.buildEmail({id:ID,booking_id:ID,type:'booking_confirmation'},b).subject,'Ride24 – Twoja rezerwacja została potwierdzona');
  assert.equal(w.buildEmail({id:ID,booking_id:ID,type:'client_booking_rejected'},b).subject,'Rezerwacja R24-1F6A28 nie została zaakceptowana');
  assert.equal(w.buildEmail({id:ID,booking_id:ID,type:'client_payment_required'},b).subject,'Potwierdź rezerwację R24-1F6A28');
  assert.match(w.buildEmail({id:ID,booking_id:ID,type:'booking_confirmation'},b).html,/<html lang="pl">/);
  // unknown/new type never routed through the old builder
  assert.equal(w.buildEmail({id:ID,booking_id:ID,type:'client_booking_cancelled'},b),null);
});

// --- client-push: run the real handler with mocked Supabase, Google, FCM ----
async function runPush({notification,booking,devices}){
  const src=await readFile(new URL('../../supabase/functions/client-push/index.ts',import.meta.url),'utf8');
  const code=ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const pem=privateKey.export({type:'pkcs8',format:'pem'});
  const env={PARTNER_PUSH_SECRET:'s3cret',SUPABASE_URL:'https://x',SUPABASE_SERVICE_ROLE_KEY:'k',
    FIREBASE_SERVICE_ACCOUNT_JSON:JSON.stringify({project_id:'p',client_email:'e',private_key:pem})};
  let handler;const sent=[];
  const admin={from:(t)=>t==='client_app_notifications'?chain({data:notification,error:null})
    :t==='client_app_devices'?{...chain({data:devices,error:null}),delete:()=>({in:async()=>({})})}
    :t==='bookings'?chain({data:booking,error:null}):chain({data:null,error:null})};
  const sandbox={exports:{},console,URL,URLSearchParams,TextEncoder,atob,btoa,Uint8Array,JSON,Promise,
    crypto:webcrypto,Response,AbortSignal,setTimeout,
    Deno:{env:{get:k=>env[k]},serve:h=>{handler=h;}},
    fetch:async(url,init)=>{if(String(url).includes('oauth2'))return new Response(JSON.stringify({access_token:'t'}));
      sent.push(JSON.parse(init.body).message);return new Response('{}');},
    require:(n)=>n.includes('supabase-js')?{createClient:()=>admin}:n.includes('client-cancellation-notice')?notice
      :n.includes('push-delivery')?pushDelivery:n.includes('push-tracking')?pushTracking:(()=>{throw Error(n)})()};
  vm.runInNewContext(code,sandbox);
  const res=await handler(new Request('https://x',{method:'POST',headers:{'x-ride24-push-secret':'s3cret'},body:JSON.stringify({notification_id:'n1'})}));
  return {body:await res.json(),sent};
}
const notif={id:'n1',client_id:CLIENT,booking_id:ID,type:'booking_cancelled'};
const cancelledBooking={client_id:CLIENT,status:'cancelled',provider_type:'api',api_status:'cancelled',api_booking_reference:'R',reservation_code:'R24-1F6A28'};

test('client-push: PL and EN cancellation push per device locale', async()=>{
  const {body,sent}=await runPush({notification:notif,booking:cancelledBooking,devices:[{fcm_token:'a',locale:'pl'},{fcm_token:'b',locale:'en-US'}]});
  assert.equal(body.sent,2);
  const byToken=Object.fromEntries(sent.map(m=>[m.token,m]));
  assert.equal(byToken.a.notification.title,'Rezerwacja anulowana');
  assert.match(byToken.a.notification.body,/Rezerwacja R24-1F6A28 została anulowana/);
  assert.equal(byToken.b.notification.title,'Booking cancelled');
  assert.equal(byToken.b.data.type,'booking_cancelled');
  assert.equal(byToken.b.data.online_payment_pln,''); assert.equal(byToken.b.data.payment_deadline,'');
});

test('client-push: API cancellation not yet confirmed by supplier -> skipped', async()=>{
  const {body,sent}=await runPush({notification:notif,booking:{...cancelledBooking,api_status:'cancel_error'},devices:[{fcm_token:'a',locale:'pl'}]});
  assert.equal(body.skipped,'CANCELLATION_NOT_CONFIRMED'); assert.equal(sent.length,0);
  const other=await runPush({notification:notif,booking:{...cancelledBooking,client_id:'someone-else'},devices:[{fcm_token:'a',locale:'pl'}]});
  assert.equal(other.body.skipped,'CANCELLATION_NOT_CONFIRMED');
});

test('client-push: existing rejection push unchanged', async()=>{
  const {body,sent}=await runPush({notification:{...notif,type:'booking_rejected'},booking:{client_id:CLIENT,status:'rejected',reservation_code:'R24-1F6A28'},devices:[{fcm_token:'a',locale:'pl'}]});
  assert.equal(body.sent,1);
  assert.equal(sent[0].notification.title,'Partner odrzucił zapytanie');
});
