import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as notice from '../../supabase/functions/_shared/client-cancellation-notice.mjs';
import * as pushDelivery from '../../supabase/functions/_shared/push-delivery.mjs';
import * as pushTracking from '../../supabase/functions/_shared/push-tracking.mjs';

const source=readFileSync(new URL('../../supabase/functions/client-push/index.ts',import.meta.url),'utf8');
const sql=readFileSync(new URL('../../supabase/migrations/20261201073000_kayfleet_voucher_confirmation_push.sql',import.meta.url),'utf8');
const compiled=ts.transpileModule(source.replace('await getGoogleAccessToken(serviceAccount)','"mock-access-token"'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const FAST='776e8e67-0d41-4349-801c-f48fecfdc1d5';
function setup(type='booking_confirmed',changes={},locale='pl-PL'){
 const notification={id:'notification',client_id:'client',booking_id:'booking',type};
 const booking={id:'booking',client_id:'client',partner_id:FAST,status:'paid',api_status:'confirmed',manual_review:false,cancelled_at:null,api_booking_reference:'ref',reservation_code:'R24-TEST',payment_deadline:'deadline',online_payment_pln:24.16,...changes.booking};
 const workflow={state:'confirmed',paid_at:'2026-12-01',provider_reference:'ref',prepared_quote:{provider:'kayfleet'},...changes.workflow};
 const data={client_app_notifications:notification,bookings:booking,api_booking_workflows:workflow,vouchers:changes.voucher===false?null:{id:'voucher'},client_app_devices:[{fcm_token:'mock-token',locale}]};
 const calls=[],queries=[];let handler;
 const db={from(table){queries.push(table);const q={select(){return q},eq(){return q},not(){return q},limit(){return q},maybeSingle:async()=>({data:data[table],error:null}),then(resolve){return Promise.resolve({data:data[table],error:null}).then(resolve)}};return q;}};
 vm.runInNewContext(compiled,{exports:{},require:(n)=>n.includes('push-delivery')?pushDelivery:n.includes('push-tracking')?pushTracking:n.includes('client-cancellation-notice')?notice:({createClient:()=>db}),Deno:{serve:f=>handler=f,env:{get:k=>k==='FIREBASE_SERVICE_ACCOUNT_JSON'?'{"project_id":"test"}':k==='CLIENT_PUSH_SECRET'?'mock-secret':'mock'}},Request,Response,Headers,TextEncoder,console,AbortSignal,setTimeout,fetch:async(url,opts)=>{calls.push(JSON.parse(opts.body));return Response.json({name:'mock-message'});}});
 const run=async(secret='mock-secret')=>{const r=await handler(new Request('https://test.invalid/',{method:'POST',headers:{'x-ride24-push-secret':secret},body:JSON.stringify({notification_id:'notification'})}));return {status:r.status,...await r.json()}};
 return {run,calls,queries};
}
test('verified FAST confirmation generates a non-payment push only after voucher',async()=>{
 for(const locale of ['pl-PL','en-GB']){
 const s=setup('booking_confirmed',{},locale);
 assert.equal((await s.run()).sent,1);
 const m=s.calls[0].message;
 assert.equal(m.notification.title,locale==='pl-PL'?'Rezerwacja potwierdzona':'Booking confirmed');
 assert.match(m.notification.body,/R24-TEST/);assert.match(m.notification.body,/voucher/i);
 assert.equal(m.data.type,'booking_confirmed');assert.equal(m.data.payment_deadline,'');assert.equal(m.data.online_payment_pln,'');
 }
});
test('confirmation push refuses unpaid, foreign, cancelled, mismatched and voucher-less bookings',async()=>{
 for(const changes of [{booking:{status:'pending'}},{booking:{partner_id:'other'}},{booking:{client_id:'other'}},{booking:{manual_review:true}},{booking:{cancelled_at:'now'}},{workflow:{paid_at:null}},{workflow:{provider_reference:'other'}},{workflow:{state:'provider_pending'}},{workflow:{prepared_quote:{provider:'caravel'}}},{voucher:false}]){
 const s=setup('booking_confirmed',changes);assert.ok((await s.run()).skipped);assert.equal(s.calls.length,0);
 }
});
test('existing payment and rejection push behavior is unchanged',async()=>{
 for(const type of ['payment_required','booking_rejected']){
 const s=setup(type,{booking:{partner_id:'other',status:type==='payment_required'?'awaiting_payment':'rejected'}});
 assert.equal((await s.run()).sent,1);assert.equal(s.calls[0].message.data.type,type);
 assert.ok(!s.queries.includes('api_booking_workflows'));
 assert.equal(s.calls[0].message.notification.title,type==='payment_required'?'Rezerwacja zaakceptowana — opłać ją':'Partner odrzucił zapytanie');
 }
 const unauth=setup();assert.equal((await unauth.run('wrong')).status,401);assert.equal(unauth.calls.length,0);
});
test('voucher trigger is FAST-scoped, verified and deduplicated',()=>{
 assert.match(sql,/check \(type in \('payment_required','booking_rejected','booking_confirmed'\)\)/);
 assert.match(sql,/new.status::text <> 'ready' or new.pdf_path is null/);
 assert.match(sql,/b.partner_id='776e8e67-0d41-4349-801c-f48fecfdc1d5'/);
 assert.match(sql,/w.state='confirmed' and w.paid_at is not null/);
 assert.match(sql,/w.provider_reference=b.api_booking_reference/);
 assert.match(sql,/on conflict \(client_id,booking_id,type\) where booking_id is not null do nothing/);
 assert.match(sql,/revoke all on function.*from public, anon, authenticated/);
});
