import { type ApiLocation, type ApiVehicleGroup, type PartnerApiCredentials } from "./partner-api.ts";
import { makeGoCarsRead } from "./gocars-read.ts";
import { rentalDuration, meetsMinimumRental } from "./rental-duration.ts";
import { gcCatalogProposal, GC_CORFU_GEOGRAPHY } from "./gocars-normalization.mjs";
import { gcSandboxCredentialAllowed, gcLiveCredentialAllowed, gcLiveBindingAllowed } from "./gocars-environment.mjs";
import { gcPricingModel, gcCatalogFromQuotes } from "./gocars-pricing.mjs";
import { gcCatalogGroup, gcLocation, gcGroupId, gcSearchParams, gcQuoteParams, gcPricedGroup, gcAgeGroup, gcApprovedMinimumDays, gcInsuranceIds, gcSelectedExtras, gcReceipt, gcReservationRequest } from "./gocars-contract.mjs";

type Search = {pickup_location_id:string;dropoff_location_id:string;pickup_date:string;return_date:string;pickup_time?:string|null;return_time?:string|null;currency?:string|null};
type Config = Record<string,any>;
const config = (c:PartnerApiCredentials):Config => {
  const x = c.gocars_config as Config | undefined;
  if (!x || x.reviewed !== true || x.host !== new URL(c.api_url).hostname || x.currency !== "EUR")
    throw new Error("GOCARS_TENANT_MAPPING_REQUIRED");
  return x;
};
function at(list:any, key:string) { if(!Array.isArray(list)) throw new Error("GOCARS_MAPPING_REQUIRED"); return list.find(x=>x.external_id===key); }
const modelId=(x:any)=>gcGroupId(x.type_id,x.id);
// The supplier sandbox returned a valid two-day quote for a documented three-day
// Cabrio minimum; never depend on the upstream quote to enforce reviewed terms.
// Use Ride24's existing full-day minimum rental rule, not a new billing model.
function minimumAllowed(input:Search,reviewed:any):boolean {
  const minimum=gcApprovedMinimumDays(reviewed);
  if(minimum===null)return false;
  return meetsMinimumRental(rentalDuration(input.pickup_date,input.return_date,input.pickup_time||"",input.return_time||""),minimum);
}
const mappedGroup=(row:any,x:Config,type:any=null,detail:any=null)=>gcCatalogGroup(row,at(x.models,modelId(row)),type,detail);
export function gocarsLiveSalesAllowed(_c:PartnerApiCredentials):boolean {
  return gcLiveCredentialAllowed(_c,(k:string)=>Deno.env.get(k));
}
export async function gocarsTestConnection(c:PartnerApiCredentials) {
  const api=makeGoCarsRead(c);
  await api.locations();
}
export async function gocarsLocations(c:PartnerApiCredentials):Promise<ApiLocation[]> {
  const x=config(c);
  const api=makeGoCarsRead(c);
  const result=(await api.locations()).map((r:any)=>gcLocation(r,at(x.locations,String(r.id)))).filter(Boolean);
  if(!result.length)throw Error("GOCARS_NO_REVIEWED_LOCATIONS");
  return result as ApiLocation[];
}
export async function gocarsDiscoverCatalog(c:PartnerApiCredentials) {
  const x=c.gocars_config as Config|undefined;
  const api=makeGoCarsRead(c);
  const [locations,types,models]=await Promise.all([api.locations(),api.types(),api.models()]);
  const host=new URL(c.api_url).hostname;
  const geography=x?.geography??(host==="autorentcorfu.gocars.gr" || (host==="sandbox.gocars.gr"&&c.partner_id==="8e592b77-ea6b-4bcc-b068-32ebf759acce")?GC_CORFU_GEOGRAPHY:null);
  // Only for configuration/sync; never one details request per search result.
  const details:Record<string,unknown>={};
  for(const m of models)details[String(m.id)]=await api.modelDetails(Number(m.id));
  return gcCatalogProposal(locations,types,models,details,geography);
}
export async function gocarsGroups(c:PartnerApiCredentials):Promise<ApiVehicleGroup[]> {
  const x=config(c);
  const api=makeGoCarsRead(c);
  const [models,types]=await Promise.all([api.models(),api.types()]);
  const groups:NonNullable<ReturnType<typeof gcCatalogGroup>>[]=[];
  for(const r of models) {
    if(!at(x.models,modelId(r))?.approved)continue;
    const type=types.find((t:any)=>String(t.id)===String(r.type_id));
    if(!type)throw Error("GOCARS_TYPE_MISSING");
    const detail=await api.modelDetails(Number(r.id));
    const group=mappedGroup(r,x,type,detail);
    if(group)groups.push(group);
  }
  if(!groups.length)throw Error("GOCARS_NO_REVIEWED_MODELS");
  return groups as ApiVehicleGroup[];
}
export async function gocarsSearch(c:PartnerApiCredentials,input:Search):Promise<ApiVehicleGroup[]> {
  if(!gcSandboxCredentialAllowed(c,(k:string)=>Deno.env.get(k)) && !gocarsLiveSalesAllowed(c))return [];
  return await gocarsReadOffers(c,input);
}
// Used by controlled integration tests; not a public-search bypass.
export async function gocarsReadOffers(c:PartnerApiCredentials,input:Search,age?:number):Promise<ApiVehicleGroup[]> {
  const x=config(c), api=makeGoCarsRead(c);
  if(input.currency && input.currency!=="EUR")throw Error("GOCARS_CURRENCY_INVALID");
  if(!at(x.locations,input.pickup_location_id)?.approved||!at(x.locations,input.dropoff_location_id)?.approved)return [];
  const ageId=gcAgeGroup(await api.ageGroups(),age??x.preview_driver_age,x);
  const search=gcSearchParams(input,ageId);
  const available=await api.available(search);
  const [models,types]=await Promise.all([api.models(),api.types()]);
  const result:ApiVehicleGroup[]=[];
  // GoCars documents quote prices by type. Only reuse a quote for the same
  // type, dates, locations, age and exact insurance selection.
  const quoted=new Map<string,any>();
  const insurances=new Map<number,any>();
  for(const a of available as any[]) {
    const key=gcGroupId(a.type_id,a.model_id), r=models.find((m:any)=>modelId(m)===key);
    if(!r||!Number.isSafeInteger(a.available_vehicles)||a.available_vehicles<1)continue;
    const type=types.find((t:any)=>String(t.id)===String(a.type_id));
    if(!type)continue;
    const group=mappedGroup({...r,image_url:a.image_url||r.image_url},x,type), reviewed=at(x.models,key);
    if(!group||!reviewed||!minimumAllowed(input,reviewed))continue;
    const typeId=Number(a.type_id);
    if(!insurances.has(typeId))insurances.set(typeId,await api.typeInsurances(typeId));
    const extras=gcInsuranceIds(insurances.get(typeId),reviewed,age??x.preview_driver_age);
    const cacheKey=JSON.stringify([typeId,extras]);
    if(!quoted.has(cacheKey))quoted.set(cacheKey,await api.quote(gcQuoteParams(search,typeId,a.model_id,extras)));
    const offer=gcPricedGroup(group,a,quoted.get(cacheKey),search,reviewed,extras);
    gcPricingModel(quoted.get(cacheKey),reviewed);
    result.push({...offer,features:{...offer.features,minimum_driver_age:x.minimum_age,max_driver_age:x.maximum_age,min_license_years:x.min_license_years},driver_included:false} as ApiVehicleGroup);
  }
  return result;
}
export async function gocarsRequote(c:PartnerApiCredentials,input:Search,groupId:string,age:number,selected:any[],additionalDriver:boolean) {
  const x=config(c), api=makeGoCarsRead(c), reviewed=at(x.models,groupId);
  if(!reviewed?.approved)throw Error("GOCARS_GROUP_NOT_APPROVED");
  if(!minimumAllowed(input,reviewed))throw Error("GOCARS_MINIMUM_RENTAL_NOT_MET");
  const ageId=gcAgeGroup(await api.ageGroups(),age,x);
  const search=gcSearchParams(input,ageId);
  const [typeId,modelId]=groupId.split(":").map(Number);
  const a=(await api.available({...search,type_id:typeId})).find((r:any)=>gcGroupId(r.type_id,r.model_id)===groupId);
  if(!a)throw Error("GOCARS_PROVIDER_UNAVAILABLE");
  const [models,types]=await Promise.all([api.models(),api.types()]);
  const row=models.find((r:any)=>gcGroupId(r.type_id,r.id)===groupId);
  const type=types.find((r:any)=>Number(r.id)===typeId);
  if(!row||!type)throw Error("GOCARS_GROUP_NOT_FOUND");
  const mandatory=gcInsuranceIds(await api.typeInsurances(typeId),reviewed,age);
  const catalog=await api.typeExtras(typeId);
  const extras=gcSelectedExtras(catalog,reviewed,selected,additionalDriver,mandatory);
  const quote:any=await api.quote(gcQuoteParams(search,typeId,modelId,extras));
  const group=gcCatalogGroup({...row,image_url:a.image_url||row.image_url},reviewed,type);
  if(!group)throw Error("GOCARS_GROUP_NOT_APPROVED");
  return {offer:gcPricedGroup(group,a,quote,search,reviewed,extras),quote,catalog,reviewed,calculated:gcPricingModel(quote,reviewed)};
}
export async function gocarsQuotedCatalog(c:PartnerApiCredentials,quoteData:any,reviewed:any,catalog:any[],margin:number) {
  const api=makeGoCarsRead(c);
  const {from,to,type_id,age_group_id}=quoteData;
  const quotes:unknown[]=[];
  for (const r of catalog) {
    if(!reviewed.extras?.some((x:any)=>Number(x.id)===Number(r.id)&&x.approved===true&&x.code!=="additional_driver"))continue;
    quotes.push(await api.extraQuote(Number(r.id),{from,to,type_id,age_group_id,qty:1}));
  }
  return gcCatalogFromQuotes(catalog,reviewed,quotes,margin);
}
export async function gocarsStatus(c:PartnerApiCredentials,reference:string) {
  return await makeGoCarsRead(c).status(reference);
}
// Actual POST never goes through the generic pre-payment booking creation path.
// Live is gated by certification and an independently bound tenant; tests use
// an explicitly enabled isolated sandbox with fictional customer data.
export async function gocarsCreate(c:PartnerApiCredentials,prepared:any) {
  const api=makeGoCarsRead(c);
  const env=(k:string)=>Deno.env.get(k);
  const sandbox=gcSandboxCredentialAllowed(c,env)&&prepared.environment==="sandbox";
  const live=gcLiveCredentialAllowed(c,env)&&prepared.environment==="live";
  if((!sandbox&&!live)||prepared.tenant_host!==new URL(c.api_url).hostname||prepared.partner_id!==c.partner_id)throw Error("GOCARS_WRITE_BLOCKED");
  if((await api.availabilityMode() as any)?.value!=="model_based")throw Error("GOCARS_MODEL_MODE_REQUIRED");
  const request=gcReservationRequest(prepared,config(c));
  if(sandbox&&!String(prepared.customer?.email).endsWith("@example.com"))throw Error("GOCARS_TEST_CUSTOMER_REQUIRED");
  const reply:any=await api.create(request);
  if(reply?.status!=="OK"||!reply.id)throw Error("GOCARS_CREATE_RECEIPT_UNKNOWN");
  const ref=String(reply.id);
  if(!/^[1-9]\d*$/.test(ref))throw Error("GOCARS_CREATE_RECEIPT_UNKNOWN");
  try {return gcReceipt(await api.reservation(ref),ref,prepared);}
  catch {return {reference:ref,booking_reference:ref,status:"pending",needs_manual_review:true};}
}
export async function gocarsCancel(c:PartnerApiCredentials,reference:string,prepared:any) {
  // Protect fixture reservations in SANDBOX only; same numeric IDs can be
  // legitimate independent reservations in the LIVE tenant.
  const env=(k:string)=>Deno.env.get(k);
  const sandbox=gcSandboxCredentialAllowed(c,env)&&prepared.environment==="sandbox";
  const live=gcLiveBindingAllowed(c,env)&&prepared.environment==="live"&&env("GOCARS_LIVE_CANCELLATION_ALLOWED")==="true";
  if((!sandbox&&!live)||prepared.tenant_host!==new URL(c.api_url).hostname||prepared.partner_id!==c.partner_id
     || (sandbox&&["1","15","16","17","18"].includes(reference)) || String(prepared?.created_reference)!==reference)
    throw Error("GOCARS_CANCELLATION_BLOCKED");
  const api=makeGoCarsRead(c);
  gcReceipt(await api.reservation(reference),reference,prepared);
  await api.cancel(reference);
  const result=gcReceipt(await api.reservation(reference),reference,prepared);
  if(result.status!=="cancelled")throw Error("GOCARS_CANCELLATION_UNCONFIRMED");
  return result;
}
