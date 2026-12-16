import assert from 'node:assert/strict';
import {makeBookingQuote, assertAcceptedQuote, pacoYoungDriverPricingRequired, PACO_MALLORCA_PARTNER_ID} from '../supabase/functions/_shared/booking-options.mjs';
const id='eaa104bf-4c8d-48a0-a32a-dd5b6e68712b';
const other='child-id';
const location={id:'pmi',name:'Palma de Mallorca Airport',amount:0,city:'Palma'};
const young={id,code:'custom',name_pl:'Młody kierowca (poniżej 23 lat)',name_en:'Young driver (under 23 years old)',billing:'day',amount:'20.00',max_quantity:1,max_total_amount:'100.00',active:true};
const child={id:other,code:'child_seat',name_pl:'Fotelik',name_en:'Child seat',billing:'day',amount:'12.00',max_quantity:7,max_total_amount:null,active:true};
const options={pickup:location,dropoff:location,catalog:[young,child],timeRules:[{id:'p',location_id:'pmi',applies_to:'pickup',starts_at:'20:30',ends_at:'08:00',amount:'35.00',active:true,once_per_booking:true},{id:'r',location_id:'pmi',applies_to:'return',starts_at:'20:30',ends_at:'08:00',amount:'20.00',active:true,once_per_booking:true}],timeBlocks:[],conditionalFees:[]};
function payload(days,ages,selections=[],partner=PACO_MALLORCA_PARTNER_ID,o=options){return {options:o,selections,partnerId:partner,driverAges:ages,hasAdditionalDriver:ages?.length===2,context:{pickupTime:'21:00',returnTime:'07:00'},rental:{base_total:'200.00',final_total:'204.00'},days,marginPercent:2,loyaltyPercent:0,currency:'EUR',exchangeRate:4.3};}
let count=0;
for(let days of [1,2,3,4,5,6,7,30,366])for(let main=19;main<=80;main++)for(let second of [null,19,22,23,50]){
  const ages=second===null?[main]:[main,second];
  const exp=ages.some(a=>a<23)?100*Math.min(20*days,100):0;
  const q=await makeBookingQuote(payload(days,ages));
  const fees=q.snapshot.items.filter(x=>x.id===id);
  assert.equal(fees.length,exp?1:0); assert.equal(fees.reduce((s,x)=>s+x.partner_cents,0),exp);
  assert.equal(q.snapshot.partner_cents,20000+5500+exp); assert.equal(q.publicQuote.catalog.some(x=>x.id===id),false);
  assert.equal(q.snapshot.items.filter(x=>x.kind==='time_fee').length,2);
  const stale=await makeBookingQuote(payload(days,ages,[{id,quantity:7}])); assert.deepEqual(stale,q);
  const optional=await makeBookingQuote(payload(days,ages,[{id:other,quantity:1}]));assert.equal(optional.snapshot.partner_cents,q.snapshot.partner_cents+1200*days);
  const foreign=payload(days,ages,[{id,quantity:1}], 'some-other-partner'); const foreignQuote=await makeBookingQuote(foreign); assert.equal(foreignQuote.snapshot.partner_cents,25500+Math.min(20*days,100)*100); assert.equal(foreignQuote.publicQuote.catalog.some(x=>x.id===id),true);
  assert.equal(assertAcceptedQuote({pricing_version:2,pricing_fingerprint:q.publicQuote.fingerprint}, q.publicQuote, options),true);
  assert.throws(()=>assertAcceptedQuote({pricing_version:2,pricing_fingerprint:'forged'},q.publicQuote,options));
  count+=11;
}
assert.equal(pacoYoungDriverPricingRequired('other',null),false);
for(const ages of [null,[],[18],[121],[22.5],[NaN],[19,22,25]])await assert.rejects(makeBookingQuote(payload(5,ages)));
await assert.rejects(makeBookingQuote(payload(5,[22],[],PACO_MALLORCA_PARTNER_ID,{...options,catalog:[child]})));
await assert.rejects(makeBookingQuote(payload(5,[22],[],PACO_MALLORCA_PARTNER_ID,{...options,catalog:[{...young,max_total_amount:null},child]})));
assert.throws(()=>assertAcceptedQuote({pricing_version:1}, {}, options));
const q22=await makeBookingQuote(payload(5,[22])); const q23=await makeBookingQuote(payload(5,[23])); assert.notEqual(q22.publicQuote.fingerprint,q23.publicQuote.fingerprint);
console.log('PASS',count+11,'checks; fee min(20 EUR × days, 100 EUR), age boundaries, stale selection dedup, existing extras/night fees and other-partner optional fee unchanged');
