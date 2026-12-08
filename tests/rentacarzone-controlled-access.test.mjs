import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {rczControlledAccess, rczControlledModeConfigured, rczEntryAllowed, rczControlledPayer}
  from '../supabase/functions/_shared/rentacarzone-controlled-access.mjs';
import {RCZ_PARTNER_ID, rczFulfillmentAllowed} from '../supabase/functions/_shared/rentacarzone-environment.mjs';

// Dummy identifiers and keys only.
const owner = '11111111-2222-4333-8444-555555555555';
const stranger = '99999999-2222-4333-8444-555555555555';
const baseEnv = {RENTACARZONE_ENABLED: 'true', RENTACARZONE_CONTROLLED_ACCESS_ENABLED: 'true', RENTACARZONE_CONTROLLED_USER_ID: owner,
  RENTACARZONE_API_TEST_KEY: 'rcz_test_' + 'A'.repeat(32), RENTACARZONE_API_LIVE_KEY: 'rcz_live_' + 'B'.repeat(32)};
const envOf = (extra = {}) => name => ({...baseEnv, ...extra})[name];

function db({role = 'admin', partner = {}, fail = null} = {}) {
  const rows = {
    profiles: {role},
    partners: {api_enabled: false, active: true, account_status: 'active', provider_type: 'api',
      api_settings: {rentacarzone_controlled_live: true, rentacarzone_environment: 'live'}, ...partner},
  };
  const seen = [];
  return {seen,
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

test('RCZ controlled: owner admin gets LIVE access with booking allowed; only RCZ rows are read', async () => {
  const admin = db();
  assert.deepEqual(await rczControlledAccess(admin, owner, envOf()), {allowed: true, environment: 'live', canBook: true});
  const partnerLookup = admin.seen.find(([t]) => t === 'partners');
  assert.deepEqual(partnerLookup[1], [['id', RCZ_PARTNER_ID]]);
});

test('RCZ controlled: OFF by default and every switch closes it', async () => {
  assert.equal(rczControlledModeConfigured(() => undefined), false);
  assert.equal((await rczControlledAccess(db(), owner, () => undefined)).reason, 'CONTROLLED_MODE_OFF');
  for (const extra of [{RENTACARZONE_ENABLED: undefined}, {RENTACARZONE_ENABLED: 'false'},
    {RENTACARZONE_CONTROLLED_ACCESS_ENABLED: undefined}, {RENTACARZONE_CONTROLLED_ACCESS_ENABLED: 'TRUE'},
    {RENTACARZONE_CONTROLLED_USER_ID: undefined}, {RENTACARZONE_CONTROLLED_USER_ID: 'not-a-uuid'},
    // Another partner's switch never opens Rent a Car Zone.
    {RENTACARZONE_CONTROLLED_ACCESS_ENABLED: undefined, PREMTIMI_CONTROLLED_ACCESS_ENABLED: 'true', PREMTIMI_CONTROLLED_USER_ID: owner}])
    assert.equal((await rczControlledAccess(db(), owner, envOf(extra))).allowed, false, JSON.stringify(extra));
  const dbOff = db({partner: {api_settings: {rentacarzone_environment: 'live'}}});
  assert.equal((await rczControlledAccess(dbOff, owner, envOf())).reason, 'CONTROLLED_MODE_OFF', 'instant DB kill switch');
});

test('RCZ controlled: refused for other users, non-admins, anonymous and lookup errors', async () => {
  assert.equal((await rczControlledAccess(db(), stranger, envOf())).reason, 'NOT_CONTROLLED_USER');
  assert.equal((await rczControlledAccess(db({role: 'admin'}), stranger, envOf())).allowed, false, 'another admin is not enough');
  assert.equal((await rczControlledAccess(db({role: 'client'}), owner, envOf())).reason, 'ADMIN_REQUIRED');
  assert.equal((await rczControlledAccess(db(), null, envOf())).allowed, false, 'anonymous');
  assert.equal((await rczControlledAccess(db(), undefined, envOf())).allowed, false);
  assert.equal((await rczControlledAccess(db({fail: 'profiles'}), owner, envOf())).reason, 'LOOKUP_FAILED');
  assert.equal((await rczControlledAccess(db({fail: 'partners'}), owner, envOf())).reason, 'LOOKUP_FAILED');
});

test('RCZ controlled: TEST environment, open public sales or an inactive partner refuse', async () => {
  const testEnv = db({partner: {api_settings: {rentacarzone_controlled_live: true, rentacarzone_environment: 'test'}}});
  assert.deepEqual(await rczControlledAccess(testEnv, owner, envOf()), {allowed: false, canBook: false, reason: 'LIVE_REQUIRED'});
  const absentEnv = db({partner: {api_settings: {rentacarzone_controlled_live: true}}});
  assert.equal((await rczControlledAccess(absentEnv, owner, envOf())).reason, 'LIVE_REQUIRED', 'absent = test');
  assert.equal((await rczControlledAccess(db({partner: {api_enabled: true}}), owner, envOf())).reason, 'PUBLIC_SALES_OPEN');
  assert.equal((await rczControlledAccess(db({partner: {active: false}}), owner, envOf())).reason, 'PARTNER_UNAVAILABLE');
  assert.equal((await rczControlledAccess(db({partner: {account_status: 'suspended'}}), owner, envOf())).reason, 'PARTNER_UNAVAILABLE');
  assert.equal((await rczControlledAccess(db(), owner, envOf({RENTACARZONE_API_LIVE_KEY: undefined}))).reason, 'ENVIRONMENT_UNAVAILABLE');
  assert.equal((await rczControlledAccess(db(), owner, envOf({RENTACARZONE_API_LIVE_KEY: baseEnv.RENTACARZONE_API_TEST_KEY}))).reason,
    'ENVIRONMENT_UNAVAILABLE', 'TEST key as LIVE');
});

test('RCZ entry: public sales unchanged; controlled owner only while closed', async () => {
  const open = {api_enabled: true, active: true};
  const closed = {api_enabled: false, active: true};
  assert.equal(await rczEntryAllowed(db(), open, null, envOf()), true, 'public sales: anyone');
  assert.equal(await rczEntryAllowed(db(), open, null, envOf({RENTACARZONE_ENABLED: undefined})), false, 'master switch');
  assert.equal(await rczEntryAllowed(db(), closed, owner, envOf()), true);
  assert.equal(await rczEntryAllowed(db(), closed, stranger, envOf()), false);
  assert.equal(await rczEntryAllowed(db(), closed, null, envOf()), false);
  assert.equal(await rczEntryAllowed(db(), closed, owner, () => undefined), false, 'default off');
});

test('RCZ LIVE fulfilment: controlled payer only while public sales are closed', () => {
  const l = {name: 'live'};
  const live = {...baseEnv, RENTACARZONE_LIVE_FULFILLMENT_APPROVED: 'true', STRIPE_SECRET_KEY: 'sk_live_x'};
  const g = (payer, extra = {}) => rczFulfillmentAllowed(l, envOf({...live, ...extra}), payer);
  assert.equal(g({client_id: owner}), true);
  assert.equal(g({ride24_client_id: owner.toUpperCase()}), true, 'prepared input carries ride24_client_id');
  assert.equal(g({client_id: stranger}), false);
  assert.equal(g(null), false);
  assert.equal(g({client_id: owner}, {RENTACARZONE_CONTROLLED_USER_ID: undefined}), false);
  assert.equal(g({client_id: owner}, {STRIPE_SECRET_KEY: 'sk_test_x'}), false);
  assert.equal(g({client_id: owner}, {RENTACARZONE_LIVE_FULFILLMENT_APPROVED: undefined}), false);
  assert.equal(g({client_id: stranger}, {RENTACARZONE_LIVE_PUBLIC_SALES: 'true'}), true, 'after publication');
  assert.equal(rczControlledPayer({client_id: ''}, envOf({RENTACARZONE_CONTROLLED_USER_ID: ''})), false);
});

test('RCZ controlled mode is wired into every entry point and fulfilment', async () => {
  const read = p => readFile(new URL(`../supabase/functions/${p}`, import.meta.url), 'utf8');
  const [search, options, booking, checkout, fulfil] = await Promise.all([read('search-api/index.ts'),
    read('booking-options/index.ts'), read('create-booking-request/index.ts'), read('create_checkout_session/index.ts'),
    read('_shared/api-provider-fulfillment.ts')]);
  assert.match(search, /RENTACARZONE_CONTROLLED_ACCESS_ENABLED[\s\S]{0,400}rczControlledAccess\(admin, userId\)\)\.canBook[\s\S]{0,300}"7fe075ea-60b1-44af-8f83-a18cd269e445"[\s\S]{0,200}"partners\.api_enabled", false/);
  assert.match(options, /rczEntryAllowed\(admin,sales,user\.id,env\)/);
  assert.match(booking, /rentACarZoneControlled = await rczEntryAllowed\(admin, car\.partner, user\.id, env\)/);
  assert.match(checkout, /rczEntryAllowed\(admin,sales,user\.id,/);
  assert.match(fulfil, /rczFulfillmentAllowed\(environment,env,payer\)/);
  assert.match(fulfil, /rczOperations\(credentials,undefined,\{payer:booking\}\)/);
  assert.match(fulfil, /rczOperations\(credentials,input,\{payer:input\}\)/);
});
