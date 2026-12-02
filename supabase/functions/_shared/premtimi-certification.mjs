// Explicit, opt-in supplier certification. Only sandbox bookings for a fictional driver.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {premtimiSandbox,supplierTotal} from './premtimi-sandbox.mjs';
import {shopTime,bookingRequest} from './premtimi-catalog.mjs';

export async function certifyPremtimi(token,evidence = {requests:[],prices:[]}) {
  let httpStatus;
  const api=premtimiSandbox(token,async (...args)=>{
    const response=await fetch(...args);
    httpStatus=response.status;
    evidence.requests.push({method:args[1].method,path:args[0].pathname.split('/v1/')[1],status:httpStatus});
    return response;
  });
  const checkpoint=new Date().toISOString();
  const dateAfter=days=>new Date(Date.now()+days*86400000).toISOString().slice(0,10);
  assert.equal((await api.ping()).data.partner,'ride24');
  const place=(await api.locations()).data.find(row=>row.country==='XK' && row.airport);
  assert.ok(place,'XK airport required');
  const models=(await api.vehicles()).data;
  evidence.models=models.map(m=>({code:m.code,category:m.category}));
  const catalogue=(await api.extras()).data;
  evidence.catalogue=catalogue.extras;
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
    evidence.prices.push({days,total:offer.total,kasko:offer.breakdown.kasko,model:offer.model});
    assert.equal(offer.days,days);
    assert.equal(Math.round(offer.breakdown.kasko*100),days*(days<3?699:299));
  }
  const abroad=(await api.offers({...query(3),border:'schengen'})).data;
  const covered=abroad.offers.find(x=>x.model===offer.model && x.available);
  evidence.schengen=covered?.total;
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
    evidence.reference=booking.reference;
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
    evidence.cancelled=true;
    return evidence;
  } finally {
    if(submitted) await api.cancel(ref).catch(e=>{if(e.status!==404) throw e;});
  }
}

// Stable scenario references allow a supplier developer to work through office
// transitions. Re-running returns the original records, including terminal ones.
export async function officeScenarios(token) {
  const api=premtimiSandbox(token);
  const locations=(await api.locations()).data.filter(x=>x.country==='XK');
  const airport=locations.find(x=>x.airport);
  assert.ok(airport);
  const results=[];
  const daysFromNow=n=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
  let routes=null;
  for (const [index,scenario] of ['confirm','reject','expire'].entries()) {
    const ref='R24-SBX-CERT200-'+scenario;
    let booking;
    try { booking=(await api.booking(ref)).data; }
    catch(e) { if(e.status!==404) throw e; }
    if(!booking) {
      const offset=25+index*8;
      const query={pickup_location:airport.id,return_location:airport.id,
        pickup_at:shopTime(daysFromNow(offset),'10:00'),return_at:shopTime(daysFromNow(offset+2),'10:00'),border:'none'};
      const quoted=(await api.offers(query)).data;
      const offer=quoted.offers.find(x=>x.available);
      assert.ok(offer);
      const request=bookingRequest({query:{...query,border:quoted.border},offer,partnerReference:ref,
        driver:{first_name:'Ride',last_name:'Sandbox',email:'ride24-test@example.invalid',phone:'+12025550142',
          date_of_birth:'1991-05-10',licence_first_issued_on:'2012-10-01'},acceptedTotal:offer.total});
      booking=(await api.create(request)).data;
    }
    results.push({scenario,reference:booking.reference,status:booking.status,changed_at:booking.changed_at});
    if(index===0) {
      const other=locations.find(x=>x.id!==airport.id);
      if(other) {
        const query={pickup_location:airport.id,return_location:airport.id,
          pickup_at:shopTime(daysFromNow(60),'10:00'),return_at:shopTime(daysFromNow(63),'10:00'),border:'none'};
        const [same,different]=await Promise.all([api.offers(query),api.offers({...query,return_location:other.id})]);
        const a=same.data.offers.find(x=>x.available && different.data.offers.some(y=>y.model===x.model && y.available));
        const b=different.data.offers.find(x=>x.model===a?.model);
        if(a && b) routes={model:a.model,pickup:airport.name,return:other.name,sameTotal:a.total,
          otherTotal:b.total,sameBreakdown:a.breakdown,otherBreakdown:b.breakdown,offeredExtras:b.extras};
      }
    }
  }
  return {results,routes};
}
