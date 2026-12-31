import { partnerApiRequest, type PartnerApiCredentials } from "./partner-api.ts";
import { gcRateBudget, gcRateCooldown } from "./gocars-rate.mjs";
import { gcList, gcQuery, gcBookingStatus } from "./gocars-contract.mjs";

// Fixed GoCars transport using the existing secure Ride24 HTTP client.
// Mutations are restricted to isolated sandbox acceptance.
export function makeGoCarsRead(credentials: PartnerApiCredentials) {
  const url = new URL(credentials.api_url);
  if (url.protocol !== "https:" || !url.hostname.endsWith(".gocars.gr") ||
      url.pathname.replace(/\/$/, "") !== "/api/v2" || url.search || url.hash || url.username || url.password || url.port ||
      credentials.auth_type !== "bearer" || !credentials.bearer_token?.trim()) {
    throw new Error("GOCARS_CONFIG_INVALID");
  }
  // Do not accept custom endpoint/header overrides for this fixed contract.
  const safeCredentials = {...credentials,extra_headers:{},endpoints:{}};
  const budgetKey=credentials.partner_id+":"+url.hostname;
  const call = async (path:string,method="GET",body?:unknown,headers?:Record<string,string>) => {
    if(method!=="GET" && (url.hostname!=="sandbox.gocars.gr" ||
       Deno.env.get("GOCARS_SANDBOX_WRITE_ALLOWED")!=="true" ||
       Deno.env.get("RIDE24_DEPLOYMENT_ENVIRONMENT")!=="test" ||
       (Deno.env.get("SUPABASE_URL")||"").includes("zwyerdeuvyzgkgwglowr")))
      throw Error("GOCARS_SANDBOX_WRITE_BLOCKED");
    gcRateBudget(budgetKey,path);
    try {return await partnerApiRequest<unknown>(safeCredentials,path,{method,body,headers,retryAfterHint:true});}
    catch(e){gcRateCooldown(budgetKey,e);throw e;}
  };
  const request = (path:string) => call(path);
  const referencePath = (reference:string) => {
    if (!/^[1-9]\d*$/.test(reference)) throw new Error("GOCARS_ID_INVALID");
    return "/reservations/"+reference;
  };
  return {
    locations: () => gcList(request,"/locations/front-active"),
    types: () => gcList(request,"/car-types"),
    models: () => gcList(request,"/models"),
    ageGroups: () => gcList(request,"/age-groups"),
    insurances: () => gcList(request,"/insurances"),
    extras: () => gcList(request,"/extras"),
    available: (params: Record<string, string | number>) => gcList(request,"/cars/available",params),
    quote: (params: Record<string, string | number>) => request(gcQuery("/quote",params)),
    typeInsurances: (id:number) => gcList(request,"/car-types/"+id+"/insurances"),
    typeExtras: (id:number) => gcList(request,"/car-types/"+id+"/extras"),
    extraQuote: (id:number,params:Record<string,string|number>) => request(gcQuery("/extras/"+id+"/quote",params)),
    availabilityMode: () => request("/options/o_availability_mode"),
    reservation: (reference:string) => request(referencePath(reference)),
    create: (body:any) => call("/reservations","POST",body,{"Idempotency-Key":body.idempotency_key}),
    cancel: (reference:string) => call(referencePath(reference),"PATCH",{status:"cancelled"}),
    status: async (reference: string) => {
      if (!/^[1-9]\d*$/.test(reference)) throw new Error("GOCARS_ID_INVALID");
      return gcBookingStatus(await request("/reservations/"+reference),reference);
    },
  };
}
