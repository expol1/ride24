import { partnerApiRequest, type PartnerApiCredentials } from "./partner-api.ts";
import { gcList, gcQuery, gcBookingStatus } from "./gocars-contract.mjs";

// Read-only transport bridge for development. Do not register this provider in
// production until the shared rate limit, quote and release gates are wired.
export function makeGoCarsRead(credentials: PartnerApiCredentials) {
  const url = new URL(credentials.api_url);
  if (url.protocol !== "https:" || !url.hostname.endsWith(".gocars.gr") ||
      url.pathname.replace(/\/$/, "") !== "/api/v2" || url.search || url.hash ||
      credentials.auth_type !== "bearer" || !credentials.bearer_token?.trim()) {
    throw new Error("GOCARS_CONFIG_INVALID");
  }
  const request = (path: string) => partnerApiRequest<unknown>(credentials,path,{method:"GET",retryAfterHint:true});
  return {
    locations: () => gcList(request,"/locations/front-active"),
    types: () => gcList(request,"/car-types"),
    models: () => gcList(request,"/models"),
    ageGroups: () => gcList(request,"/age-groups"),
    insurances: () => gcList(request,"/insurances"),
    extras: () => gcList(request,"/extras"),
    available: (params: Record<string, string | number>) => gcList(request,"/cars/available",params),
    quote: (params: Record<string, string | number>) => request(gcQuery("/quote",params)),
    status: async (reference: string) => {
      if (!/^[1-9]\d*$/.test(reference)) throw new Error("GOCARS_ID_INVALID");
      return gcBookingStatus(await request("/reservations/"+reference),reference);
    },
  };
}
