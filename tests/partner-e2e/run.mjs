import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import { migrations } from './schema.mjs';
import { voucher } from './voucher.mjs';
import { stripeSmoke } from './stripe.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dir = fileURLToPath(new URL('./', import.meta.url));
const api = 'http://127.0.0.1:58321';
const project = 'ride24-e2e-' + randomUUID().slice(0, 8);
const dockerHost = process.env.DOCKER_HOST;
if (dockerHost && !/^(unix|npipe):/.test(dockerHost)) throw Error('A local Docker engine is required');
const context = execFileSync('docker', ['context', 'inspect'], {encoding:'utf8'});
if (!/^(unix|npipe):/.test(JSON.parse(context)[0].Endpoints.docker.Host)) throw Error('Select local Docker');
execFileSync('docker', ['info'], {stdio:'ignore'});
execFileSync('supabase', ['--version'], {stdio:'ignore'});
const work = await mkdtemp(join(tmpdir(), 'ride24-e2e-'));
const local = join(work, 'supabase');
const secret = randomUUID();
const cli = (...args) => execFileSync('supabase', args, {cwd:work, env:{...process.env,RIDE24_E2E_INTERNAL:secret}, encoding:'utf8', stdio:['ignore','pipe','inherit']});
const sql = input => execFileSync('docker', ['exec','-i','supabase_db_' + project,
  'psql','-X','-v','ON_ERROR_STOP=1','-U','postgres','-d','postgres','-Atq'],
  {input, encoding:'utf8'}).trim();

async function webhook() {
  const key = sql('select public.premtimi_sandbox_webhook_key();');
  assert.ok(key.length >= 32);
  const booking = {reference:'PR-E2E',partner_reference:'R24-E2E',status:'confirmed',changed_at:new Date().toISOString()};
  const body = JSON.stringify({id:1, type:'booking.changed', booking});
  const timestamp = String(Math.floor(Date.now()/1000));
  const signature = createHmac('sha256',key).update(timestamp+'.'+body).digest('hex');
  async function send(hash) {
    return (await fetch(api+'/functions/v1/premtimi-sandbox-webhook',{method:'POST',redirect:'error',
      signal:AbortSignal.timeout(60000), headers:{'Content-Type':'application/json','X-Timestamp':timestamp,
        'X-Signature':'sha256='+hash,'X-Webhook-Id':'1'},body})).status;
  }
  assert.equal(await send('0'.repeat(64)),401);
  assert.equal(sql('select count(*) from premtimi_sandbox.delivery;'),'0');
  assert.equal(await send(signature),200);
  assert.equal(await send(signature),200);
  assert.equal(sql('select count(*) from premtimi_sandbox.delivery;'),'1');
  assert.equal(sql("select supplier_status from premtimi_sandbox.booking_state where supplier_reference='PR-E2E';"),'confirmed');
  assert.equal(sql("select public.premtimi_sandbox_observe(supplier_reference,partner_reference,supplier_status,changed_at) from premtimi_sandbox.booking_state;"),'f');
  console.log('PASS signed Edge webhook, replay and polling observation');
}

async function mail() {
  const keys = parseEnv(cli('status','-o','env'));
  const email = 'e2e-'+randomUUID()+'@example.invalid';
  const response = await fetch(api+'/auth/v1/signup',{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
    headers:{apikey:keys.ANON_KEY || keys.PUBLISHABLE_KEY,'Content-Type':'application/json'},
    body:JSON.stringify({email,password:randomUUID()+'Aa1!'})});
  assert.equal(response.status,200);
  for(let i=0;i<30;i++) {
    const inbox = await fetch('http://127.0.0.1:58324/api/v1/messages',{redirect:'error',signal:AbortSignal.timeout(3000)});
    assert.equal(inbox.status,200);
    if ((await inbox.json()).messages.some(m=>m.To.some(to=>to.Address===email))) {
      console.log('PASS synthetic Auth confirmation delivered to local Mailpit');
      return;
    }
    await delay(500);
  }
  throw Error('Local confirmation email missing');
}

let started = false;
try {
  await mkdir(join(local,'migrations'),{recursive:true});
  const config = await readFile(join(dir,'config.toml'),'utf8');
  await writeFile(join(local,'config.toml'),config.replace('ride24-partner-e2e',project));
  for (const [index,path] of migrations.entries()) {
    await cp(join(root,path),join(local,'migrations','2026010100000'+index+'_fixture.sql'));
  }
  const functions = join(local,'functions');
  await mkdir(join(functions,'_shared'),{recursive:true});
  await cp(join(root,'supabase/functions/premtimi-sandbox-webhook'),join(functions,'premtimi-sandbox-webhook'),{recursive:true});
  await cp(join(root,'supabase/functions/_shared/premtimi-sandbox.mjs'),join(functions,'_shared/premtimi-sandbox.mjs'));
  await cp(join(root,'supabase/functions/_shared/premtimi-environment.mjs'),join(functions,'_shared/premtimi-environment.mjs'));
  await cp(join(root,'supabase/functions/generate-voucher'),join(functions,'generate-voucher'),{recursive:true});
  await cp(join(dir,'voucher-deno.json'),join(functions,'generate-voucher','deno.json'));
  for (const name of ['ride24-security.ts','voucher-booking-items.mjs','caravel-voucher-pricing.mjs',
    'partner-voucher-notices.mjs','caravel-voucher-confirmation-guard.mjs','voucher-supplier-reference.mjs']) {
    await cp(join(root,'supabase/functions/_shared',name),join(functions,'_shared',name));
  }
  started = true;
  cli('start');
  sql(await readFile(join(dir,'payment.sql'),'utf8'));
  console.log('PASS local payment recording, replay, dispatch claim and confirmation');
  await webhook();
  await voucher({api,sql,root,secret,key:parseEnv(cli('status','-o','env')).SERVICE_ROLE_KEY});
  await mail();
  const env = await readFile(join(dir,'.env'),'utf8').catch(error=>{
    if(error.code==='ENOENT') return '';
    throw error;
  });
  const key = parseEnv(env).RIDE24_E2E_STRIPE_TEST_KEY || process.env.RIDE24_E2E_STRIPE_TEST_KEY;
  if (key) await stripeSmoke(key);
  else console.log('SKIP external Stripe TEST (no test key)');
} catch (error) {
  // Allow-list diagnostic categories; never print request headers, tokens or local credentials.
  if (started) {
    const {spawnSync} = await import('node:child_process');
    const logs = spawnSync('docker',['logs','--tail','100','supabase_edge_runtime_'+project],{encoding:'utf8'});
    const categories = (String(logs.stdout)+String(logs.stderr)).match(
      /CPUTime|MemoryExceeded|WallClockTime|InvalidWorkerCreation|BOOT_ERROR|WORKER_LIMIT|InvalidWorkerResponse|REQUEST_FAILED|INTERNAL_AUTH_FAILED|Uncaught [A-Za-z]+Error|worker (?:boot error|has been destroyed)|(?:cpu|memory) (?:time )?limit/gi);
    const frames = (String(logs.stdout)+String(logs.stderr)).split('\n')
      .filter(line=>/uncaught|uncaught exception|event loop error|Error: | at .*\.(?:mjs|js|ts):[0-9]+/.test(line))
      .filter(line=>!/bearer|authorization|apikey|password|token|secret|eyJ[A-Za-z0-9_-]+\.|sk_(?:live|test)_/i.test(line))
      .slice(-12);
    for(const frame of frames) console.error('Edge:',frame.slice(0,320));
    if(categories) console.error('Edge diagnostics:',[...new Set(categories)].join(', '));
  }
  throw error;
} finally {
  if(started) cli('stop','--no-backup');
  await rm(work,{recursive:true,force:true});
}
