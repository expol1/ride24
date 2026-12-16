import { EXTRA_NAMES, calculateBookingItems, cents, customerPricing } from './booking-items.mjs';

export class BookingOptionsError extends Error {
  constructor(code, pl, en, status = 409) { super(pl); this.code = code; this.en = en; this.status = status; }
}
export function quoteChanged() {
  return new BookingOptionsError('QUOTE_CHANGED', 'Cena lub dodatki uległy zmianie. Sprawdź podsumowanie i zaakceptuj je ponownie.', 'The price or extras changed. Review the summary and accept it again.');
}
export async function pricedExtrasEnabled(admin) {
  const {data,error} = await admin.from('booking_feature_flags').select('priced_extras_enabled').eq('id',true).single();
  // Missing configuration is a server failure, never permission to bypass fees.
  if (error || !data) throw new Error('PRICING_CONFIGURATION_UNAVAILABLE');
  return data.priced_extras_enabled === true;
}
export async function loadBookingOptions(admin, partnerId, pickupName, returnName) {
  const [locations,extras,timeFees,timeBlocks,conditional] = await Promise.all([
    admin.from('partner_locations').select('id,location_name,city,extra_fee,extra_fee_amount,return_fee_amount,free_from_rental_days').eq('partner_id',partnerId).eq('active',true).eq('is_api_managed',false),
    admin.from('partner_extras').select('id,code,name_en,name_pl,amount,billing,max_quantity,max_total_amount,active').eq('partner_id',partnerId).eq('active',true).order('id'),
    admin.from('partner_time_fees').select('id,location_id,applies_to,starts_at,ends_at,amount,once_per_booking,requires_approval,active').eq('partner_id',partnerId).eq('active',true).order('id'),
    admin.from('partner_time_blocks').select('id,location_id,applies_to,starts_at,ends_at,active').eq('partner_id',partnerId).eq('active',true).order('id'),
    admin.from('partner_conditional_fees').select('id,kind,location_id,city_scope,name_pl,name_en,amount,active').eq('partner_id',partnerId).eq('active',true).order('id'),
  ]);
  if (locations.error || extras.error || timeFees.error || timeBlocks.error || conditional.error) throw new Error('BOOKING_OPTIONS_UNAVAILABLE');
  const resolve = (name,kind) => {
    const matches=(locations.data || []).filter(x => x.location_name === name);
    if(matches.length !== 1) throw new BookingOptionsError('LOCATION_UNAVAILABLE','Wybrana lokalizacja nie jest dostępna. Wróć do wyszukiwarki.','This location is unavailable. Return to search.');
    const row=matches[0];
    return {id:row.id,name:row.location_name,city:row.city,free_from_rental_days:row.free_from_rental_days,amount:kind==='pickup' ? (row.extra_fee===true ? row.extra_fee_amount ?? 0 : 0) : row.return_fee_amount};
  };
  return {pickup:resolve(pickupName,'pickup'),dropoff:resolve(returnName,'return'),catalog:extras.data || [],timeRules:timeFees.data || [],timeBlocks:timeBlocks.data || [],conditionalFees:conditional.data || []};
}

export function validateDriverExtra(catalog, selections, hasAdditionalDriver) {
  if (!Array.isArray(selections)) throw quoteChanged();
  const driverExtras=catalog.filter(x=>x.active && x.code==='additional_driver');
  if(driverExtras.length > 1) throw new Error('AMBIGUOUS_DRIVER_EXTRA');
  const driverExtra=driverExtras[0];
  const selected=driverExtra && selections.filter(x=>x?.id===driverExtra.id);
  // Existing free-driver flow stays available if the partner has no driver product.
  if(driverExtra && (hasAdditionalDriver ? selected.length!==1 || selected[0].quantity!==1 : selected.length!==0)) {
    throw new BookingOptionsError('DRIVER_EXTRA_MISMATCH','Wybór dodatkowego kierowcy musi odpowiadać dodatkowi w podsumowaniu.','The additional driver must match the extra in your summary.',400);
  }
}

export async function priceFingerprint(snapshot, context) {
  const bytes=new TextEncoder().encode(JSON.stringify({snapshot,context}));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
}
export function pricingContext({userId,carId,startDate,endDate,pickupTime,returnTime,additionalDriverId},options) {
  return {userId,carId,startDate,endDate,pickupTime,returnTime,additionalDriverId:additionalDriverId || null,pickupId:options.pickup.id,returnId:options.dropoff.id};
}
export function publicCatalog(catalog, marginPercent) {
  return catalog.map(x=>{
    const names=Object.hasOwn(EXTRA_NAMES,x.code) ? EXTRA_NAMES[x.code] : {en:x.name_en,pl:x.name_pl || x.name_en};
    const net=cents(x.amount);
    return {id:x.id,code:x.code,name_pl:names.pl,name_en:names.en,billing:x.billing,max_quantity:x.max_quantity,unit_customer_cents:net+Math.round(net*marginPercent/100)};
  });
}
// Capped daily extras remain stored as daily rates, but the customer quote represents
// their *total* for this rental as a single-charge item. This lets existing web/Android
// clients use their normal checkbox, fingerprint and voucher without any client changes.
// Rows without max_total_amount (all existing extras) keep their original pricing.
export function cappedCatalogForQuote(catalog, days) {
  if (!Number.isSafeInteger(days) || days < 1 || days > 366 || !Array.isArray(catalog)) {
    throw new Error('INVALID_CAPPED_EXTRA_DURATION');
  }
  return catalog.map(extra => {
    if (extra.max_total_amount == null) return extra;
    if (extra.billing !== 'day' || extra.max_quantity !== 1) {
      throw new Error('INVALID_CAPPED_EXTRA');
    }
    const perDayCents = cents(extra.amount);
    const maxCents = cents(extra.max_total_amount);
    if (maxCents <= 0 || perDayCents <= 0) throw new Error('INVALID_CAPPED_EXTRA');
    const partnerTotalCents = Math.min(perDayCents * days, maxCents);
    return {
      ...extra,
      amount: (partnerTotalCents / 100).toFixed(2),
      billing: 'rental',
    };
  });
}

// Specific Mallorca agreement: one mandatory surcharge per rental when any verified
// driver is under 23. Keep other local/API partners and existing extras unchanged.
export const PACO_MALLORCA_PARTNER_ID = '13b036a3-76cb-4b7d-8e0d-681b4f25ec20';
const PACO_YOUNG_DRIVER_EXTRA_ID = 'eaa104bf-4c8d-48a0-a32a-dd5b6e68712b';

export function pacoYoungDriverPricingRequired(partnerId, driverAges) {
  if (partnerId !== PACO_MALLORCA_PARTNER_ID) return false;
  if (!Array.isArray(driverAges) || driverAges.length < 1 || driverAges.length > 2
      || driverAges.some(age => !Number.isInteger(age) || age < 19 || age > 120)) {
    throw new BookingOptionsError('DRIVER_AGE_NOT_ALLOWED','Sprawdź zapisany wiek kierowców.','Verify the saved driver ages.',400);
  }
  return driverAges.some(age => age < 23);
}

function pacoAutomaticYoungDriver({catalog,selections,partnerId,driverAges}) {
  if (partnerId !== PACO_MALLORCA_PARTNER_ID) return {selections,visibleCatalog:catalog};
  if (!Array.isArray(selections) || selections.length > 20) throw quoteChanged();
  const young = pacoYoungDriverPricingRequired(partnerId,driverAges);
  const fees = catalog.filter(x => x.id === PACO_YOUNG_DRIVER_EXTRA_ID && x.active === true);
  // A missing/incorrect surcharge is a configuration error, not permission to waive it.
  if (fees.length !== 1 || fees[0].code !== 'custom' || fees[0].billing !== 'rental'
      || fees[0].max_quantity !== 1 || cents(fees[0].amount) > 10000
      || cents(fees[0].amount) <= 0) {
    throw new BookingOptionsError('PACO_YOUNG_DRIVER_CONFIG','Nie można obliczyć dopłaty za młodego kierowcę. Skontaktuj się z Ride24.','The young-driver surcharge cannot be calculated. Contact Ride24.');
  }
  // Old clients may still send the former optional extra. Remove it before injecting
  // the server-selected item, so it can neither be omitted nor charged twice.
  const effective = selections.filter(x => x?.id !== PACO_YOUNG_DRIVER_EXTRA_ID);
  if (young) effective.push({id:PACO_YOUNG_DRIVER_EXTRA_ID,quantity:1});
  return {selections:effective,visibleCatalog:catalog.filter(x => x.id !== PACO_YOUNG_DRIVER_EXTRA_ID)};
}

export async function makeBookingQuote({options,selections,hasAdditionalDriver,context,partnerId,driverAges,...pricing}) {
  const quoteOptions={...options,catalog:cappedCatalogForQuote(options.catalog,pricing.days)};
  const mandatory = pacoAutomaticYoungDriver({catalog:quoteOptions.catalog,selections,partnerId,driverAges});
  validateDriverExtra(quoteOptions.catalog,mandatory.selections,hasAdditionalDriver);
  let snapshot;
  try { snapshot=calculateBookingItems({...pricing,...quoteOptions,selections:mandatory.selections,pickupTime:context.pickupTime,returnTime:context.returnTime}); }
  catch(error) {
    if(error instanceof BookingOptionsError) throw error;
    if(error?.message === 'PICKUP_UNAVAILABLE_TIME') throw new BookingOptionsError('PICKUP_UNAVAILABLE_TIME','Odbiór auta o wybranej godzinie nie jest dostępny w tej lokalizacji. Wybierz inną godzinę.','Pickup is unavailable at the selected time at this location. Choose a different time.');
    if(error?.message === 'RETURN_UNAVAILABLE_TIME') throw new BookingOptionsError('RETURN_UNAVAILABLE_TIME','Zwrot auta o wybranej godzinie nie jest dostępny w tej lokalizacji. Wybierz inną godzinę.','Return is unavailable at the selected time at this location. Choose a different time.');
    throw new BookingOptionsError('INVALID_BOOKING_OPTIONS','Wybrane dodatki lub cena nie są już dostępne. Odśwież podsumowanie.','Selected extras or prices are no longer available. Refresh the summary.',400);
  }
  return {snapshot,publicQuote:{enabled:true,pricing:customerPricing(snapshot),fingerprint:await priceFingerprint(snapshot,context),catalog:publicCatalog(mandatory.visibleCatalog,pricing.marginPercent)}};
}
export function assertAcceptedQuote(body, quote, options) {
  if(body.pricing_version!==2) {
    if(cents(options.pickup.amount)>0 || cents(options.dropoff.amount)>0 || (options.timeRules?.length || 0)>0 || (options.timeBlocks?.length || 0)>0 || (options.conditionalFees?.length || 0)>0 || (body.extras?.length || 0)>0) {
      throw new BookingOptionsError('PRICING_UPDATE_REQUIRED','Zaktualizuj aplikację lub dokończ rezerwację na ride24.pl, aby zobaczyć pełną cenę.','Update the app or book at ride24.pl to review the full price.');
    }
    return false;
  }
  if(typeof body.pricing_fingerprint!=='string' || body.pricing_fingerprint!==quote.fingerprint) throw quoteChanged();
  return true;
}
