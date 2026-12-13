import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';
import { createBookingExtras } from '../../assets/helper/bookingExtras.js';
const {JSDOM}=await import(process.env.JSDOM_MODULE || 'jsdom');
const html='<div id="arventAdditionalDriverNote" hidden><span id="arventAdditionalDriverStatus"></span></div><input id="acceptTerms" type="checkbox"><button id="confirmBookingBtn"></button><section id="bookingPriceBreakdown"></section><div id="bookingExtrasPicker"></div><div id="bookingExtrasTotal"></div><div id="equipmentLegacyInfo"></div>';
const baseQuote={enabled:true,fingerprint:'current',catalog:[],pricing:{currency:'EUR',items:[{kind:'rental',name_pl:'Wynajem',name_en:'Rental',customer_cents:12500}],total_cents:12500,online_pln_cents:10750,pickup_payment_cents:10000,loyalty_discount_cents:0}};
function setup(){globalThis.document=new JSDOM(html).window.document;const ctx={car_class_id:'car',additional_driver_id:null};return {ctx,ui:createBookingExtras({db:{auth:{getSession:async()=>({data:{session:{access_token:'test'}}})}},url:'https://example.test',key:'public',context:()=>({...ctx}),isEn:()=>true})};}
function response(value){return {ok:true,json:async()=>value};}
test('latest quote required and context cannot change behind acceptance',async()=>{const {ui,ctx}=setup();globalThis.fetch=async()=>response(baseQuote);await ui.start();assert.equal(ui.payload().pricing_fingerprint,'current');ctx.car_class_id='changed';assert.throws(()=>ui.payload(),/Review/);});
test('changing extras clears consent and waits for server quote',async()=>{const {ui}=setup();globalThis.fetch=async()=>response({...baseQuote,catalog:[{id:'seat',code:'child_seat',name_en:'Child seat',name_pl:'Fotelik',max_quantity:2,billing:'day',unit_customer_cents:300}]});await ui.start();document.getElementById('acceptTerms').checked=true;let resolve;globalThis.fetch=()=>new Promise(r=>resolve=r);const select=document.querySelector('#bookingExtrasPicker select');select.value='1';select.onchange();assert.equal(document.getElementById('acceptTerms').checked,false);assert.equal(document.getElementById('confirmBookingBtn').disabled,true);await Promise.resolve();await Promise.resolve();resolve(response(baseQuote));await new Promise(r=>setTimeout(r,0));assert.deepEqual(ui.payload().extras,[{id:'seat',quantity:1}]);});
test('one-time extras display real, accessible English switches while multiple seats retain quantity',async()=>{
  const {ui}=setup();
  const catalog=[
    {id:'gps',code:'EQ-GPS',name_en:'GPS',name_pl:'Nawigacja GPS',max_quantity:4,billing:'rental',unit_customer_cents:800},
    {id:'ferry',code:'FEE-FERRY',name_en:'Ferry',name_pl:'Prom',max_quantity:1,billing:'rental',unit_customer_cents:5000},
    {id:'seat',code:'EQ-BABYSEAT',name_en:'Baby seat',name_pl:'Fotelik',max_quantity:4,billing:'rental',unit_customer_cents:1250}
  ];
  globalThis.fetch=async()=>response({...baseQuote,catalog});
  await ui.start();
  const switches=[...document.querySelectorAll('#bookingExtrasPicker input[role="switch"]')];
  assert.equal(switches.length,2);
  assert.ok(switches.every(x=>x.type==='checkbox' && x.checked===false));
  assert.equal(switches[0].getAttribute('aria-label'),'GPS: Yes or No');
  assert.deepEqual([...document.querySelector('#bookingExtrasPicker select').options].map(x=>x.value),['0','1','2','3','4']);
  assert.deepEqual([...document.querySelectorAll('.r24-extra-switch-value')].map(x=>x.textContent),['No','No']);
  switches[0].checked=true;
  switches[0].onchange();
  assert.equal(document.querySelector('.r24-extra-switch-value').textContent,'Yes');
 assert.equal(document.getElementById('arventAdditionalDriverStatus').textContent,'');
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.deepEqual(ui.payload().extras,[{id:'gps',quantity:1}]);
});

test('single-unit supplier extras show switches and update text to No when deselected',async()=>{
  const {ui}=setup();
  globalThis.fetch=async()=>response({...baseQuote,catalog:[{id:'diesel',code:'CUSTOM-DIESEL',name_en:'Diesel car',name_pl:'Diesel',max_quantity:1,billing:'rental',unit_customer_cents:4500}]});
  await ui.start();
  let toggle=document.querySelector('#bookingExtrasPicker input[role="switch"]');
  assert.ok(toggle);
  toggle.checked=true;toggle.onchange();
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.deepEqual(ui.payload().extras,[{id:'diesel',quantity:1}]);
  toggle=document.querySelector('#bookingExtrasPicker input[role="switch"]');
  toggle.checked=false;toggle.onchange();
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.deepEqual(ui.payload().extras,[]);
  assert.equal(document.querySelector('#bookingExtrasPicker .r24-extra-switch-value').textContent,'No');
});

test('one-time extras switches use Polish labels when the customer language is Polish',async()=>{
  setup();
  // The renderer obtains the current language at creation time, not from the supplier.
  globalThis.fetch=async()=>response({...baseQuote,catalog:[{id:'gps',code:'EQ-GPS',name_en:'GPS',name_pl:'Nawigacja GPS',max_quantity:4,billing:'rental',unit_customer_cents:800}]});
  // The default test setup uses English. Build a separate localized instance with the same contract.
  const localized=createBookingExtras({db:{auth:{getSession:async()=>({data:{session:{access_token:'test'}}})}},url:'https://example.test',key:'public',context:()=>({car_class_id:'car',additional_driver_id:null}),isEn:()=>false});
  await localized.start();
  const toggle=document.querySelector('#bookingExtrasPicker input[role="switch"]');
  assert.equal(toggle.getAttribute('aria-label'),'Nawigacja GPS: Tak lub Nie');
  assert.equal(document.querySelector('.r24-extra-switch-value').textContent,'Nie');
  toggle.checked=true;toggle.onchange();
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(document.querySelector('.r24-extra-switch-value').textContent,'Tak');
  assert.deepEqual(localized.payload().extras,[{id:'gps',quantity:1}]);
});

test('late request does not overwrite a newer quote',async()=>{const {ui}=setup();const requests=[];globalThis.fetch=()=>new Promise(r=>requests.push(r));const first=ui.start();await Promise.resolve();await Promise.resolve();const second=ui.refresh();await Promise.resolve();await Promise.resolve();requests[1](response({...baseQuote,fingerprint:'new'}));await second;requests[0](response({...baseQuote,fingerprint:'old'}));await first;assert.equal(ui.payload().pricing_fingerprint,'new');});
test('network error never unlocks booking or silently falls back',async()=>{const {ui}=setup();globalThis.fetch=async()=>{throw new Error('offline')};await ui.start();assert.equal(ui.canSubmit(),false);assert.throws(()=>ui.payload());assert.match(document.getElementById('bookingPriceBreakdown').textContent,/Try again/);});
test('disabled flag retains legacy informational modal',async()=>{const {ui}=setup();globalThis.fetch=async()=>response({enabled:false});await ui.start();assert.deepEqual(ui.payload(),{});assert.equal(document.getElementById('equipmentLegacyInfo').hidden,false);});
test('catalog names are text, never executable HTML',async()=>{const {ui}=setup();globalThis.fetch=async()=>response({...baseQuote,catalog:[{id:'x',code:'custom',name_en:'<img src=x onerror=alert(1)>',name_pl:'X',max_quantity:1,billing:'rental',unit_customer_cents:0}]});await ui.start();assert.equal(document.querySelector('#bookingExtrasPicker img'),null);});
test('inline web scripts parse',async()=>{for(const name of ['klient.html','partner-dashboard.html']){const dom=new JSDOM(await readFile(new URL('../../'+name,import.meta.url),'utf8'));for(const script of dom.window.document.querySelectorAll('script:not([src])')){if(script.type&&!['module','text/javascript'].includes(script.type))continue;const result=spawnSync(process.execPath,['--input-type=module','--check'],{input:script.textContent,encoding:'utf8'});assert.equal(result.status,0,result.stderr);}}});

test('client extras modal shows authoritative selected item and separated Ride24 and partner totals',async()=>{
  const {ui}=setup();
  globalThis.fetch=async()=>response({...baseQuote,
    pricing:{...baseQuote.pricing,items:[
      {kind:'rental',name_pl:'Wynajem',name_en:'Rental',customer_cents:12500},
      {kind:'extra',name_pl:'Fotelik',name_en:'Child seat',quantity:2,days:3,billing:'day',customer_cents:1800}
    ],total_cents:14300,online_pln_cents:12500,pickup_payment_cents:11800}});
  await ui.start();
  const details=document.getElementById('bookingExtrasTotal');
  assert.equal(details.hidden,false);
  assert.match(details.textContent,/Child seat × 2 × 3 days/);
  assert.match(details.textContent,/143/);
  assert.match(details.textContent,/PLN/);
  assert.match(details.textContent,/118/);
});
test('feature flag disabled after selecting paid extra never submits a silent legacy booking',async()=>{
  const {ui}=setup();
  const catalog=[{id:'seat',code:'child_seat',name_en:'Seat',name_pl:'Fotelik',max_quantity:2,billing:'rental',unit_customer_cents:250}];
  globalThis.fetch=async()=>response({...baseQuote,catalog});
  await ui.start();
  const select=document.querySelector('#bookingExtrasPicker select');
  globalThis.fetch=async()=>response({enabled:false});
  select.value='1';
  select.onchange();
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(ui.canSubmit(),false);
  assert.equal(document.getElementById('confirmBookingBtn').disabled,true);
  assert.throws(()=>ui.payload(),/unavailable/);
});
test('partner car form relies on refundable cash amount, not an insurance confirmation gate',async()=>{
  const panel=await readFile(new URL('../../partner-dashboard.html',import.meta.url),'utf8');
  assert.doesNotMatch(panel,/featureFullInsuranceConfirmed/);
  assert.match(panel,/function syncCashDepositOption\(source = "load"\)/);
  assert.match(panel,/lowCash\.checked = hasCashDeposit/);
  assert.match(panel,/amountInput\.disabled = false/);
  assert.match(panel,/cashDepositSelected \? parsedCashDeposit : 0/);
  assert.match(panel,/cashDepositMethod: amount > 0 \? "cash" : null/);
  assert.match(panel,/featureFullInsurance" checked/);
});
test('client details and partner extras use real catalogue instead of static choice list',async()=>{
  const client=await readFile(new URL('../../klient.html',import.meta.url),'utf8');
  const partnerExtras=await readFile(new URL('../../assets/helper/partnerExtras.js',import.meta.url),'utf8');
  assert.match(client,/window\.ride24BookingsById/);
  assert.match(client,/bookingExtrasTotal/);
  assert.doesNotMatch(client,/Inne wyposażenie według dostępności partnera/);
  assert.match(partnerExtras,/r24-extras-dialog__head/);
  assert.match(partnerExtras,/className='r24-extras-dialog'/);
});

test('included protection is not counted as customer-selected equipment',async()=>{
 const {ui}=setup();globalThis.fetch=async()=>response({...baseQuote,pricing:{...baseQuote.pricing,items:[...baseQuote.pricing.items,
 {kind:'extra',name_en:'Included protection',name_pl:'Ochrona',included_in_price:true,quantity:1,customer_cents:0}]},unavailable_services:[
 {name_en:'No deposit',status:'mapping_requires_confirmation'},{name_en:'Snow chains',status:'price_requires_confirmation'}]});
 await ui.start();assert.match(document.getElementById('bookingExtrasTotal').textContent,/Your extras: none/);
 const picker=document.getElementById('bookingExtrasPicker').textContent;assert.doesNotMatch(picker,/No deposit/);assert.match(picker,/Snow chains/);
});

test('customer refund tiers match UTC database rules at 60, 59, 30, 29 days',async()=>{
  const html=await readFile(new URL('../../klient.html',import.meta.url),'utf8');
  const match=html.match(/function calculateRefundPercent\(pickupDate\) \{[\s\S]*?\n\}/);
  assert.ok(match,'client refund calculator found');
  const FixedDate=class extends Date {
    constructor(...args){super(...(args.length?args:['2026-11-14T12:00:00.000Z']));}
  };
  const calculate=vm.runInNewContext('('+match[0]+')',{Date:FixedDate});
  assert.equal(calculate('2027-01-13'),90);
  assert.equal(calculate('2027-01-12'),50);
  assert.equal(calculate('2026-12-14'),50);
  assert.equal(calculate('2026-12-13'),0);
  assert.equal(calculate('invalid'),0);
});


test('Arvent booking details show saved references, route, main driver, supplier rental, extra and fee separately',async()=>{
 const source=await readFile(new URL('../../klient.html',import.meta.url),'utf8');
 const start=source.indexOf('window.openDetailsModal = function(');
 const end=source.indexOf('window.closeDetailsModal = function()',start);
 assert.ok(start>=0 && end>start);
 assert.match(source,/api_booking_reference,\s*main_driver_name,/);
 const dom=new JSDOM('<div id="bookingDetailsModal"><div id="bookingDetailsBody"></div></div>');
 const booking={
  id:'b',reservation_code:'R24-2026-42',api_booking_reference:'ARV-765',
  main_driver_name:'Jan Kowalski',start_date:'2027-01-10',end_date:'2027-01-13',
  pickup_time:'10:00',return_time:'10:00',pickup_location:'Antalya Airport',
  return_location:'Istanbul Airport',
  vehicle_snapshot:{group_name:'Economy',sipp:'EDMR'},
  car_classes:{partners:{api_provider:'arvent_kolaycar',currency:'EUR'}},
  pricing_items_snapshot:{version:2,currency:'EUR',items:[
   {kind:'rental',name_en:'Car rental',name_pl:'Wynajem samochodu',
    customer_cents:10339,partner_cents:10000,quantity:1,days:3,billing:'rental'},
   {kind:'extra',name_en:'Additional driver',name_pl:'Dodatkowy kierowca',
    customer_cents:1200,partner_cents:1200,quantity:1,days:3,billing:'day'}],
   commission_cents:339,partner_cents:11200,gross_cents:11539,total_cents:11539,
   online_pln_cents:1450,loyalty_discount_cents:0},
  deposit_snapshot:0
 };
 const win={ride24BookingsById:{b:booking},ride24VehicleLabel:()=> 'Economy (EDMR)'};
 new Function('window','document','localStorage','db','translateStatus',source.slice(start,end))(
  win,dom.window.document,{getItem:()=> 'pl'},null,()=> '');
 win.openDetailsModal(0,null,false,'','EUR','','','b');
 const details=dom.window.document.getElementById('bookingDetailsBody');
 assert.match(details.textContent,/Economy \(EDMR\)/);
 assert.match(details.textContent,/R24-2026-42/);
 assert.match(details.textContent,/ARV-765/);
 assert.match(details.textContent,/Jan Kowalski/);
 assert.match(details.textContent,/Antalya Airport/);
 assert.match(details.textContent,/Istanbul Airport/);
 const rows=[...details.querySelectorAll('.r24-client-price-row')];
 const find=(label)=>rows.find(x=>x.firstElementChild.textContent.includes(label))?.lastElementChild.textContent;
 assert.equal(find('Wynajem samochodu'),'103.39 EUR'); // search price, fee already inside
 assert.equal(find('Dodatkowy kierowca'),'12.00 EUR');
 assert.equal(find('Opłata rezerwacyjna Ride24'),undefined); // never charged twice
 assert.equal(find('Cena łączna'),'115.39 EUR');
 assert.equal(find('Płatność online Ride24'),'14.50 PLN');
 assert.equal(find('Do zapłaty partnerowi'),'112.00 EUR');
 assert.equal(details.querySelectorAll('.r24-arvent-booking-summary').length,1);
});

test('Arvent-only details improvements leave AVIA and local booking pricing unchanged',async()=>{
 const src=await readFile(new URL('../../klient.html',import.meta.url),'utf8');
 const start=src.indexOf('window.openDetailsModal = function(');
 const end=src.indexOf('window.closeDetailsModal = function()',start);
 const dom=new JSDOM('<div id="bookingDetailsModal"><div id="bookingDetailsBody"></div></div>');
 const booking={id:'x',car_classes:{partners:{api_provider:'avia',currency:'EUR'}},
  pricing_items_snapshot:{version:2,currency:'EUR',items:[{kind:'rental',name_en:'Rental',
   name_pl:'Wynajem',customer_cents:10339,partner_cents:10000}],
   online_pln_cents:1450,partner_cents:10000,total_cents:10339,loyalty_discount_cents:0},
  deposit_snapshot:0};
 const win={ride24BookingsById:{x:booking},ride24VehicleLabel:()=> 'Category'};
 new Function('window','document','localStorage','db','translateStatus',src.slice(start,end))(
  win,dom.window.document,{getItem:()=> 'pl'},null,()=> '');
 win.openDetailsModal(0,null,false,'','EUR','','','x');
 const el=dom.window.document.getElementById('bookingDetailsBody');
 assert.equal(el.querySelector('.r24-arvent-booking-summary'),null);
 const rental=[...el.querySelectorAll('.r24-client-price-row')]
  .find(row=>row.firstElementChild.textContent==='Wynajem');
 assert.equal(rental.lastElementChild.textContent,'103.39 EUR');
 assert.doesNotMatch(el.textContent,/Opłata rezerwacyjna Ride24/);
});
test('Arvent: neutral server summary, only selectable extras shown; booking may continue',async()=>{
  const {ui}=setup();
  globalThis.fetch=async()=>response({enabled:false,arvent:{api_quote_id:'q',currency:'EUR',billed_days:3,start_date:'2026-12-10',end_date:'2026-12-13',
    pickup_time:'10:00',return_time:'10:00',pickup_location:'Antalya Airport (AYT)',return_location:'Antalya Airport (AYT)',
    category:{group_name:'Economy',example_model:'Citroen C Elysee',sipp:'EDMR'},rental_total:84.75,rental_public_total:88.14,mandatory_fees:[],extras:[],extra_catalog:[{code:'1',name:'GPS'},{code:'6',name:'Infant seat'},{code:'43',name:'Unknown'},{code:'23',name:'Unknown'}],offer_extras:{status:'present',items:[{code:'2',name:'IMM insurance',kind:'other',price_eur:4.99},{code:'1',name:'GPS',price_eur:3.5}]},
    total:88.14,ride24_fee:3.39,loyalty_discount_percent:0,exchange_rate:4.2345,online_pln:14.35,pay_on_pickup:84.75}});
  await ui.start();
  const box=document.getElementById('bookingPriceBreakdown');
  assert.equal(box.hidden,false);
  const picker=document.getElementById('bookingExtrasPicker');
  assert.equal(picker.hidden,true);
  // Only really selectable extras are shown: the unpriced supplier catalogue
  // and uncertified offer items stay hidden; the empty section is also hidden.
  assert.equal(picker.textContent,'');
  assert.equal(picker.querySelectorAll('button,input,select').length,0);
  assert.doesNotMatch(picker.textContent,/GPS|IMM|Infant seat|Additional driver|Unknown|23|43/);
  assert.equal(picker.querySelectorAll('ul li').length,0);
  assert.equal(document.getElementById('arventAdditionalDriverNote').hidden,true);
  assert.equal(document.getElementById('arventAdditionalDriverStatus').textContent,'');
  const text=box.textContent;
  for(const part of ['Price summary','Car rental','Total','Online payment','€88.14','€84.75','PLN','Payable to partner'])assert.ok(text.includes(part),part);
  assert.deepEqual([...box.querySelectorAll('.booking-price-row')].map(r=>r.firstElementChild.textContent),
    ['Car rental','Total','Online payment','Payable to partner']);
  assert.ok(/14\.35/.test(text));
  assert.doesNotMatch(text,/Car category|Economy|EDMR|Antalya Airport|Pickup •|Stripe/);
  assert.equal(box.querySelectorAll('h4').length,1);
  const currentTotal=document.getElementById('bookingExtrasTotal');
  assert.equal(currentTotal.hidden,true);
  assert.equal(currentTotal.textContent,'');
  const rentRow=[...box.querySelectorAll('.booking-price-row')]
    .find(r=>r.firstElementChild?.textContent==='Car rental');
  assert.ok(rentRow);
  assert.match(rentRow.lastElementChild.textContent,/€88.14/);
  assert.doesNotMatch(box.textContent,/Ride24 reservation fee/);
  assert.match(box.textContent,/Payable to partner/);
  await ui.refresh();
  assert.equal(box.querySelectorAll('h4').length,1);
  assert.equal(picker.querySelectorAll('p').length,0);
  assert.equal(ui.canSubmit(),true);
  assert.deepEqual(ui.payload(),{});
});


test('Arvent mobile modal uses only financial lines, translates extras into selected PL/EN and has no redundant licence input',async()=>{
 const client=await readFile(new URL('../../klient.html',import.meta.url),'utf8');
 assert.doesNotMatch(client,/id="arventLicenseSince"/);
 assert.doesNotMatch(client,/id="arventLicenseRequirement"/);
 assert.match(client,/id="arventProfileLicenceNotice"/);
 assert.match(client,/selectedId[\s\S]*driver-license-since/);
 assert.match(client,/driverRow\.style\.display = on \? "none" : ""/);
 const price={enabled:false,arvent:{api_quote_id:'q',currency:'EUR',billed_days:3,
   start_date:'2027-01-10',end_date:'2027-01-13',
   pickup_time:'10:00',return_time:'10:00',pickup_location:'Antalya Airport',
   return_location:'Istanbul Airport',category:{sipp:'EDMR',example_model:'Renault Clio'},
   rental_total:84.75,rental_public_total:88.14,mandatory_fees:[],extras:[],extra_catalog:[],
   offer_extras:{status:'present',items:[{code:'TEST-driver',kind:'additional_driver',name:'Ek Sürücü',price_eur:4,bookable:true,required:false}]},
   total:88.14,ride24_fee:3.39,loyalty_discount_percent:0,exchange_rate:4.2345,
   online_pln:15.11,pay_on_pickup:84.75}};
 for(const [english,translated] of [[true,'Additional driver'],[false,'Dodatkowy kierowca']]){
   const {ctx}=setup();
   const ui=createBookingExtras({db:{auth:{getSession:async()=>({data:{session:{access_token:'test'}}})}},
      url:'https://example.test',key:'public',context:()=>({...ctx}),isEn:()=>english});
   globalThis.fetch=async()=>response(price);
   await ui.start();
   const picker=document.getElementById('bookingExtrasPicker');
   const note=document.getElementById('arventAdditionalDriverNote');
   const driver=document.getElementById('arventAdditionalDriverStatus');
   const summary=document.getElementById('bookingPriceBreakdown').textContent;
   assert.equal(picker.hidden,true);
   assert.equal(picker.querySelectorAll('input,select').length,0);
   assert.equal(note.hidden,false);
   assert.match(driver.textContent,new RegExp(translated));
   assert.doesNotMatch(driver.textContent,/Ek Sürücü/);
   assert.doesNotMatch(summary,/Renault Clio|EDMR|Antalya Airport|Istanbul Airport/);
   assert.match(summary,english?/Car rental/:/Wynajem samochodu/);
   assert.match(summary,english?/Payable to partner/:/Do zapłaty partnerowi/);
 }
});
test('Arvent empty offer shows no unavailable extras and charges nothing',async()=>{
 const {ui}=setup();
 globalThis.fetch=async()=>response({enabled:false,arvent:{
  api_quote_id:'vehicle-quote',currency:'EUR',billed_days:3,
  start_date:'2026-12-10',end_date:'2026-12-13',
  pickup_time:'10:00',return_time:'10:00',pickup_location:'Antalya',
  return_location:'Antalya',category:{sipp:'EDMR'},
  rental_total:84.75,rental_public_total:88.14,mandatory_fees:[],extras:[],extra_catalog:[],
  offer_extras:{status:'none',items:[]},total:88.14,ride24_fee:3.39,
  loyalty_discount_percent:0,exchange_rate:4.2345,
  online_pln:14.35,pay_on_pickup:84.75}});
 await ui.start();
 const picker=document.getElementById('bookingExtrasPicker');
 assert.equal(picker.hidden,true);
 assert.equal(picker.textContent,'');
 assert.equal(picker.querySelectorAll('input,select').length,0);
 assert.equal(document.getElementById('bookingExtrasTotal').hidden,true);
 assert.equal(document.getElementById('arventAdditionalDriverNote').hidden,true);
 assert.match(document.getElementById('bookingPriceBreakdown').textContent,/€88.14/);
 assert.deepEqual(ui.payload(),{});
 assert.equal(ui.canSubmit(),true);
});
test('Arvent verified checkbox requotes server at 4 EUR per day, without second-driver identity',async()=>{
 const {ui}=setup();
 const base={api_quote_id:'vehicle-quote',currency:'EUR',billed_days:3,start_date:'2026-12-10',end_date:'2026-12-13',
  pickup_time:'10:00',return_time:'10:00',pickup_location:'Antalya Airport (AYT)',
  return_location:'Antalya Airport (AYT)',category:{sipp:'EDMR'},
  rental_total:84.75,rental_public_total:88.14,mandatory_fees:[],extras:[],
  extra_catalog:[{code:'TEST-driver',kind:'additional_driver',name:'Additional driver'}],
  offer_extras:{status:'present',items:[{code:'TEST-driver',kind:'additional_driver',name:'Additional driver',price_eur:4,billing:'day',
    billing_type:'day',max_quantity:1,quantity_increasable:false,bookable:true}]},
  total:88.14,ride24_fee:3.39,loyalty_discount_percent:0,exchange_rate:4.2345,online_pln:14.35,pay_on_pickup:84.75};
 const requests=[];
 globalThis.fetch=async(_url,opts)=>{
  const body=JSON.parse(opts.body);requests.push(body);
  const extras=body.extras||[];
  if(!extras.length)return response({enabled:false,arvent:base});
  return response({enabled:true,api_quote_id:'derived-quote',fingerprint:'proof',
   arvent:{...base,api_quote_id:'derived-quote',
     extras:[{code:'TEST-driver',kind:'additional_driver',name:'Additional driver',quantity:1,days:3,billing:'day',total_cents:1200}],
     total:100.14,pay_on_pickup:96.75}});
 };
 await ui.start();
 const picker=document.getElementById('bookingExtrasPicker');
 const driverStatus=document.getElementById('arventAdditionalDriverStatus');
 assert.equal(picker.hidden,true);
 assert.equal(picker.querySelectorAll('input,select').length,0);
 assert.equal(document.getElementById('arventAdditionalDriverNote').hidden,false);
 const checkbox=driverStatus.querySelector('input[type=checkbox]');
 assert.ok(checkbox,'supplier-quoted extra driver checkbox available');
 assert.equal(checkbox.getAttribute('role'),'switch');
 assert.equal(checkbox.closest('.r24-extra-switch')!==null,true);
 assert.equal(document.querySelector('.r24-extra-switch-value').textContent,'No');
 checkbox.checked=true;checkbox.onchange();
 await new Promise(resolve=>setTimeout(resolve,0));
 assert.deepEqual(requests.at(-1).extras,[{id:'TEST-driver',quantity:1}]);
 assert.equal(requests.at(-1).additional_driver_id,null);
 assert.equal(document.getElementById('bookingPriceBreakdown').textContent.includes('€100.14'),true);
 assert.equal(document.getElementById('bookingExtrasTotal').hidden,true);
 const selectedTotal=document.getElementById('bookingPriceBreakdown');
 assert.equal(selectedTotal.hidden,false);
 assert.match(selectedTotal.textContent,/Additional driver × 3 days/);
 assert.match(selectedTotal.textContent,/€12.00/);
 assert.match(selectedTotal.textContent,/€100.14/);
 assert.match(selectedTotal.textContent,/€88.14/); // unchanged search price
 assert.doesNotMatch(selectedTotal.textContent,/Ride24 reservation fee/);
 assert.match(selectedTotal.textContent,/€96.75/);
 assert.match(selectedTotal.textContent,/Payable to partner/);
 assert.equal(document.querySelector('.r24-extra-switch-value').textContent,'Yes');
 assert.equal(driverStatus.querySelector('input[type=checkbox]').checked,true);
 assert.equal(driverStatus.querySelector('input[type=checkbox]').disabled,false);
 const payload=ui.payload();
 assert.equal(payload.pricing_version,2);
 assert.equal(payload.api_quote_id,'derived-quote');
 assert.equal(payload.pricing_fingerprint,'proof');
 assert.deepEqual(payload.extras,[{id:'TEST-driver',quantity:1}]);
});
test('Arvent extras tile waits for verified non-driver offer; other partners keep their normal selectable extras tile', async () => {
  const source = await readFile(new URL('../../klient.html', import.meta.url), 'utf8');
  const start = source.indexOf('window.ride24ArventFormMode = function(on) {');
  const stop = source.indexOf('window.ride24ArventGoToProfile = function', start);
  assert.ok(start > 0 && stop > start);
  const dom = new JSDOM(`<div id="termsModal">
    <div class="r24-extras-callout"><button type="button" class="docs-extra-item">
      <span class="r24-extras-copy"><strong>Wybierz dodatki do wynajmu</strong>
        <small>Zobacz dostępne usługi i ich aktualną cenę.</small></span>
      <span class="r24-extras-action">Sprawdź</span>
    </button></div>
    <p id="arventExtrasInfo" hidden></p>
    <section id="bookingPriceBreakdown"></section><div class="docs-container"></div>
  </div><div id="equipmentInfoModal"><h3>Wybierz dodatki do wynajmu</h3></div>`);
  const win = dom.window;
  vm.runInNewContext(source.slice(start, stop), {window:win,document:win.document,localStorage:{getItem:()=> 'pl'}});
  const callout=win.document.querySelector('.r24-extras-callout');
  const title=callout.querySelector('strong');
  const note=callout.querySelector('small');
  const docs=win.document.querySelector('.docs-container');
  const price=win.document.querySelector('#bookingPriceBreakdown');
  win.ride24ArventFormMode(true);
  assert.equal(callout.hidden,true);
  assert.equal(callout.style.getPropertyValue('display'),'');
  assert.equal(title.textContent,'Wybierz dodatki do wynajmu');
  assert.match(note.textContent,/Zobacz dostępne usługi/);
  assert.equal(docs.nextElementSibling,price);
  win.ride24ArventFormMode(false);
  assert.equal(callout.hidden,false);
  assert.equal(title.textContent,'Wybierz dodatki do wynajmu');
  assert.equal(note.textContent,'Zobacz dostępne usługi i ich aktualną cenę.');
  assert.equal(callout.querySelector('button').disabled,false);
  assert.equal(win.document.querySelectorAll('.r24-extras-callout').length,1);
});

test('KayFleet groups mandatory insurance in rental price; driver only in main selection',async()=>{
 const {ui,ctx}=setup();
 const driverRow=document.createElement('div');driverRow.id='additionalDriverRow';document.body.append(driverRow);
 const catalog=[{id:'kayfleet:additional_drivers',code:'additional_driver',name_pl:'Dodatkowy kierowca',name_en:'Additional driver',unit_customer_cents:312,billing:'rental',max_quantity:1},{id:'kayfleet:car_seat_qty',code:'child_seat',name_pl:'Fotelik',name_en:'Child seat',unit_customer_cents:936,billing:'rental',max_quantity:2}];
 const requests=[];
 const pricing={currency:'EUR',items:[
 {id:'kayfleet:rental',kind:'rental',customer_cents:9360,name_pl:'Wynajem samochodu',name_en:'Car rental'},
 {id:'kayfleet:insurance',kind:'time_fee',customer_cents:4680,name_pl:'Pełne ubezpieczenie',name_en:'Full insurance'},
 ],total_cents:14040,online_pln_cents:2400,pickup_payment_cents:13500,loyalty_discount_cents:0};
 globalThis.fetch=async(_url,opts)=>{
 const body=JSON.parse(opts.body);requests.push(body);
 const p=body.additional_driver_id?{...pricing,items:[...pricing.items,{id:'kayfleet:additional_drivers',kind:'extra',quantity:1,billing:'rental',customer_cents:312,name_pl:'Dodatkowy kierowca',name_en:'Additional driver'}],total_cents:14352,online_pln_cents:2469,pickup_payment_cents:13800}:pricing;
 return response({...baseQuote,catalog,pricing:p});
 };
 await ui.start();
 const box=document.getElementById('bookingPriceBreakdown'),picker=document.getElementById('bookingExtrasPicker');
 assert.equal(box.querySelector('.booking-price-row').textContent,'Car rental€140.40');
 assert.match(box.textContent,/Full insurance included/);
 assert.equal([...box.querySelectorAll('.booking-price-row')].some(r=>r.firstChild.textContent==='Full insurance'),false);
 assert.doesNotMatch(picker.textContent,/Additional driver/);
 assert.match(driverRow.textContent,/€3.12/);
 ctx.additional_driver_id='driver';await ui.refresh();
 assert.deepEqual(requests.at(-1).extras,[{id:'kayfleet:additional_drivers',quantity:1}]);
 assert.deepEqual(ui.payload().extras,[{id:'kayfleet:additional_drivers',quantity:1}]);
 assert.match(box.textContent,/€143.52/);
 assert.match(box.textContent,/€138.00/);
 assert.match(box.textContent,/24.69/);
 assert.match(box.textContent,/Additional driver × 1/);
 assert.doesNotMatch(document.getElementById('bookingExtrasTotal').textContent,/Additional driver/);
 ctx.additional_driver_id=null;await ui.refresh();
 assert.deepEqual(ui.payload().extras,[]);
 assert.match(box.textContent,/€140.40/);
 ui.close();assert.equal(driverRow.textContent,'');
});
test('non-KayFleet driver catalog and separate insurance display stay unchanged',async()=>{
 const {ui}=setup();
 globalThis.fetch=async()=>response({...baseQuote,catalog:[{id:'other-driver',code:'additional_driver',name_en:'Additional driver',name_pl:'Dodatkowy kierowca',unit_customer_cents:300,billing:'rental',max_quantity:1}],pricing:{...baseQuote.pricing,items:[...baseQuote.pricing.items,{id:'other-insurance',kind:'time_fee',name_en:'Full insurance',name_pl:'Pełne ubezpieczenie',customer_cents:1000}]}});
 await ui.start();
 assert.match(document.getElementById('bookingExtrasPicker').textContent,/Additional driver/);
 assert.match(document.getElementById('bookingPriceBreakdown').textContent,/Full insurance/);
});

test('KayFleet location fees separated only with reconciled server split; total and payment unchanged',async()=>{
 const {ui}=setup();
 const pricing={currency:'EUR',items:[
 {id:'kayfleet:rental',kind:'rental',customer_cents:9360,name_pl:'Wynajem samochodu',name_en:'Car rental'},
 {id:'kayfleet:insurance',kind:'time_fee',customer_cents:4680,name_pl:'Pełne ubezpieczenie',name_en:'Full insurance'},
 {id:'kayfleet:delivery',kind:'pickup',customer_cents:4160,name_pl:'Dostawa i odbiór',name_en:'Delivery and collection'}
 ],total_cents:18200,online_pln_cents:3131,pickup_payment_cents:17500,loyalty_discount_cents:0};
 let split={pickup_cents:2080,dropoff_cents:2080};
 globalThis.fetch=async()=>response({...baseQuote,pricing,location_breakdown:split});
 await ui.start();
 const box=document.getElementById('bookingPriceBreakdown');
 const rows=()=>[...box.querySelectorAll('.booking-price-row')].map(r=>r.textContent);
 assert.ok(rows().includes('Car rental€140.40'));
 assert.ok(rows().includes('Pickup location fee€20.80'));
 assert.ok(rows().includes('Return location fee€20.80'));
 assert.match(box.textContent,/€182.00/);
 assert.match(box.textContent,/31.31/);
 assert.match(box.textContent,/€175.00/);
 assert.match(box.textContent,/Online payment when booking/);
 split={pickup_cents:2080,dropoff_cents:1000};await ui.refresh();
 assert.ok(rows().includes('Pickup and return fee€41.60'));
 assert.ok(!rows().some(r=>r.includes('Pickup location fee')));
 assert.match(box.textContent,/€182.00/);
});

test('Arvent verified non-driver extras remain visible and one-way fee is displayed without double counting',async()=>{
 const {ui}=setup();
 const callout=document.createElement('div');callout.id='termsModal';
 callout.innerHTML='<div class="r24-extras-callout"></div>';document.body.append(callout);
 const base={api_quote_id:'q',currency:'EUR',billed_days:3,
  rental_total:84.75,rental_public_total:88.14,one_way_fee:20,
  mandatory_fees:[],extras:[],offer_extras:{status:'present',items:[
    {code:'1',kind:'gps',name:'GPS',price_eur:3.5,billing:'day',bookable:true,max_quantity:1},
    {code:'6',name:'Infant seat',price_eur:4,bookable:false}]},
  total:88.14,ride24_fee:3.39,loyalty_discount_percent:0,exchange_rate:4.2345,
  online_pln:14.35,pay_on_pickup:84.75};
 globalThis.fetch=async()=>response({enabled:false,arvent:base});
 await ui.start();
 const picker=document.getElementById('bookingExtrasPicker');
 assert.equal(picker.hidden,false);
 assert.equal(callout.firstElementChild.hidden,false);
 assert.equal(picker.querySelectorAll('input[role="switch"]').length,1);
 assert.match(picker.textContent,/GPS navigation/);
 assert.doesNotMatch(picker.textContent,/Infant seat/);
 for(const id of ['bookingPriceBreakdown','bookingExtrasTotal']){
   const panel=document.getElementById(id);
   assert.equal(panel.hidden,false);
   const rows=[...panel.querySelectorAll('.booking-price-row')];
   const value=label=>rows.find(r=>r.firstElementChild.textContent===label)?.lastElementChild.textContent;
   assert.equal(value('Car rental'),'€68.14');
   assert.equal(value('One-way fee'),'€20.00');
   assert.equal(value('Total'),'€88.14');
   assert.equal(value('Payable to partner'),'€84.75');
 }
});
