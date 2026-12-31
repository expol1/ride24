// Provider callbacks for Ride24's durable shared Stripe-first workflow;
// sandbox only until independent E2E and tenant certification are passed.
import { gcSandboxCredentialAllowed, gcSandboxCheckoutEnabled, gcLiveEntryEnabled, gcLiveBindingAllowed, gcCheckoutAllowed, gcPreparedEnvironment } from "./gocars-environment.mjs";
import { gocarsRequote,gocarsCreate,gocarsCancel } from "./gocars-adapter.ts";
import { makeGoCarsRead } from "./gocars-read.ts";
import { gcReceipt,gcReservationRequest } from "./gocars-contract.mjs";
import { providerPricingSnapshot } from "./provider-services.mjs";
import { arventLicenseYears } from "./arvent-driver-eligibility.mjs";
import { DefiniteApiFailure } from "./api-payment-flow.mjs";
const env=(k:string)=>Deno.env.get(k);
const fail=(code:string):never=>{throw new DefiniteApiFailure("GOCARS_"+code);};
const cents=(v:any)=>Number.isFinite(Number(v))&&v!=null?Math.round(Number(v)*100):NaN;
const stable=(v:any):string=>JSON.stringify(v==null?null:Array.isArray(v)?v.map(x=>JSON.parse(stable(x))):typeof v==="object"?Object.fromEntries(Object.keys(v).sort().map(k=>[k,JSON.parse(stable(v[k]))])):v);
export function gocarsPaymentApproved(){return gcSandboxCheckoutEnabled(env)||gcLiveEntryEnabled(env);}
export async function revalidatePaidGoCars(c:any,b:any,q:any){
  if(!gcCheckoutAllowed(c,env,b.client_email))fail("NOT_APPROVED");
  if(b.cancelled_at||!["pending","awaiting_payment"].includes(b.status))fail("BOOKING_NOT_PAYABLE");
  const o=q?.raw_response?.ride24_options,old=q?.raw_response?.provider_quote_data,s=o?.snapshot,bind=o?.binding;
  if(!q||!s||!bind||!old||q.id!==b.api_quote_id||q.booking_id!==b.id||q.partner_id!==b.partner_id||q.car_class_id!==b.car_class_id
     ||q.start_date!==b.start_date||q.end_date!==b.end_date||q.currency!=="EUR"||b.partner_currency!=="EUR"||Number(q.partner_discount_percent)!==0
     ||cents(b.partner_net_price_snapshot)!==s.partner_cents||cents(b.final_price_snapshot)!==s.gross_cents
     ||cents(b.online_payment_pln)!==s.online_pln_cents||cents(q.partner_net_total)!==s.partner_cents
     ||cents(q.final_total)!==s.gross_cents||cents(b.pickup_payment_partner_currency)!==s.partner_cents
     ||bind.user_id!==b.client_id||bind.driver_id!==(b.driver_id||null)||bind.additional_driver_id!==(b.additional_driver_id||null)
     ||!Array.isArray(bind.selections))fail("ACCEPTED_QUOTE_MISMATCH");
  if(!b.partner_terms_snapshot||!b.partner_rules_snapshot||b.partners.rental_terms_url!==b.partner_terms_snapshot||b.partners.rental_rules_url!==b.partner_rules_snapshot)fail("PARTNER_DOCUMENTS_CHANGED");
  const ages=[Number(b.main_driver_age),...(b.additional_driver_id?[Number(b.add_driver_age)]:[])];
  if(ages.some(a=>!Number.isInteger(a)||a<25||a>78)||stable(ages)!==stable(bind.ages))fail("DRIVER_AGE_CHANGED");
  if((arventLicenseYears(b.main_driver_license_since,b.start_date)??0)<1||
    (b.additional_driver_id&&(arventLicenseYears(b.additional_driver_license_since,b.start_date)??0)<1))fail("LICENCE_TENURE");
  const input={pickup_location_id:String(q.pickup_location_external_id),dropoff_location_id:String(q.dropoff_location_external_id),
    pickup_date:b.start_date,return_date:b.end_date,pickup_time:b.pickup_time,return_time:b.return_time,currency:"EUR"};
  let fresh;
  try {fresh=await gocarsRequote(c,input,q.external_group_id,ages[0],bind.selections,Boolean(b.additional_driver_id));}
  catch(e) {if(e instanceof Error&&["GOCARS_PROVIDER_UNAVAILABLE","GOCARS_GROUP_NOT_APPROVED","GOCARS_MINIMUM_RENTAL_NOT_MET","GOCARS_DRIVER_AGE_NOT_ALLOWED","GOCARS_INSURANCE_UNVERIFIED","GOCARS_INSURANCE_PREAUTH_UNVERIFIED","GOCARS_EXTRAS_INVALID"].includes(e.message))fail("TERMS_OR_AVAILABILITY_CHANGED");throw e;}
  const snap=providerPricingSnapshot(fresh.calculated,{marginPercent:Number(q.platform_margin_percent),loyaltyPercent:Number(b.loyalty_discount_percent)||0,exchangeRate:Number(s.exchange_rate),days:Number(fresh.quote.real_rental_days)});
  if(stable(snap)!==stable(s)||stable(fresh.offer.provider_quote_data)!==stable(old))fail("PRICE_OR_TERMS_CHANGED");
  const name=String(b.main_driver_name||"").trim().split(/\s+/);
  if(name.length<2||!b.client_phone)fail("CUSTOMER_FIELDS_REQUIRED");
  const p={provider:"gocars",environment:gcPreparedEnvironment(c,env),tenant_host:new URL(c.api_url).hostname,partner_id:c.partner_id,ride24_booking_id:b.id,offer:fresh.offer,
    customer:{first_name:name[0],last_name:name.slice(1).join(" "),email:b.client_email,phone:b.client_phone}};
  // Validate request before the workflow atomically claims dispatch.
  gcReservationRequest(p,c.gocars_config);
  return p;
}
function exact(c:any,p:any) {
  const sandbox=p?.environment==="sandbox"&&gcSandboxCredentialAllowed(c,env);
  const live=p?.environment==="live"&&gcLiveBindingAllowed(c,env);
  if((!sandbox&&!live)||p?.provider!=="gocars"||p?.tenant_host!==new URL(c.api_url).hostname||p?.partner_id!==c.partner_id)fail("ENVIRONMENT_MISMATCH");
}
function accepted(r:any){return ["rejected","cancelled"].includes(r.status)?{...r,status:"rejected",definitive_rejection:true}:r;}
export async function createPaidGoCars(c:any,p:any) {
  exact(c,p);
  if(!gcCheckoutAllowed(c,env,p.customer?.email))fail("SALES_CLOSED_BEFORE_POST");
  // An HTTP 409 can also be an idempotency request in progress; never refund or
  // re-POST merely because of a status code. Shared workflow marks uncertainty.
  return accepted(await gocarsCreate(c,p));
}
export async function readPaidGoCarsStatus(c:any,ref:string,p:any) {
  exact(c,p);
  return accepted(gcReceipt(await makeGoCarsRead(c).reservation(ref),ref,p));
}
export async function cancelPaidGoCars(c:any,ref:string,p:any) {
  exact(c,p);
  const before=gcReceipt(await makeGoCarsRead(c).reservation(ref),ref,p);
  if(before.status==="cancelled"||before.status==="rejected")return {...before,status:"cancelled"};
  return gocarsCancel(c,ref,{...p,created_reference:ref});
}
