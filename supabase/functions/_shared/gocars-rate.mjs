// Conservative per-isolate budget (NOT a distributed guarantee).
// Keep sales disabled until aggregate per-key quota is certified under load.
const state=new Map();
export function gcRateBudget(key,route,now=Date.now()) {
  let slot=state.get(key);
  if(!slot) {
    if(state.size>=1000)throw Error("GOCARS_RATE_STATE_LIMIT");
    slot={all:[],pricing:[],until:0}; state.set(key,slot);
  }
  slot.all=slot.all.filter(t=>t>now-60000);
  slot.pricing=slot.pricing.filter(t=>t>now-60000);
  const path=route.split("?")[0];
  const pricing=path==="/cars/available"||path==="/quote"||path==="/long-term/offers"||/^\/extras\/\d+\/quote$/.test(path);
  if(now<slot.until||slot.all.length>=100||(pricing&&slot.pricing.length>=25))throw Error("GOCARS_RATE_LIMIT_LOCAL");
  slot.all.push(now);if(pricing)slot.pricing.push(now);
}
export function gcRateCooldown(key,error,now=Date.now()) {
  const msg=String(error?.message||"");
  if(!/^PARTNER_API_ERROR:HTTP:429(?::RETRY_AFTER:\d+)?$/.test(msg))return;
  const slot=state.get(key); if(!slot)return;
  const n=Number(msg.match(/RETRY_AFTER:(\d+)$/)?.[1]??60);
  slot.until=Math.max(slot.until,now+Math.max(1,n)*1000);
}
