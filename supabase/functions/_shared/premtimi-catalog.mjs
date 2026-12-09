import { supplierTotal } from './premtimi-sandbox.mjs';
const classes = {economy:'A',compact:'B',standard:'C',suv:'D',luxury:'E',van:'F'};
const ride24Models = {
  'seat-ibiza-manual':'A','vw-polo-manual':'A','vw-polo-automatic':'A',
  'audi-a3-automatic':'B','seat-leon-automatic':'B','vw-golf-6-manual':'B','vw-golf-6-automatic':'B','vw-golf-7-manual':'B','vw-golf-7-automatic':'B','vw-golf-plus-automatic':'B',
  'skoda-octavia-automatic':'C','vw-jetta-automatic':'C','vw-passat-b7-automatic':'C','vw-passat-b8-automatic':'C',
  'vw-tiguan-automatic':'D','audi-a4-b8-automatic':'E','vw-touran-automatic':'F',
};
const ride24CategoryNames={A:'Economy',B:'Compact',C:'Midsize',D:'SUV',E:'Premium',F:'Van / Family'};
export function modelGroups(models, quote = null, environment = 'sandbox') {
  const offers = new Map(quote?.offers?.map(o => [o.model,o]));
  return models.flatMap(model => {
    const mapped = Object.hasOwn(ride24Models,model.code);
    const classCode = mapped ? ride24Models[model.code] : (Object.hasOwn(classes,model.category) ? classes[model.category] : null);
    if (!classCode || !model.code || !model.name) return [];
    const offer = offers.get(model.code);
    if (quote && (!offer?.available || offer.currency !== 'EUR' || !Number.isFinite(offer.total) ||
        offer.total <= 0 || !Number.isInteger(offer.days) || offer.days < 1)) return [];
    // Stock photos require adjacent credit. Until both clients render it,
    // use only supplier-owned pictures. Keep original credit in the catalogue.
    const image = model.photos?.find(p => p.credit === null && /^https:\/\//i.test(p.url))?.url ?? null;
    return [{external_id:model.code, class_code:classCode, example_model:model.name.replace(/\s+or similar$/i, '').trim(),
      transmission:{manual:'Manual',automatic:'Automatic'}[model.transmission] ?? null,
      fuel_type:model.fuel,seats:model.seats,image,deposit_amount:0,active:!(model.code==='vw-polo-automatic' && model.transmission!=='automatic'),currency:'EUR',
      features:{doors:model.doors, category_name:mapped ? ride24CategoryNames[classCode] : model.category,noCreditCard:true,noCardHold:true},
      public_price:offer ? offer.total / offer.days : 0,
      ...(offer ? {price_is_total:true,public_price_total:offer.total,provider_quote_data:{
        environment,model:model.code,days:offer.days,border:quote.border,total:offer.total,
        // The supplier prices place fees into total. The one-way extra is never offered.
        extras:(offer.extras ?? []).filter(e => e?.code !== 'return_to_a_different_location'),
        place_fees:Number.isFinite(offer.breakdown?.place_fees) ? offer.breakdown.place_fees : null
      }} : {})}];
  });
}

// Use the supplier catalogue, never the translated client label, to authorize a route.
// Airport <-> city/bus-station one-way stays closed until the partner confirms
// the agreed place fees are live in its sandbox (options.airportOneWay).
export function allowedPremtimiRoute(rows, pickupId, returnId, {airportOneWay = false} = {}) {
  const domestic = rows.filter(row => row.country === 'XK' && Number.isSafeInteger(row.id) && row.id > 0);
  const pickup = domestic.find(row => String(row.id) === String(pickupId));
  const dropoff = domestic.find(row => String(row.id) === String(returnId));
  if (!pickup || !dropoff) return false;
  if (pickup === dropoff) return true;
  const city = name => ['Pristina', 'Prishtina City'].includes(name);
  const cityPoint = row => row.airport === false && (city(row.name) || row.name === 'Prishtina Bus Station');
  if (pickup.airport === true || dropoff.airport === true)
    return airportOneWay && (pickup.airport === true ? cityPoint(dropoff) : cityPoint(pickup));
  if (pickup.airport !== false || dropoff.airport !== false) return false;
  return (city(pickup.name) && dropoff.name === 'Prishtina Bus Station') ||
    (city(dropoff.name) && pickup.name === 'Prishtina Bus Station');
}

export function domesticLocations(rows) {
  const names={
    'Prishtina International Airport':['Prishtina International Airport (PRN)','airport'],
    'Prishtina Airport':['Prishtina International Airport (PRN)','airport'],
    'Pristina':['Pristina City','city'],
    'Prishtina City':['Pristina City','city'],
    'Prishtina Bus Station':['Pristina Bus Station','office'],
  };
  return rows.filter(row=>row.country === 'XK' && Number.isSafeInteger(row.id) && row.id>0 && Object.hasOwn(names,row.name) && (row.airport===true)===(names[row.name][1]==='airport'))
    .map(row=>({external_id:String(row.id),country:'Kosovo',city:'Pristina',region:'Pristina',
      location_name:names[row.name][0],display_name:names[row.name][0],type:names[row.name][1],active:true,
      // Place fees are already in the supplier quote.
      extra_fee:false,extra_fee_amount:0,return_fee_amount:0}));
}

// Resolve a local shop clock to an instant. Ambiguous/nonexistent local times
// need an explicit offset instead of guessing across the DST transition.
export function shopTime(date,time) {
  const local = date+'T'+String(time ?? '').slice(0,5)+':00';
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:00$/.test(local)) throw Error('INVALID_SHOP_TIME');
  const clock = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Belgrade',year:'numeric',month:'2-digit',
    day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  const matches = ['+01:00','+02:00'].map(offset=>local+offset).filter(value=>{
    const ms=Date.parse(value);
    return Number.isFinite(ms) && clock.format(ms).replace(' ','T') === local;
  });
  if(matches.length!==1) throw Error('AMBIGUOUS_OR_INVALID_SHOP_TIME');
  return matches[0];
}

export function bookingRequest({query, offer, partnerReference, driver, extras = [],children = [],
  additionalDriver = null,language = 'en',acceptedTotal}) {
  const shopDate = query.pickup_at.slice(0,10);
  function validDate(date) {
    return typeof date === 'string' && /^\d{4}-\d\d-\d\d$/.test(date) &&
      Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0,10) === date;
  }
  function years(date) {
    if (!validDate(date) || !validDate(shopDate)) throw Error('INVALID_DRIVER_DATE');
    return Number(shopDate.slice(0,4)) - Number(date.slice(0,4)) - Number(shopDate.slice(5) < date.slice(5));
  }
  function checkAge(date) {
    const age=years(date);
    if (age<18 || age>67) throw Error('DRIVER_AGE_OUT_OF_RANGE');
  }
  checkAge(driver.date_of_birth);
  if (driver.licence_first_issued_on && years(driver.licence_first_issued_on)<1) throw Error('LICENCE_TOO_RECENT');
  if (![driver.first_name,driver.last_name,driver.email].every(x=>typeof x==='string' && x.trim()) ||
      !/^\+[1-9]\d{6,14}$/.test(String(driver.phone).replace(/[ ()-]/g,''))) throw Error('DRIVER_DETAILS_REQUIRED');
  const seats=extras.find(e=>e.code==='child_seat')?.quantity ?? 0;
  if (!Array.isArray(children) || (children.length && children.length!==seats)) throw Error('CHILD_SEAT_COUNT');
  const second=extras.find(e=>e.code==='additional_driver')?.quantity ?? 0;
  if (!!second !== !!additionalDriver || (second && !additionalDriver.name?.trim())) throw Error('ADDITIONAL_DRIVER_REQUIRED');
  if (additionalDriver?.date_of_birth) checkAge(additionalDriver.date_of_birth);
  const total=supplierTotal(offer,extras);
  if (total!==acceptedTotal) throw Error('PRICE_ACCEPTANCE_REQUIRED');
  return {pickup_at:query.pickup_at,return_at:query.return_at,pickup_location:query.pickup_location,
    return_location:query.return_location,border:query.border,model:offer.model,partner_reference:partnerReference,
    driver:{first_name:driver.first_name,last_name:driver.last_name,email:driver.email,phone:driver.phone,
      date_of_birth:driver.date_of_birth,licence_first_issued_on:driver.licence_first_issued_on},
    extras:extras.map(({code,quantity})=>({code,quantity})),
    children:children.map(({age_months,weight_kg})=>({age_months,weight_kg})),
    additional_driver:additionalDriver?{name:additionalDriver.name,date_of_birth:additionalDriver.date_of_birth}:null,
    language,total};
}

// Agreed place fees (partner, 8 Dec 2026). Ride24 never adds these: the
// supplier includes them in total and breakdown.place_fees. Used only to
// verify supplier quotes in certification and tests.
export function expectedPlaceFees(pickup, dropoff, days) {
  if (!Number.isInteger(days) || days < 1) throw Error('INVALID_DAYS');
  if (days >= 5) return 0;
  // The new same-airport waiver is audit-only; customer prices remain supplier-authoritative.
  if (days >= 2 && pickup?.airport === true && dropoff?.airport === true && pickup.id != null && pickup.id === dropoff.id) return 0;
  return (pickup?.airport === true ? 10 : 0) + (dropoff?.airport === true ? 10 : 0);
}

// Read-only certification of every available model for a route and duration.
export function auditPlaceFees(offers, pickup, dropoff, days) {
  const expected = expectedPlaceFees(pickup, dropoff, days);
  const available = offers.filter(offer => offer.available === true);
  const findings = available.map(offer => {
    const parts = offer.breakdown ?? {};
    const amounts = [parts.rental, parts.kasko, parts.place_fees, parts.border_fee];
    const validAmounts = amounts.every(n => Number.isFinite(n) && n >= 0);
    const totalMatches = validAmounts && Number.isFinite(offer.total) &&
      amounts.reduce((sum,n) => sum + Math.round(n * 100), 0) === Math.round(offer.total * 100);
    const oneWayExtraOffered = offer.extras?.some(extra => extra.code === 'return_to_a_different_location');
    return {model:offer.model, total:offer.total, place_fees:parts.place_fees, oneWayExtraOffered,
      pass:offer.days === days && offer.currency === 'EUR' && parts.place_fees === expected &&
        totalMatches && Array.isArray(offer.extras) && !oneWayExtraOffered};
  });
  return {days,pickup:pickup.name,dropoff:dropoff.name,expected,offers:findings,
    pass:findings.length > 0 && findings.every(finding => finding.pass)};
}
