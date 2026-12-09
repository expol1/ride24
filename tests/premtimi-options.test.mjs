import test from 'node:test';
import assert from 'node:assert/strict';
import {premtimiOptions} from '../supabase/functions/_shared/premtimi-options.mjs';
import {apiQuoteContext} from '../supabase/functions/_shared/api-quote-contract.mjs';
import {preparePremtimi,receipt,partnerId} from '../supabase/functions/_shared/premtimi-fulfillment.mjs';
import {PREMTIMI_ENVIRONMENTS} from '../supabase/functions/_shared/premtimi-environment.mjs';
const sandboxEnv=PREMTIMI_ENVIRONMENTS.sandbox;

const area='Prishtina airport';
const query={pickupTime:'10:00',returnTime:'10:00',pickupName:area,returnName:area};
const body={start_date:'2027-02-01',end_date:'2027-02-04',pickup_time:'10:00',return_time:'10:00',
  pickup_location:area,return_location:area,additional_driver_id:'second',premtimi_border:'schengen',
  extras:[{id:'roof_box',quantity:1},{id:'child_seat',quantity:2},{id:'additional_driver',quantity:1}]};
const searchQuote={id:'original',partner_id:partnerId,car_class_id:'g',external_group_id:'golf',
  start_date:body.start_date,end_date:body.end_date,expires_at:'2099-01-01T00:00:00Z',raw_response:{ride24_context:apiQuoteContext(query)},
  currency:'EUR',platform_margin_percent:25,partner_discount_percent:0,pickup_location_external_id:'1',dropoff_location_external_id:'1'};
const offer={model:'golf',available:true,total:223.97,currency:'EUR',days:3,extras:[{code:'roof_box',price_for_rental:21}]};
const api={offers:async q=>{assert.equal(q.border,'schengen');return {data:{border:q.border,offers:[offer]}};},
  extras:async()=>({data:{extras:[{code:'roof_box',price:7,max_quantity:1},{code:'additional_driver',price:0,max_quantity:1},
    {code:'child_seat',price:0,max_quantity:4},{code:'return_to_a_different_location',price:10,max_quantity:1}]}})};
test('shared booking options bind authoritative border, free extras, fee and typed birth date',async()=>{
  let saved;
  const admin={rpc:async()=>({data:0}),from(table){
    return {select(){return this;},eq(){return this;},limit(){return Promise.resolve({data:[]});},
      maybeSingle:async()=>({data:searchQuote}),insert(row){saved=row;return this;},single:async()=>({data:{id:'derived'}})};
  }};
  const options=await premtimiOptions({admin,user:{id:'user'},car:{partner_id:partnerId,id:'g'},body,
    ages:[30,32],api,exchangeRate:async()=>4});
  assert.equal(options.enabled,true);
  assert.equal(saved.partner_net_total,244.97);
  assert.equal(saved.final_total,300.96);
  assert.equal(options.catalog.length,3);
  assert.equal(options.catalog.find(x=>x.id==='child_seat').unit_customer_cents,0);
  assert.equal(saved.raw_response.ride24_options.snapshot.premtimi_border,'schengen');
  saved.raw_response.premtimi.birth='1994-05-03';
  Object.assign(saved,{id:'derived',booking_id:'book1'});
  const booking={partner_id:partnerId,id:'book1',api_quote_id:'derived',car_class_id:'g',partner_currency:'EUR',
    partner_terms_snapshot:'t',partner_rules_snapshot:'r',partners:{rental_terms_url:'t',rental_rules_url:'r'},
    partner_net_price_snapshot:244.97,online_payment_pln:options.pricing.online_pln_cents/100,
    main_driver_name:'Test Driver',client_email:'demo@example.invalid',client_phone:'+12025550142',
    main_driver_license_since:'2015-01-01',add_driver_name:'Second Driver'};
  const prepared=await preparePremtimi(api,booking,saved,sandboxEnv);
  assert.equal(prepared.request.driver.date_of_birth,'1994-05-03');
  assert.equal(prepared.request.total,244.97);
  await assert.rejects(preparePremtimi({...api,offers:async()=>({data:{border:'schengen',offers:[{...offer,total:225}]}})},booking,saved,sandboxEnv),/PRICE_CHANGED/);
  await assert.rejects(preparePremtimi({...api,offers:async()=>({data:{border:'schengen',offers:[{...offer,total:203.97}]}})},booking,saved,sandboxEnv),/PREMTIMI_PRICE_CHANGED/);
  const row={...prepared.request,reference:'PR-2',model:{code:'golf'},currency:'EUR',status:'pending',extras:[{code:'roof_box',quantity:1}]};
  assert.equal(receipt(row,prepared.request).needs_manual_review,false);
  assert.equal(receipt({...row,total:245},prepared.request).needs_manual_review,true);
  assert.equal(receipt({...row,status:'expired'},prepared.request).definitive_rejection,true);
  assert.throws(()=>receipt({...row,partner_reference:'other'},prepared.request),/REFERENCE_MISMATCH/);
});

import {advanceApiPayment} from '../supabase/functions/_shared/api-payment-flow.mjs';
for (const [status,expected] of [['confirmed','confirmed'],['rejected','refund_pending'],['pending','provider_pending'],['expired','refund_pending']]) {
  test('Premtimi '+status+' in shared paid workflow',async()=>{
    const request={partner_reference:'R24-SBX-test',model:'golf',pickup_at:'2026-12-25T10:00:00+01:00',
      return_at:'2026-12-27T10:00:00+01:00',pickup_location:1,return_location:1,border:'none',total:93.98,extras:[]};
    const row={...request,reference:'PR-SBX',model:{code:'golf'},currency:'EUR',status};
    let work={state:'provider_pending',paid_at:new Date().toISOString(),payment_intent:'pi_fixture',
      prepared_quote:{provider:'premtimi_sandbox'},provider_reference:row.reference};
    const effects={voucher:0,refund:0,notice:0};
    const deps={get:()=>work,move:(_id,from,patch)=>work.state===from?(work={...work,...patch}):null,
      status:()=>receipt(row,request),finalize:()=>effects.voucher++,refund:()=>{effects.refund++;return {id:'test-refund',status:'succeeded'};},
      refundNotice:()=>effects.notice++};
    assert.equal((await advanceApiPayment(deps,'test')).state,expected);
    if(expected==='refund_pending') assert.equal((await advanceApiPayment(deps,'test')).state,'refunded');
    assert.deepEqual(effects,{voucher:Number(status==='confirmed'),refund:Number(expected==='refund_pending'),
      notice:Number(expected==='refund_pending')});
  });
}

test('city returns keep the quoted rental and included insurance, and reject a selected one-way fee', async () => {
  const locations = [{id:2, name:'Pristina', country:'XK', airport:false},
    {id:5, name:'Prishtina Bus Station', country:'XK', airport:false},
    {id:1, name:'Prishtina International Airport', country:'XK', airport:true}];
  for (const [from,to] of [[2,5],[5,2],[1,5],[2,1]]) {
    const name = id => locations.find(row => row.id === id).name;
    const context = {...query,pickupName:name(from),returnName:name(to)};
    const quote = {...searchQuote,pickup_location_external_id:String(from),dropoff_location_external_id:String(to),
      raw_response:{ride24_context:apiQuoteContext(context)}};
    let saved;
    const admin={rpc:async()=>({data:0}),from(){return {select(){return this;},eq(){return this;},
      limit:async()=>({data:[]}),maybeSingle:async()=>({data:quote}),insert(row){saved=row;return this;},single:async()=>({data:{id:'derived'}})};}};
    const args={admin,user:{id:'user'},car:{partner_id:partnerId,id:'g'},ages:[30],
      exchangeRate:async()=>4,api:{...api,locations:async()=>({data:locations})},
      body:{...body,pickup_location:name(from),return_location:name(to),extras:[],additional_driver_id:null}};
    if (from===1 || to===1) {
      await assert.rejects(premtimiOptions(args));
      assert.equal(saved,undefined);
      continue;
    }
    const result=await premtimiOptions(args);
    assert.equal(result.pricing.partner_cents,22397);
    assert.equal(saved.raw_response.premtimi.query.return_location,to);
    assert.equal(result.catalog.some(x=>x.code==='return_to_a_different_location'),false);
    await assert.rejects(premtimiOptions({...args,body:{...args.body,extras:[{id:'return_to_a_different_location',quantity:1}]}}));
  }
});

test('a search quote cannot be repriced after a switch of the Premtimi environment', async () => {
  for (const [source, target] of [[undefined, 'live'], ['sandbox','live'], ['live','sandbox']]) {
    const quote = {...searchQuote, raw_response:{...searchQuote.raw_response,provider_quote_data:{environment:source}}};
    const admin = {from(){return {select(){return this;},eq(){return this;},limit:async()=>({data:[]}),
      maybeSingle:async()=>({data:quote})};}};
    await assert.rejects(premtimiOptions({admin,car:{partner_id:partnerId,id:'g'},body,environment:target}),
      err => err.code === 'QUOTE_CHANGED');
  }
});


// Regress the actual checkout guard: Premtimi stores a revalidated accepted
// snapshot, not the Renteon-only provider_quote_data.calculated marker.
test('Stripe checkout accepts a revalidated LIVE Premtimi quote, not sandbox or incomplete quotes',async()=>{
  const {readFile}=await import('node:fs/promises');
  const source=await readFile(new URL('../supabase/functions/create_checkout_session/index.ts',import.meta.url),'utf8');
  const expression=source.match(/const acceptedQuote=([\s\S]*?);\s*if\(qe\|\|q\?\.booking_id!==booking\.id\|\|!acceptedQuote\)/)?.[1];
  assert.ok(expression,'final accepted-quote guard and booking binding must remain present');
  const accepts=new Function('booking','q','premtimi','isCaravelBooking','return Boolean('+expression+')');
  const booking={partners:{api_provider:'custom'}};
  const raw={premtimi:{environment:'live'},provider_quote_data:{environment:'live'},ride24_options:{snapshot:{partner_cents:6699}}};
  assert.equal(accepts(booking,{raw_response:raw},true,()=>false),true);
  assert.equal(accepts(booking,{raw_response:raw},false,()=>false),false);
  for(const changed of [{premtimi:{environment:'sandbox'}},{provider_quote_data:{environment:'sandbox'}},{ride24_options:{}},{premtimi:undefined}])
    assert.equal(accepts(booking,{raw_response:{...raw,...changed}},true,()=>false),false);
  assert.equal(accepts(booking,{raw_response:{ride24_options:{},provider_quote_data:{calculated:{}}}},false,()=>false),true);
  assert.equal(accepts({partners:{api_provider:'arvent_kolaycar'}},{},false,()=>false),true);
  assert.equal(accepts({partners:{api_provider:'kayfleet'}},{raw_response:{ride24_options:{},provider_quote_data:{kayfleet:true,quote:{deposit_amount:0,insurance_excess:0}}}},false,()=>false),true);
  assert.equal(accepts({caravel_supplier_quote_id:'c'},{raw_response:{provider_quote_data:{provider:'caravel',quote_id:'c'}}},false,()=>true),true);
  const revalidation=source.indexOf('const prepared=await revalidatePaidProvider(credentials,cart,quote)');
  assert.ok(revalidation>=0 && revalidation<source.indexOf('const acceptedQuote=') && source.indexOf('const acceptedQuote=')<source.indexOf('const session = await stripe.checkout.sessions.create('));
});


test('Premtimi airport and border fees are split once without changing accepted totals',async()=>{
  const {splitPremtimiPrice,premtimiBorderRates}=await import('../supabase/functions/_shared/premtimi-price-display.mjs');
  const snapshot={version:2,currency:'EUR',partner_cents:6699,gross_cents:6833,total_cents:6833,online_pln_cents:596,commission_cents:134,loyalty_discount_cents:0,items:[
    {kind:'rental',id:null,partner_cents:6699,customer_cents:6833},
    {kind:'extra',id:'child_seat',partner_cents:0,customer_cents:0},
    {kind:'extra',id:'additional_driver',partner_cents:0,customer_cents:0}]};
  const offer={total:66.99,breakdown:{rental:30,kasko:6.99,place_fees:10,border_fee:20}};
  const out=splitPremtimiPrice(snapshot,offer);
  assert.deepEqual(out.items.map(x=>[x.id,x.partner_cents,x.customer_cents]),[[null,3699,3833],['premtimi:airport_fee',1000,1000],['premtimi:border_fee',2000,2000],['child_seat',0,0],['additional_driver',0,0]]);
  assert.equal(out.partner_cents,6699);assert.equal(out.gross_cents,6833);assert.equal(out.online_pln_cents,596);assert.equal(snapshot.items.length,3);
  assert.equal(splitPremtimiPrice(out,offer),out);
  assert.equal(splitPremtimiPrice(snapshot,{...offer,breakdown:{...offer.breakdown,border_fee:99}}),snapshot);
  const five={...snapshot,partner_cents:3699,gross_cents:3833,items:[{...snapshot.items[0],partner_cents:3699,customer_cents:3833}]};
  assert.equal(splitPremtimiPrice(five,{total:36.99,breakdown:{rental:30,kasko:6.99,place_fees:0,border_fee:0}}),five);
  assert.deepEqual(premtimiBorderRates({currency:'EUR',border_options:[{code:'regional',price:10,per:'rental'},{code:'none',price:0,per:'rental'},{code:'schengen',price:65,per:'rental'}]}),[{code:'regional',price_cents:1000},{code:'none',price_cents:0},{code:'schengen',price_cents:6500}]);
  assert.deepEqual(premtimiBorderRates({currency:'EUR',border_options:[{code:'regional',price:10,per:'rental'},{code:'regional',price:20,per:'rental'}]}),[]);
});


test('Premtimi border fee names follow the confirmed package in both languages', async()=>{
  const {splitPremtimiPrice}=await import('../supabase/functions/_shared/premtimi-price-display.mjs');
  for(const [code,suffix,price] of [['regional','AL, MK, ME',10],['serbia','RS',10],['regional_serbia','AL, MK, ME, RS',20],['schengen','Schengen + AL, MK, ME, RS',65]]) {
    const cents=3699+1000+price*100;
    const snapshot={version:2,currency:'EUR',premtimi_border:code,partner_cents:cents,gross_cents:cents+134,online_pln_cents:596,items:[{kind:'rental',partner_cents:cents,customer_cents:cents+134}]};
    const offer={total:cents/100,breakdown:{rental:30,kasko:6.99,place_fees:10,border_fee:price}};
    const result=splitPremtimiPrice(snapshot,offer);
    const fee=result.items.find(x=>x.id==='premtimi:border_fee');
    assert.equal(fee.name_pl,'Wyjazd zagraniczny ('+suffix+')');
    assert.equal(fee.name_en,'Cross-border fee ('+suffix+')');
    assert.equal(fee.customer_cents,price*100);
    assert.equal(result.gross_cents,snapshot.gross_cents);
    assert.equal(result.items.reduce((s,x)=>s+x.customer_cents,0),snapshot.gross_cents);
    assert.equal(splitPremtimiPrice(result,offer),result);
    const old={...result,items:result.items.map(x=>x.id===fee.id?{...x,name_pl:'Wyjazd zagraniczny (w cenie)',name_en:'Cross-border fee (included)'}:x)};
    assert.deepEqual(splitPremtimiPrice(old,offer),result);
  }
});


test('Premtimi final voucher notice follows every accepted border option',async()=>{
  const {premtimiVoucherBorderDetail}=await import('../supabase/functions/_shared/partner-voucher-notices.mjs');
  const booking={partner_id:'510e5ce5-60e7-4c51-82d5-0308bcf9b446'};
  for(const [code,en,pl] of [
    ['none','Kosovo only','Tylko Kosowo'],
    ['regional','Albania, North Macedonia, Montenegro','Albania, Macedonia Północna, Czarnogóra'],
    ['serbia','Serbia','Serbia'],
    ['regional_serbia','Albania, North Macedonia, Montenegro, Serbia','Albania, Macedonia Północna, Czarnogóra, Serbia'],
    ['schengen','Schengen countries, Albania, North Macedonia, Montenegro, Serbia','Kraje strefy Schengen, Albania, Macedonia Północna, Czarnogóra, Serbia']
  ]){
    const row={...booking,pricing_items_snapshot:{premtimi_border:code}};
    assert.equal(premtimiVoucherBorderDetail(row,'en'),'Cross-border cover: '+en+'.');
    assert.equal(premtimiVoucherBorderDetail(row,'pl'),'Wyjazd za granicę: '+pl+'.');
  }
  assert.match(premtimiVoucherBorderDetail(booking,'en'),/Not specified/);
  assert.equal(premtimiVoucherBorderDetail({partner_id:'other'},'en'),'');
});
