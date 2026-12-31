import { partnerApiRequest, type PartnerApiCredentials } from "./partner-api.ts";
import { gcRateBudget, gcRateCooldown, gcSharedRateBudget } from "./gocars-rate.mjs";
import { gcLiveCredentialAllowed, gcLiveBindingAllowed } from "./gocars-environment.mjs";
import { gcList, gcQuery, gcBookingStatus } from "./gocars-contract.mjs";

// Fixed GoCars transport using the existing secure Ride24 HTTP client.
// Live mutations require explicit independently certified tenant/release gates.
export function makeGoCarsRead(credentials: PartnerApiCredentials) {
  const url = new URL(credentials.api_url);
  if (url.protocol !== "https:" || !url.hostname.endsWith(".gocars.gr") ||
      url.pathname.replace(/\/$/, "") !== "/api/v2" || url.search || url.hash || url.username || url.password || url.port ||
      credentials.auth_type !== "bearer" || !credentials.bearer_token?.trim()) {
    throw new Error("GOCARS_CONFIG_INVALID");
  }
  // Do not accept custom endpoint/header overrides for this fixed contract.
  const safeCredentials = {...credentials,extra_headers:{},endpoints:{}};
  // Same actual API key gets the same budget, even in different Edge isolates.
  // Never send the bearer token itself to storage/logs. Cryptographic digest is
  // used only as the server-owned rate-key (not returned to clients).
  const budgetKey=crypto.subtle.digest("SHA-256",new TextEncoder().encode(url.hostname+"|"+credentials.bearer_token))
    .then(b=>Array.from(new Uint8Array(b),n=>n.toString(16).padStart(2,"0")).join(""));
  const call = async (path:string,method="GET",body?:unknown,headers?:Record<string,string>) => {
    if(method!=="GET") {
      const env=(k:string)=>Deno.env.get(k);
      const sandbox=url.hostname==="sandbox.gocars.gr" && env("GOCARS_SANDBOX_WRITE_ALLOWED")==="true"
        && env("RIDE24_DEPLOYMENT_ENVIRONMENT")==="test" && !(env("SUPABASE_URL")||"").includes("zwyerdeuvyzgkgwglowr");
      // A paid, already-booked reservation may be cancelled after new sales
      // close; the caller must reconcile the stored immutable quote/reference.
      const live=method==="POST"?gcLiveCredentialAllowed(credentials,env)
        :method==="PATCH"&&gcLiveBindingAllowed(credentials,env)&&env("GOCARS_LIVE_CANCELLATION_ALLOWED")==="true";
      if(!sandbox&&!live)throw Error("GOCARS_WRITE_BLOCKED");
    }
    const key=await budgetKey;
    gcRateBudget(key,path);
    await gcSharedRateBudget(credentials.gocars_consume_rate,key,path);
    try {return await partnerApiRequest<unknown>(safeCredentials,path,{method,body,headers,retryAfterHint:true});}
    catch(e){gcRateCooldown(key,e);throw e;}
  };
  const request = (path:string) => call(path);
  const list = async (path:string,params:Record<string,string|number>={}):Promise<any[]> => {
    const rows=await gcList(request,path,params);
    if(!Array.isArray(rows))throw Error("GOCARS_PAGE_INVALID");
    return rows;
  };
  const referencePath = (reference:string) => {
    if (!/^[1-9]\d*$/.test(reference)) throw new Error("GOCARS_ID_INVALID");
    return "/reservations/"+reference;
  };
  return {
    locations: () => list("/locations/front-active"),
    types: () => list("/car-types"),
    models: () => list("/models"),
    modelDetails: async (id:number) => {
      if(!Number.isSafeInteger(id)||id<1)throw Error("GOCARS_ID_INVALID");
      try {return await request("/models/"+id+"/details");}
      catch(e){if(e instanceof Error&&["PARTNER_API_ERROR:HTTP:404","PARTNER_API_ERROR:HTTP:405","PARTNER_API_ERROR:HTTP:403"].includes(e.message))return null;throw e;}
    },
    ageGroups: () => list("/age-groups"),
    insurances: () => list("/insurances"),
    extras: () => list("/extras"),
    available: (params: Record<string, string | number>) => list("/cars/available",params),
    quote: (params: Record<string, string | number>) => request(gcQuery("/quote",params)),
    typeInsurances: (id:number) => list("/car-types/"+id+"/insurances"),
    typeExtras: (id:number) => list("/car-types/"+id+"/extras"),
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
