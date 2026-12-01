import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {premtimiControlledAccess, premtimiControlledModeConfigured, verifiedUserId}
  from '../supabase/functions/_shared/premtimi-controlled-access.mjs';
import {PREMTIMI_PARTNER_ID, PREMTIMI_SANDBOX_BASE} from '../supabase/functions/_shared/premtimi-environment.mjs';

// Dummy identifiers and keys only.
const owner = '11111111-2222-4333-8444-555555555555';
const stranger = '99999999-2222-4333-8444-555555555555';
const liveUrl = 'https://rentacarpremtimi.com/api/partner/v1';
const baseEnv = {PREMTIMI_CONTROLLED_ACCESS_ENABLED: 'true', PREMTIMI_CONTROLLED_USER_ID: owner,
  PREMTIMI_SANDBOX_API_KEY: 'sbx-dummy', PREMTIMI_LIVE_API_KEY: 'live-dummy', PREMTIMI_LIVE_API_URL: liveUrl};
const envOf = (extra = {}) => name => ({...baseEnv, ...extra})[name];

function db({role = 'admin', partner = {}, apiUrl = liveUrl, fail = null, users = {}} = {}) {
  const rows = {
    profiles: {role},
    partners: {api_enabled: false, active: true, account_status: 'active', provider_type: 'api',
      api_settings: {premtimi_controlled_live: true, premtimi_environment: 'live'}, ...partner},
    partner_api_credentials: {partner_id: PREMTIMI_PARTNER_ID, api_url: apiUrl},
  };
  const seen = [];
  return {seen,
    auth: {getUser: async token => users[token] ? {data: {user: {id: users[token]}}, error: null}
      : {data: {user: null}, error: {message: 'invalid'}}},
    from(table) {
      const filters = [];
      return {select() { return this; }, eq(k, v) { filters.push([k, v]); return this; },
        async maybeSingle() {
          seen.push([table, filters]);
          if (fail === table) return {data: null, error: {message: 'boom'}};
          return {data: rows[table], error: null};
        }};
    }};
}

test('owner admin gets LIVE controlled access with booking allowed', async () => {
  const admin = db();
  assert.deepEqual(await premtimiControlledAccess(admin, owner, envOf()), {allowed: true, environment: 'live', canBook: true});
  const partnerLookup = admin.seen.find(([t]) => t === 'partners');
  assert.deepEqual(partnerLookup[1], [['id', PREMTIMI_PARTNER_ID]], 'only the Premtimi partner row is read');
  assert.deepEqual(admin.seen.find(([t]) => t === 'profiles')[1], [['id', owner]]);
});

test('owner admin in sandbox may browse and quote but not book or pay', async () => {
  const admin = db({apiUrl: PREMTIMI_SANDBOX_BASE, partner: {api_settings: {premtimi_controlled_live: true}}});
  assert.deepEqual(await premtimiControlledAccess(admin, owner, envOf()), {allowed: true, environment: 'sandbox', canBook: false});
});

test('off by default and closed by every switch', async () => {
  assert.equal(premtimiControlledModeConfigured(() => undefined), false);
  assert.equal((await premtimiControlledAccess(db(), owner, () => undefined)).reason, 'CONTROLLED_MODE_OFF');
  assert.equal((await premtimiControlledAccess(db(), owner, envOf({PREMTIMI_CONTROLLED_ACCESS_ENABLED: 'false'}))).allowed, false);
  assert.equal((await premtimiControlledAccess(db(), owner, envOf({PREMTIMI_CONTROLLED_USER_ID: 'not-a-uuid'}))).allowed, false);
  const dbOff = db({partner: {api_settings: {premtimi_controlled_live: false, premtimi_environment: 'live'}}});
  assert.equal((await premtimiControlledAccess(dbOff, owner, envOf())).reason, 'CONTROLLED_MODE_OFF', 'instant DB kill switch');
});

test('unauthorised users are refused: other account, non-admin owner id, anonymous', async () => {
  assert.equal((await premtimiControlledAccess(db(), stranger, envOf())).reason, 'NOT_CONTROLLED_USER');
  assert.equal((await premtimiControlledAccess(db({role: 'admin'}), stranger, envOf())).allowed, false, 'another admin is not enough');
  assert.equal((await premtimiControlledAccess(db({role: 'client'}), owner, envOf())).reason, 'ADMIN_REQUIRED');
  assert.equal((await premtimiControlledAccess(db({role: null}), owner, envOf())).reason, 'ADMIN_REQUIRED');
  assert.equal((await premtimiControlledAccess(db(), null, envOf())).allowed, false);
  assert.equal((await premtimiControlledAccess(db(), undefined, envOf())).allowed, false);
});

test('request identity comes only from a valid Supabase JWT', async () => {
  const admin = db({users: {'owner-jwt': owner}});
  const req = h => new Request('https://x.example', {method: 'POST', headers: h});
  assert.equal(await verifiedUserId(admin, req({})), null, 'anonymous');
  assert.equal(await verifiedUserId(admin, req({Authorization: 'Bearer anon-public-key'})), null, 'anon key');
  assert.equal(await verifiedUserId(admin, req({Authorization: 'Bearer forged'})), null);
  assert.equal(await verifiedUserId(admin, req({Authorization: 'Basic owner-jwt'})), null);
  assert.equal(await verifiedUserId(admin, req({Authorization: 'Bearer owner-jwt'})), owner);
  const throwing = {auth: {getUser: async () => { throw Error('network'); }}};
  assert.equal(await verifiedUserId(throwing, req({Authorization: 'Bearer owner-jwt'})), null);
});

test('not used once public sales are open, nor for an inactive partner or failed lookups', async () => {
  assert.equal((await premtimiControlledAccess(db({partner: {api_enabled: true}}), owner, envOf())).reason, 'PUBLIC_SALES_OPEN');
  assert.equal((await premtimiControlledAccess(db({partner: {active: false}}), owner, envOf())).reason, 'PARTNER_UNAVAILABLE');
  for (const table of ['profiles', 'partners', 'partner_api_credentials'])
    assert.equal((await premtimiControlledAccess(db({fail: table}), owner, envOf())).reason, 'LOOKUP_FAILED');
  assert.equal((await premtimiControlledAccess(db(), owner, envOf({PREMTIMI_LIVE_API_URL: undefined}))).reason,
    'ENVIRONMENT_UNAVAILABLE');
});

// Wiring: every entry point checks the gate server-side, only for Premtimi,
// and only when its public sales are closed.
const src = path => readFile(new URL('../supabase/functions/' + path, import.meta.url), 'utf8');
test('search, options, booking and checkout enforce the gate server-side for Premtimi only', async () => {
  const search = await src('search-api/index.ts');
  assert.match(search, /premtimiControlledModeConfigured\(\)/);
  assert.ok(search.indexOf('if (Deno.env.get("PREMTIMI_CONTROLLED_ACCESS_ENABLED") === "true")') <
    search.indexOf('premtimi-controlled-access.mjs'), 'no module load or extra work while the mode is off');
  assert.match(search, /verifiedUserId\(admin, req\)/);
  const block = search.slice(search.indexOf('let controlled ='), search.indexOf('controlled = applyLocationFilter'));
  assert.match(block, /\.eq\("partner_id", "510e5ce5-60e7-4c51-82d5-0308bcf9b446"\)/);
  assert.match(block, /\.eq\("partners\.api_enabled", false\)/);
  assert.match(search, /\.eq\("partners\.api_enabled", true\)/, 'public query unchanged');
  const options = await src('booking-options/index.ts');
  assert.match(options, /sales\.api_enabled!==true[\s\S]{0,200}premtimiControlledAccess\(admin,user\.id\)\)\.allowed/);
  const booking = await src('create-booking-request/index.ts');
  assert.match(booking, /isPremtimiBooking && car\.partner\.api_enabled !== true[\s\S]{0,200}\.canBook === true/);
  assert.match(booking, /\(car\.partner\.api_enabled !== true && !premtimiControlled\)/);
  const checkout = await src('create_checkout_session/index.ts');
  assert.match(checkout, /if\(premtimi\) \{[\s\S]{0,900}canBook===true[\s\S]{0,300}PAYMENT_NOT_ALLOWED/);
});
