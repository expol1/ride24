import {bookingRequest} from './premtimi-catalog.mjs';
import {premtimiSandbox,supplierTotal} from './premtimi-sandbox.mjs';

export const partnerId='510e5ce5-60e7-4c51-82d5-0308bcf9b446';
export function clientFor(credentials,token) {
  if(credentials?.partner_id!==partnerId ||
    credentials.api_url?.replace(/\/$/,'')!=='https://sandbox.rentacarpremtimi.com/api/partner/v1')
    throw Error('PREMTIMI_SANDBOX_REQUIRED');
  return premtimiSandbox(token);
}

export function buildAcceptedRequest(accepted,person,partnerReference,acceptedTotal) {
  const names=String(person.name??'').trim().split(/\s+/);
  if(names.length<2) throw Error('DRIVER_DETAILS_REQUIRED');
  return bookingRequest({...accepted,partnerReference,acceptedTotal,
    driver:{first_name:names.slice(0,-1).join(' '),last_name:names.at(-1),email:person.email,phone:person.phone,
      date_of_birth:person.birth,licence_first_issued_on:person.licence},
    additionalDriver:person.additional?{name:person.additional}:null});
}

export async function preparePremtimi(api,booking,q) {
  const accepted=q?.raw_response?.premtimi;
  const snapshot=q?.raw_response?.ride24_options?.snapshot;
  const cents=n=>Math.round(Number(n)*100);
  if(!accepted||!snapshot||booking.partner_id!==partnerId||q.partner_id!==partnerId||
    q.booking_id!==booking.id||q.id!==booking.api_quote_id||q.car_class_id!==booking.car_class_id||
    q.external_group_id!==accepted.offer.model||q.currency!=='EUR'||booking.partner_currency!=='EUR'||
    booking.partner_terms_snapshot!==booking.partners.rental_terms_url||
    booking.partner_rules_snapshot!==booking.partners.rental_rules_url||
    cents(booking.partner_net_price_snapshot)!==snapshot.partner_cents||
    cents(booking.online_payment_pln)!==snapshot.online_pln_cents||booking.cancelled_at)
    throw Error('ACCEPTED_QUOTE_MISMATCH');
  const fresh=(await api.offers(accepted.query)).data;
  const offer=fresh.offers.find(o=>o.model===accepted.offer.model && o.available);
  if(!offer || fresh.border!==accepted.query.border || offer.days!==accepted.offer.days ||
    cents(offer.total)!==cents(accepted.offer.total) ||
    cents(supplierTotal(offer,accepted.extras))!==snapshot.partner_cents) throw Error('PREMTIMI_PRICE_CHANGED');
  const request=buildAcceptedRequest({...accepted,offer},{name:booking.main_driver_name,email:booking.client_email,
    phone:booking.client_phone,birth:accepted.birth,licence:booking.main_driver_license_since,
    additional:booking.add_driver_name},'R24-SBX-'+booking.id,snapshot.partner_cents/100);
  if(!/@example\.invalid$/i.test(request.driver.email)) throw Error('PREMTIMI_SANDBOX_TEST_DRIVER_REQUIRED');
  return {provider:'premtimi_sandbox',ride24_booking_id:booking.id,request};
}

export function receipt(row,request) {
  const ref=row.reference;
  if(!ref || row.partner_reference!==request.partner_reference) throw Error('PREMTIMI_REFERENCE_MISMATCH');
  if(['cancelled','rejected','expired'].includes(row.status))
    return {reference:ref,status:'rejected',supplier_status:row.status,definitive_rejection:true};
  const expectedPaid=request.extras.filter(x=>x.code==='roof_box' && x.quantity);
  const compatible=row.model?.code===request.model && row.currency==='EUR' &&
    row.total===request.total && row.border===request.border &&
    row.pickup_location===request.pickup_location && row.return_location===request.return_location &&
    Date.parse(row.pickup_at)===Date.parse(request.pickup_at) && Date.parse(row.return_at)===Date.parse(request.return_at) &&
    (row.additional_driver?.name??null)===(request.additional_driver?.name??null) &&
    (row.extras?.length??0)===expectedPaid.length && expectedPaid.every(e=>row.extras.some(r=>r.code===e.code && r.quantity===e.quantity));
  // A pickup or completion first observed before the original confirmation
  // requires reconciliation before any delayed voucher or refund is issued.
  return {reference:ref,status:row.status,supplier_status:row.status,
    needs_manual_review:!compatible || !['pending','confirmed'].includes(row.status)};
}
