// Explicit, opt-in supplier certification. Only sandbox bookings for a fictional driver.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {premtimiSandbox,supplierTotal} from '../supabase/functions/_shared/premtimi-sandbox.mjs';
import {shopTime,bookingRequest} from '../supabase/functions/_shared/premtimi-catalog.mjs';

let httpStatus;
const api=premtimiSandbox(process.env.PREMTIMI_SANDBOX_API_KEY,async (...args)=>{
  const response=await fetch(...args);
  httpStatus=response.status;
  return response;
});
const checkpoint=new Date().toISOString();
const dateAfter=days=>new Date(Date.now()+days*86400000).toISOString().slice(0,10);
assert.equal((await api.ping()).data.partner,'ride24');
const place=(await api.locations()).data.find(row=>row.country==='XK' && row.airport);
assert.ok(place,'XK airport required');
const models=(await api.vehicles()).data;
const catalogue=(await api.extras()).data;
for (const code of ['roof_box','child_seat','additional_driver'])
  assert.ok(catalogue.extras.some(x=>x.code===code),code);
const query=days=>({pickup_location:place.id,return_location:place.id,pickup_at:shopTime(dateAfter(60),'10:00'),
  return_at:shopTime(dateAfter(60+days),'10:00'),border:'none'});
let offer;
for(const days of [1,2,3]){
  const results=(await api.offers(query(days))).data;
  offer=results.offers.find(x=>x.available && x.extras?.some(e=>e.code==='roof_box'));
  assert.ok(offer,'Available model with roof box required');
  assert.ok(models.some(x=>x.code===offer.model));
  assert.equal(offer.days,days);
  assert.equal(Math.round(offer.breakdown.kasko*100),days*(days<3?699:299));
}
const abroad=(await api.offers({...query(3),border:'schengen'})).data;
const covered=abroad.offers.find(x=>x.model===offer.model && x.available);
assert.equal(abroad.border,'schengen');
assert.ok(covered?.breakdown.rental>=50*covered.days);
const ref='R24-SBX-'+randomUUID();
const extras=[{code:'child_seat',quantity:2},{code:'additional_driver',quantity:1},{code:'roof_box',quantity:1}];
const body=bookingRequest({query:query(3),offer,extras,partnerReference:ref,children:[{age_months:30},{age_months:84}],
  additionalDriver:{name:'Test Rider'},language:'pl',driver:{first_name:'Sandbox',last_name:'Example',
    email:'sandbox@example.invalid',phone:'+12025550142',date_of_birth:'1991-05-10',licence_first_issued_on:'2012-10-01'},
  acceptedTotal:supplierTotal(offer,extras)});
let submitted=false;
try {
  await assert.rejects(api.create({...body,total:body.total+1}),e=>e.status===409 && e.reason==='price_changed');
  submitted=true;
  const booking=(await api.create(body)).data;
  assert.equal(httpStatus,201);
  assert.equal(booking.status,'pending');
  assert.equal(booking.total,body.total);
  assert.equal(booking.additional_driver?.name,body.additional_driver.name);
  assert.equal(booking.children?.length,2);
  assert.equal((await api.create(body)).data.reference,booking.reference);
  assert.equal(httpStatus,200);
  assert.equal((await api.booking(ref)).data.reference,booking.reference);
  const next=query(4).return_at;
  const changed=(await api.change(ref,{return_at:next})).data;
  assert.equal(Date.parse(changed.return_at),Date.parse(next));
  assert.equal((await api.cancel(ref)).data.status,'cancelled');
  submitted=false;
  await assert.rejects(api.create(body),e=>e.status===409 && e.reason==='reference_used');
  let found=false;
  for await(const item of api.changes(checkpoint)) if(item.reference===booking.reference && item.status==='cancelled') found=true;
  assert.ok(found,'Cancelled sandbox booking expected in polling');
  console.log('Supplier sandbox API cycle passed. Office transitions and webhook delivery require a separate joint run.');
} finally {
  if(submitted) await api.cancel(ref).catch(e=>{if(e.status!==404) throw e;});
}
