// Arvent api_settings must survive automated writes (test/sync/activate/
// deactivate/config save/failure). Other partners keep the old behaviour.
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';
const {PGlite}=await import(process.env.PGLITE_MODULE || '@electric-sql/pglite');

const ARV='10000000-0000-4000-8000-0000000000a1';
const OTHER='10000000-0000-4000-8000-0000000000b1';
const certified={
  status:'active',configured:true,arvent_certified:true,
  arvent_certification:{scope:'base flow',evidence:{booking:'R24-C6A7DA'},not_certified:['extras','additional_driver','one_way']},
  arvent_launch:{scope:'AYT'},supplier_booking_note:'note',
  arvent_extra_billing_types:{'2':'day'},arvent_additional_driver_code:'2',
  arvent_additional_driver_certified:false,arvent_extras_pricing_certified:false,
  arvent_one_way_enabled:false,
};

async function db(){
  const d=new PGlite();
  await d.exec(`create role anon; create role authenticated;
  create table public.partners(id uuid primary key,api_provider text,provider_type text,
    api_enabled boolean,api_status text,api_settings jsonb);`);
  await d.exec(await readFile(new URL('../../supabase/migrations/20261130090000_arvent_settings_preservation.sql',import.meta.url),'utf8'));
  await d.query(`insert into partners values($1,'arvent_kolaycar','api',true,'active',$2),($3,'renteon','api',true,'active',$4)`,
    [ARV,certified,OTHER,{configured:true,status:'active',custom:'x'}]);
  return d;
}
const settings=async(d,id)=>(await d.query('select api_settings from partners where id=$1',[id])).rows[0].api_settings;

// The exact objects api-partner-admin and avia-one-time-catalog-sync write.
const automatedWrites=[
  {configured:true,status:'configured'},
  {configured:true,status:'error'},
  {configured:true,status:'tested'},
  {configured:true,status:'synced',arvent_certified:true},
  {configured:true,status:'synced'},
  {configured:true,status:'active',arvent_certified:true},
  {configured:true,status:'disabled'},
];

test('every automated write keeps certification, evidence and manual config',async()=>{
  const d=await db();
  for(const w of automatedWrites){
    await d.query('update partners set api_settings=$2, api_status=$3 where id=$1',[ARV,w,w.status]);
    const s=await settings(d,ARV);
    assert.equal(s.status,w.status);
    assert.equal(s.configured,true);
    for(const [k,v] of Object.entries(certified)) if(k!=='status') assert.deepEqual(s[k],v,k);
  }
});

test('cannot downgrade certification, change driver/extras/one-way or null settings',async()=>{
  const d=await db();
  await d.query('update partners set api_settings=$2 where id=$1',[ARV,{status:'active',arvent_certified:false,
    arvent_additional_driver_code:'99',arvent_extra_billing_types:{},arvent_one_way_enabled:true,arvent_certification:null}]);
  let s=await settings(d,ARV);
  assert.equal(s.arvent_certified,true);
  assert.equal(s.arvent_additional_driver_code,'2');
  assert.deepEqual(s.arvent_extra_billing_types,{'2':'day'});
  assert.equal(s.arvent_one_way_enabled,false);
  assert.equal(s.arvent_certification.evidence.booking,'R24-C6A7DA');
  await d.query('update partners set api_settings=null where id=$1',[ARV]);
  s=await settings(d,ARV);
  assert.equal(s.arvent_certified,true);
  assert.equal(s.status,'active');
});

test('new keys can be added; other columns update normally',async()=>{
  const d=await db();
  await d.query(`update partners set api_settings=api_settings||'{"arvent_new_param":1}' where id=$1`,[ARV]);
  await d.query(`update partners set api_enabled=false where id=$1`,[ARV]);
  const r=(await d.query('select api_enabled,api_settings from partners where id=$1',[ARV])).rows[0];
  assert.equal(r.api_enabled,false);
  assert.equal(r.api_settings.arvent_new_param,1);
  assert.equal(r.api_settings.arvent_certified,true);
});

test('explicit transaction-local override allows a deliberate change',async()=>{
  const d=await db();
  await d.transaction(async tx=>{
    await tx.query(`select set_config('ride24.arvent_settings_override','on',true)`);
    await tx.query(`update partners set api_settings=api_settings||'{"arvent_additional_driver_code":"5"}' where id=$1`,[ARV]);
  });
  assert.equal((await settings(d,ARV)).arvent_additional_driver_code,'5');
  // override does not leak past the transaction
  await d.query(`update partners set api_settings=api_settings||'{"arvent_additional_driver_code":"7"}' where id=$1`,[ARV]);
  assert.equal((await settings(d,ARV)).arvent_additional_driver_code,'5');
});

test('other partners are unaffected (full replace as before)',async()=>{
  const d=await db();
  await d.query('update partners set api_settings=$2 where id=$1',[OTHER,{configured:true,status:'synced'}]);
  assert.deepEqual(await settings(d,OTHER),{configured:true,status:'synced'});
});
