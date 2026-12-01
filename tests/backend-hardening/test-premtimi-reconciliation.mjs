import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';

test('poll and webhook converge in either order, deduplicate deliveries and preserve newer states', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role;
      create schema premtimi_sandbox;
      create table premtimi_sandbox.delivery(event_id bigint primary key, supplier_reference text not null,
        partner_reference text not null, supplier_status text not null, changed_at timestamptz not null);`);
    await db.exec(await readFile(new URL('../../docs/integrations/premtimi/reconcile.sql',import.meta.url),'utf8'));
    for (const [index,webhookFirst] of [true,false].entries()) {
      const row=['PR-test-'+index,'R24-test-'+index,'confirmed','2026-12-01T13:40:40Z'];
      const observe=async values=>(await db.query('select public.premtimi_sandbox_observe($1,$2,$3,$4) as applied',values)).rows[0].applied;
      const record=async ()=>(await db.query('select public.premtimi_sandbox_record($1,$2,$3,$4,$5) as first',[index+1,...row])).rows[0].first;
      if(webhookFirst) assert.equal(await record(),true);
      assert.equal(await observe(row),!webhookFirst);
      if(!webhookFirst) assert.equal(await record(),true);
      assert.equal(await record(),false);
      assert.equal(await observe([row[0],row[1],'pending','2026-11-30T15:00:00Z']),false);
      assert.equal(await observe([row[0],row[1],'picked_up','2026-12-01T14:00:00Z']),true);
      assert.equal(await observe(row),false);
    }
    const result=await db.query('select supplier_status from premtimi_sandbox.booking_state');
    assert.deepEqual(result.rows.map(row=>row.supplier_status),['picked_up','picked_up']);
    assert.equal((await db.query('select count(*)::int as n from premtimi_sandbox.delivery')).rows[0].n,2);
  } finally {await db.close();}
});
