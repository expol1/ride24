// The same server-created api_quotes v2 snapshot/binding used by existing API
// partners. Only the supplier-specific quote and catalog mapping differ.
import { BookingOptionsError, priceFingerprint, quoteChanged } from "./booking-options.mjs";
import { assertApiQuoteContext } from "./api-quote-contract.mjs";
import { customerPricing } from "./booking-items.mjs";
import { providerPricingSnapshot } from "./provider-services.mjs";
import { exchangeRate } from "./booking-exchange-rate.ts";
import { loadPartnerCredentials } from "./partner-api.ts";
import { gcSandboxCredentialAllowed } from "./gocars-environment.mjs";
import { gocarsRequote,gocarsQuotedCatalog } from "./gocars-adapter.ts";

export async function makeGoCarsBookingOptions(admin:any,user:any,car:any,body:any,ages:number[]) {
  const c=await loadPartnerCredentials(admin,car.partner_id);
  if(!gcSandboxCredentialAllowed(c,(k:string)=>Deno.env.get(k))
     ||!String(user.email||"").endsWith("@example.com"))throw new BookingOptionsError("GOCARS_NOT_CERTIFIED",
       "Oferty GoCars nie są jeszcze dostępne.","GoCars offers are not yet available.",409);
  if(!Array.isArray(ages)||ages.length!==(body.additional_driver_id?2:1)||ages.some(a=>!Number.isInteger(a)||a<25||a>78))throw quoteChanged();
  const {data:q,error}=await admin.from("api_quotes").select("*").eq("id",body.api_quote_id)
    .eq("partner_id",car.partner_id).eq("car_class_id",car.id).eq("start_date",body.start_date).eq("end_date",body.end_date)
    .is("used_at",null).is("booking_id",null).gt("expires_at",new Date().toISOString()).maybeSingle();
  if(error||!q||q.currency!=="EUR"||Number(q.partner_discount_percent)!==0)throw quoteChanged();
  assertApiQuoteContext(q.raw_response,body);
  const old=q.raw_response?.provider_quote_data;
  if(!old||String(old.type_id)+":"+String(old.model_id)!==q.external_group_id)throw quoteChanged();
  const context={pickup_location_id:String(q.pickup_location_external_id),dropoff_location_id:String(q.dropoff_location_external_id),
    pickup_date:q.start_date,return_date:q.end_date,pickup_time:body.pickup_time,return_time:body.return_time,currency:"EUR"};
  const selections=body.extras??[];
  const result=await gocarsRequote(c,context,q.external_group_id,ages[0],selections,Boolean(body.additional_driver_id));
  const pricing=result.offer.provider_quote_data;
  // No silent date/location/model or underlying rental/insurance change.
  // Age and optional additions are explicitly repriced in the existing modal.
  for(const key of ["from","to","pickup_id","return_id","type_id","model_id"])if(old[key]!==pricing[key])throw quoteChanged();
  for(const key of ["car_rental_fee","location_fee","out_of_hours_fee","insurance"])
    if(Math.round(old.fees[key]*100)!==Math.round(pricing.fees[key]*100))throw quoteChanged();
  const {data:loyalty,error:le}=await admin.rpc("calculate_loyalty_discount",{p_user_id:user.id});
  if(le)throw Error("PRICING_UNAVAILABLE");
  const discount=Math.max(0,Math.min(20,Number(Array.isArray(loyalty)?loyalty[0]:loyalty)||0));
  const days=Number(result.quote.real_rental_days);
  const snapshot=providerPricingSnapshot(result.calculated,{marginPercent:Number(q.platform_margin_percent),loyaltyPercent:discount,exchangeRate:await exchangeRate("EUR"),days});
  const binding={user_id:user.id,driver_id:body.driver_id||null,additional_driver_id:body.additional_driver_id||null,ages,selections};
  const fingerprint=await priceFingerprint(snapshot,binding);
  // Cache only catalogue metadata within an existing server quote. Never use
  // a cached quote as evidence of stock or current total.
  const key=JSON.stringify([pricing.from,pricing.to,pricing.type_id,pricing.age_group_id]);
  let catalog=q.raw_response?.gocars_catalog?.key===key?q.raw_response.gocars_catalog.items:null;
  if(!Array.isArray(catalog))catalog=await gocarsQuotedCatalog(c,pricing,result.reviewed,result.catalog,Number(q.platform_margin_percent));
  const {id,created_at,used_at,booking_id,...base}=q;
  const {data:saved,error:saveError}=await admin.from("api_quotes").insert({...base,
    partner_net_total:snapshot.partner_cents/100,commission_total:snapshot.commission_cents/100,
    final_total:snapshot.gross_cents/100,public_price_per_day:snapshot.partner_cents/100/days,
    raw_response:{...q.raw_response,provider_quote_data:pricing,gocars_catalog:{key,items:catalog},
      ride24_options:{binding,fingerprint,snapshot}}
  }).select("id").single();
  if(saveError||!saved?.id)throw Error("PRICING_UNAVAILABLE");
  return {enabled:true,api_quote_id:saved.id,pricing:customerPricing(snapshot),catalog,fingerprint};
}
