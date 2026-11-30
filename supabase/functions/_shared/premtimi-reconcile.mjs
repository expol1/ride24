import {premtimiSandbox} from './premtimi-sandbox.mjs';

// Advance the watermark only after all pages and writes succeed. A retry
// repeats the last window, including changes made in the same second.
export async function reconcilePremtimi(db, token) {
  async function rpc(name,args) {
    const {data,error}=await db.rpc(name,args);
    if(error) throw Error('PREMTIMI_RECONCILIATION_WRITE_FAILED');
    return data;
  }
  const checkpoint=await rpc('premtimi_sandbox_checkpoint',{p_watermark:null});
  const api=premtimiSandbox(token);
  let latest=checkpoint,observed=0,updated=0;
  for await(const row of api.changes(checkpoint || '1970-01-02T00:00:00Z')) {
    if (!row.changed_at || !Number.isFinite(Date.parse(row.changed_at))) throw Error('INVALID_CHANGED_AT');
    if(await rpc('premtimi_sandbox_observe',{p_supplier:row.reference,p_partner:row.partner_reference,
      p_status:row.status,p_changed:row.changed_at})) updated++;
    observed++;
    if(!latest || Date.parse(row.changed_at)>Date.parse(latest)) latest=row.changed_at;
  }
  if(latest) await rpc('premtimi_sandbox_checkpoint',{p_watermark:latest});
  return {observed,updated,latest};
}
