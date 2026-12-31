import { type ApiLocation, type ApiVehicleGroup, type PartnerApiCredentials } from "./partner-api.ts";
import { makeGoCarsRead } from "./gocars-read.ts";
import { gcSandboxCredentialAllowed } from "./gocars-environment.mjs";
import { gcPricingModel, gcCatalogFromQuotes } from "./gocars-pricing.mjs";
import { gcCatalogGroup, gcLocation, gcGroupId, gcSearchParams, gcQuoteParams, gcPricedGroup, gcAgeGroup, gcInsuranceIds, gcSelectedExtras, gcReceipt, gcReservationRequest } from "./gocars-contract.mjs";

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
const mappedGroup=(row:any,x:Config)=>gcCatalogGroup(row,at(x.models,modelId(row)));
export function gocarsLiveSalesAllowed(_c:PartnerApiCredentials):boolean {
  // Deliberately disabled until sandbox booking, pricing, Stripe, rate-limit and
  // tenant certification are actually verified. A configuration flag alone is insufficient.
  return false;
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
export async function gocarsGroups(c:PartnerApiCredentials):Promise<ApiVehicleGroup[]> {
  const x=config(c);
  const api=makeGoCarsRead(c);
  const groups=(await api.models()).map((r:any)=>mappedGroup(r,x)).filter(Boolean);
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
  const models=await api.models();
  const result:ApiVehicleGroup[]=[];
  // GoCars documents quote prices by type. Only reuse a quote for the same
  // type, dates, locations, age and exact insurance selection.
  const quoted=new Map<string,any>();
  const insurances=new Map<number,any>();
  for(const a of available as any[]) {
    const key=gcGroupId(a.type_id,a.model_id), r=models.find((m:any)=>modelId(m)===key);
    if(!r||!Number.isSafeInteger(a.available_vehicles)||a.available_vehicles<1)continue;
    const group=mappedGroup(r,x), reviewed=at(x.models,key);
    if(!group||!reviewed)continue;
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
  const ageId=gcAgeGroup(await api.ageGroups(),age,x);
  const search=gcSearchParams(input,ageId);
  const [typeId,modelId]=groupId.split(":").map(Number);
  const a=(await api.available({...search,type_id:typeId})).find((r:any)=>gcGroupId(r.type_id,r.model_id)===groupId);
  if(!a)throw Error("GOCARS_PROVIDER_UNAVAILABLE");
  const row=(await api.models()).find((r:any)=>gcGroupId(r.type_id,r.id)===groupId);
  if(!row)throw Error("GOCARS_GROUP_NOT_FOUND");
  const mandatory=gcInsuranceIds(await api.typeInsurances(typeId),reviewed,age);
  const catalog=await api.typeExtras(typeId);
  const extras=gcSelectedExtras(catalog,reviewed,selected,additionalDriver,mandatory);
  const quote=await api.quote(gcQuoteParams(search,typeId,modelId,extras));
  return {offer:gcPricedGroup(gcCatalogGroup(row,reviewed),a,quote,search,reviewed,extras),quote,catalog,reviewed,calculated:gcPricingModel(quote,reviewed)};
}
export async function gocarsQuotedCatalog(c:PartnerApiCredentials,quoteData:any,reviewed:any,catalog:any[],margin:number) {
  const api=makeGoCarsRead(c);
  const {from,to,type_id,age_group_id}=quoteData;
  const quotes=[];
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
// Until production certification this is callable only by an explicitly enabled
// isolated sandbox acceptance runner with fictional customer data.
export async function gocarsSandboxCreate(c:PartnerApiCredentials,prepared:any) {
  const api=makeGoCarsRead(c);
  if(new URL(c.api_url).hostname!=="sandbox.gocars.gr" ||
     Deno.env.get("GOCARS_SANDBOX_WRITE_ALLOWED")!=="true" ||
     Deno.env.get("RIDE24_DEPLOYMENT_ENVIRONMENT")!=="test" ||
     (Deno.env.get("SUPABASE_URL")||"").includes("zwyerdeuvyzgkgwglowr"))
    throw Error("GOCARS_SANDBOX_WRITE_BLOCKED");
  if((await api.availabilityMode() as any)?.value!=="model_based")throw Error("GOCARS_MODEL_MODE_REQUIRED");
  const request=gcReservationRequest(prepared,config(c));
  if(!String(prepared.customer?.email).endsWith("@example.com"))throw Error("GOCARS_TEST_CUSTOMER_REQUIRED");
  const reply:any=await api.create(request);
  if(reply?.status!=="OK"||!reply.id)throw Error("GOCARS_CREATE_RECEIPT_UNKNOWN");
  const ref=String(reply.id);
  if(!/^[1-9]\d*$/.test(ref))throw Error("GOCARS_CREATE_RECEIPT_UNKNOWN");
  try {return gcReceipt(await api.reservation(ref),ref,prepared);}
  catch {return {reference:ref,booking_reference:ref,status:"pending",needs_manual_review:true};}
}
export async function gocarsSandboxCancel(c:PartnerApiCredentials,reference:string,prepared:any) {
  // Never touch the supplier's pre-existing read-only fixture reservations.
  if(new URL(c.api_url).hostname!=="sandbox.gocars.gr" || Deno.env.get("GOCARS_SANDBOX_WRITE_ALLOWED")!=="true" ||
     Deno.env.get("RIDE24_DEPLOYMENT_ENVIRONMENT")!=="test" || (Deno.env.get("SUPABASE_URL")||"").includes("zwyerdeuvyzgkgwglowr")
     || ["1","15","16","17","18"].includes(reference) || String(prepared?.created_reference)!==reference)
    throw Error("GOCARS_SANDBOX_WRITE_BLOCKED");
  const api=makeGoCarsRead(c);
  gcReceipt(await api.reservation(reference),reference,prepared);
  await api.cancel(reference);
  const result=gcReceipt(await api.reservation(reference),reference,prepared);
  if(result.status!=="cancelled")throw Error("GOCARS_CANCELLATION_UNCONFIRMED");
  return result;
}
