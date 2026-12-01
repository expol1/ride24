import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {premtimiSandbox,supplierTotal,verifiedPremtimiEvent} from '../supabase/functions/_shared/premtimi-sandbox.mjs';

const now = 1800000000000;
const secret = 'fixture';
function delivery(event, time = now / 1000) {
  const body = Buffer.from(JSON.stringify(event));
  const digest = createHmac('sha256', secret).update(time + '.').update(body).digest('hex');
  const headers = new Headers({'X-Webhook-Id': String(event.id), 'X-Timestamp':String(time),'X-Signature':'sha256=' + digest});
  return {headers, body};
}
const event = {id:11,event:'booking.picked_up',booking:{reference:'PR-1',partner_reference:'R-1',
  status:'confirmed',changed_at:'2026-11-30T12:00:00+01:00'}};
test('webhook uses current booking state even after pickup correction',async () => {
  const {headers,body} = delivery(event);
  assert.deepEqual(await verifiedPremtimiEvent(secret,headers,body,now),{id:11,booking:event.booking});
});
test('rejects expired and future timestamps, tampering and mismatched id',async () => {
  for (const t of [-301,301]) {
    const {headers,body} = delivery(event,now/1000+t);
    await assert.rejects(verifiedPremtimiEvent(secret,headers,body,now),/INVALID_SIGNATURE/);
  }
  const {headers,body} = delivery(event);
  await assert.rejects(verifiedPremtimiEvent(secret,headers,Buffer.concat([body,Buffer.from(' ')]),now),/INVALID_SIGNATURE/);
  headers.set('X-Webhook-Id','12');
  await assert.rejects(verifiedPremtimiEvent(secret,headers,body,now),/INVALID_EVENT/);
});
test('includes Kasko once and uses period price for box, free seats and driver',() => {
  const offer = {available:true,currency:'EUR',total:83.98,days:2,extras:[{code:'roof_box',price_for_rental:14}]};
  assert.equal(supplierTotal(offer,[{code:'roof_box',quantity:1},{code:'child_seat',quantity:4},{code:'additional_driver',quantity:1}]),97.98);
  assert.throws(()=>supplierTotal(offer,[{code:'kasko',quantity:1}]));
  assert.throws(()=>supplierTotal(offer,[{code:'child_seat',quantity:5}]));
  assert.throws(()=>supplierTotal({...offer,available:false},[]));
});
test('changed_since stays fixed over pages across autumn DST change',async () => {
  const urls=[];
  const api=premtimiSandbox('fixture',async (url, init)=>{
    urls.push(url);
    assert.equal(init.redirect,'error');
    assert.equal(url.origin,'https://sandbox.rentacarpremtimi.com');
    return Response.json({data:[urls.length],next_cursor:urls.length===1?'a+b':null});
  });
  assert.deepEqual(await Array.fromAsync(api.changes('2026-10-25T02:05:00+01:00')),[1,2]);
  for(const url of urls) assert.equal(url.searchParams.get('changed_since'),'2026-10-25T00:55:00.000Z');
  assert.equal(urls[1].searchParams.get('cursor'),'a+b');
});
test('price changes require caller action and expose updated supplier price',async () => {
  let calls=0;
  const api=premtimiSandbox('fixture',async ()=>{
    calls++;
    return Response.json({reason:'price_changed',expected_total:90},{status:409});
  });
  await assert.rejects(api.create({}),e=>e.status===409 && e.expectedTotal===90);
  assert.equal(calls,1);
  assert.throws(()=>api.change('PR-1',{model:'other'}));
});

import {domesticLocations,modelGroups,shopTime} from '../supabase/functions/_shared/premtimi-catalog.mjs';
test('period totals and identifiers survive search normalization, unavailable offers are skipped',()=>{
  const models=[{code:'golf',name:'Golf or similar',category:'compact',base_daily_price:999,
    photos:[{url:'https://example.invalid/stock.jpg',credit:{author:'Example'}}]},
    {code:'a3',name:'A3',category:'compact'}];
  const rows=modelGroups(models,{border:'regional',offers:[{model:'golf',currency:'EUR',available:true,total:83.98,days:2},{model:'a3',available:false}]});
  assert.equal(rows.length,1);
  assert.equal(rows[0].external_id,'golf');
  assert.equal(rows[0].class_code,'B');
  assert.equal(rows[0].example_model,'Golf');
  assert.equal(rows[0].image,null);
  assert.equal(rows[0].public_price_total,83.98);
  assert.equal(rows[0].provider_quote_data.border,'regional');
  assert.deepEqual(domesticLocations([{id:1,country:'XK',name:'Prishtina Airport',airport:true},{id:2,country:'AL',name:'Tirana'}]).map(x=>x.external_id),['1']);
});
test('local search times use Belgrade summer/winter offsets and reject missing or ambiguous DST times',()=>{
  assert.match(shopTime('2027-01-01','10:00'),/\+01:00$/);
  assert.match(shopTime('2027-06-01','10:00'),/\+02:00$/);
  for (const date of ['2026-03-29','2026-10-25']) assert.throws(()=>shopTime(date,'02:30'));
});

import {bookingRequest} from '../supabase/functions/_shared/premtimi-catalog.mjs';
test('real birth date and licence anniversary are validated at pickup, documents excluded',()=>{
  const input={query:{pickup_at:'2027-06-01T10:00:00+02:00'},offer:{available:true,currency:'EUR',total:100},
    acceptedTotal:100,driver:{first_name:'Anna',last_name:'Example',phone:'+12025550142',email:'test@example.invalid',
    date_of_birth:'2009-06-01',licence_first_issued_on:'2026-06-01',licence_number:'never-forward'}};
  assert.equal(bookingRequest(input).driver.licence_number,undefined);
  for(const fields of [{date_of_birth:'2009-06-02'},{date_of_birth:'1959-06-01'},{date_of_birth:'2000-02-31'},
    {licence_first_issued_on:'2026-06-02'}]) assert.throws(()=>bookingRequest({...input,driver:{...input.driver,...fields}}));
  assert.throws(()=>bookingRequest({...input,acceptedTotal:101}),/PRICE_ACCEPTANCE_REQUIRED/);
  assert.throws(()=>bookingRequest({...input,children:[{age_months:30}]}),/CHILD_SEAT_COUNT/);
  assert.throws(()=>bookingRequest({...input,extras:[{code:'additional_driver',quantity:1}]}),/ADDITIONAL_DRIVER_REQUIRED/);
});

import {allowedPremtimiRoute} from '../supabase/functions/_shared/premtimi-catalog.mjs';
test('only approved domestic city and bus station round trips allow different points', () => {
  const locations = [
    {id:1,country:'XK',name:'Prishtina International Airport',airport:true},
    {id:2,country:'XK',name:'Pristina',airport:false},
    {id:3,country:'XK',name:'Prishtina Bus Station',airport:false},
    {id:4,country:'AL',name:'Pristina',airport:false},
    {id:5,country:'XK',name:'Other',airport:false}
  ];
  for (const [from,to] of [[2,3],[3,2],[1,1]]) assert.equal(allowedPremtimiRoute(locations,String(from),to),true);
  for (const [from,to] of [[1,2],[3,1],[4,3],[3,5],[6,6]]) assert.equal(allowedPremtimiRoute(locations,from,to),false);
});
