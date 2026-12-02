import test from 'node:test';
import assert from 'node:assert/strict';
import {PREMTIMI_PARTNER_ID as id, PREMTIMI_SANDBOX_BASE as sandboxUrl, PREMTIMI_ENVIRONMENTS, approvedLiveBase,
  premtimiEnvironment, assertPremtimiIdentity, premtimiFulfillmentAllowed, assertPreparedEnvironment}
  from '../supabase/functions/_shared/premtimi-environment.mjs';
import {premtimiClient} from '../supabase/functions/_shared/premtimi-sandbox.mjs';
import {clientFor, preparePremtimi} from '../supabase/functions/_shared/premtimi-fulfillment.mjs';

// Dummy values only, never real credentials.
const liveUrl = 'https://rentacarpremtimi.com/api/partner/v1';
const keys = {PREMTIMI_SANDBOX_API_KEY: 'sbx-dummy-key', PREMTIMI_LIVE_API_KEY: 'live-dummy-key',
  PREMTIMI_LIVE_API_URL: liveUrl};
const envOf = (extra = {}) => name => ({...keys, ...extra})[name];
const sandboxCreds = {partner_id: id, api_url: sandboxUrl, premtimi_environment: 'sandbox'};
const liveCreds = {partner_id: id, api_url: liveUrl, premtimi_environment: 'live'};

test('sandbox credentials resolve only the sandbox key and host', () => {
  const e = premtimiEnvironment(sandboxCreds, envOf());
  assert.equal(e.name, 'sandbox');
  assert.equal(e.base, sandboxUrl);
  assert.equal(e.token, 'sbx-dummy-key');
  assert.equal(e.referencePrefix, 'R24-SBX-');
  assert.equal(e.webhookSecretName, 'PREMTIMI_SANDBOX_WEBHOOK_SECRET');
  // The current production row has no api_settings: still sandbox.
  assert.equal(premtimiEnvironment({partner_id: id, api_url: sandboxUrl + '/'}, envOf()).name, 'sandbox');
});

test('LIVE resolves only the LIVE key, pinned host and separate signing secret', () => {
  const e = premtimiEnvironment(liveCreds, envOf());
  assert.equal(e.name, 'live');
  assert.equal(e.token, 'live-dummy-key');
  assert.equal(e.base, liveUrl);
  assert.equal(e.provider, 'premtimi_live');
  assert.equal(e.referencePrefix, 'R24-PRM-');
  assert.notEqual(e.webhookSecretName, PREMTIMI_ENVIRONMENTS.sandbox.webhookSecretName);
});

test('the sandbox key can never be used in LIVE', () => {
  assert.throws(() => premtimiEnvironment(liveCreds, envOf({PREMTIMI_LIVE_API_KEY: undefined})), /LIVE_API_KEY_REQUIRED/);
  assert.throws(() => premtimiEnvironment(liveCreds, envOf({PREMTIMI_LIVE_API_KEY: 'sbx-dummy-key'})), /KEY_REUSED/);
  assert.throws(() => premtimiEnvironment(sandboxCreds, envOf({PREMTIMI_SANDBOX_API_KEY: 'live-dummy-key'})), /KEY_REUSED/);
});

test('declared environment, row URL and pinned URL must agree', () => {
  assert.throws(() => premtimiEnvironment({...sandboxCreds, premtimi_environment: 'live'}, envOf()), /ENVIRONMENT_MISMATCH/);
  assert.throws(() => premtimiEnvironment({...liveCreds, premtimi_environment: 'sandbox'}, envOf()), /ENVIRONMENT_MISMATCH/);
  assert.throws(() => premtimiEnvironment({...liveCreds, premtimi_environment: undefined}), /ENVIRONMENT_MISMATCH|PINNED|KEY/);
  assert.throws(() => premtimiEnvironment(liveCreds, envOf({PREMTIMI_LIVE_API_URL: undefined})), /NOT_PINNED/);
  assert.throws(() => premtimiEnvironment(liveCreds, envOf({PREMTIMI_LIVE_API_URL: 'https://api.rentacarpremtimi.com/api/partner/v1'})), /NOT_PINNED/);
  assert.throws(() => premtimiEnvironment({...liveCreds, partner_id: '00000000-0000-4000-8000-000000000001'}, envOf()), /PARTNER_MISMATCH/);
});

test('only approved LIVE API addresses are accepted', () => {
  assert.equal(approvedLiveBase(liveUrl + '/'), liveUrl);
  assert.equal(approvedLiveBase('https://api.rentacarpremtimi.com/api/partner/v1'), 'https://api.rentacarpremtimi.com/api/partner/v1');
  for (const bad of ['http://rentacarpremtimi.com/api/partner/v1', 'https://rentacarpremtimi.com.evil.example/api/partner/v1',
    'https://evilrentacarpremtimi.com/api/partner/v1', 'https://sandbox.rentacarpremtimi.com/api/partner/v1',
    'https://staging.rentacarpremtimi.com/api/partner/v1', 'https://test-api.rentacarpremtimi.com/api/partner/v1',
    'https://rentacarpremtimi.com:8443/api/partner/v1', 'https://user:pw@rentacarpremtimi.com/api/partner/v1',
    'https://rentacarpremtimi.com/api/partner/v2', 'https://rentacarpremtimi.com/api/partner/v1?x=1', 'not a url', null])
    assert.equal(approvedLiveBase(bad), null, String(bad));
  assert.throws(() => premtimiEnvironment({...liveCreds, api_url: 'https://evil.example/api/partner/v1'}, envOf()), /URL_NOT_ALLOWED/);
});

test('partner identity and reported environment are verified on ping', () => {
  const live = premtimiEnvironment(liveCreds, envOf());
  const sandbox = premtimiEnvironment(sandboxCreds, envOf());
  assert.deepEqual(assertPremtimiIdentity({data: {partner: 'ride24', environment: 'production'}}, live),
    {partner: 'ride24', environment: 'production'});
  assert.equal(assertPremtimiIdentity({data: {partner: 'ride24'}}, sandbox).environment, 'unreported');
  assert.throws(() => assertPremtimiIdentity({data: {partner: 'other'}}, live), /PARTNER_MISMATCH/);
  assert.throws(() => assertPremtimiIdentity({data: {partner: 'ride24', environment: 'sandbox'}}, live), /ENVIRONMENT_MISMATCH/);
  assert.throws(() => assertPremtimiIdentity({data: {partner: 'ride24', environment: 'live'}}, sandbox), /ENVIRONMENT_MISMATCH/);
});

test('client sends the environment key only to the environment host', async () => {
  const seen = [];
  const transport = async (url, init) => {
    seen.push([String(url), init.headers.Authorization, init.redirect]);
    return new Response(JSON.stringify({data: {partner: 'ride24'}}), {status: 200});
  };
  await premtimiClient(premtimiEnvironment(liveCreds, envOf()), transport).ping();
  await premtimiClient(premtimiEnvironment(sandboxCreds, envOf()), transport).ping();
  assert.deepEqual(seen, [[liveUrl + '/ping', 'Bearer live-dummy-key', 'error'],
    [sandboxUrl + '/ping', 'Bearer sbx-dummy-key', 'error']]);
  assert.throws(() => premtimiClient({base: liveUrl}), /ENVIRONMENT_REQUIRED/);
  assert.equal(clientFor(liveCreds, envOf()).environment.name, 'live');
});

const owner = '11111111-2222-4333-8444-555555555555';
test('paid fulfilment gates: sandbox needs Stripe TEST, LIVE needs approval, Stripe LIVE and the server-named owner', () => {
  const sandbox = premtimiEnvironment(sandboxCreds, envOf());
  const live = premtimiEnvironment(liveCreds, envOf());
  const g = (e, extra, client = owner) => premtimiFulfillmentAllowed(e, {client_id: client}, envOf(extra));
  assert.equal(g(sandbox, {PREMTIMI_SANDBOX_CHECKOUT_ENABLED: 'true', STRIPE_SECRET_KEY: 'sk_test_x'}), true);
  assert.equal(g(sandbox, {PREMTIMI_SANDBOX_CHECKOUT_ENABLED: 'true', STRIPE_SECRET_KEY: 'sk_live_x'}), false);
  assert.equal(g(sandbox, {STRIPE_SECRET_KEY: 'sk_test_x'}), false);
  const approved = {PREMTIMI_LIVE_FULFILLMENT_APPROVED: 'true', STRIPE_SECRET_KEY: 'sk_live_x',
    PREMTIMI_CONTROLLED_USER_ID: owner.toUpperCase()};
  assert.equal(g(live, approved), true);
  assert.equal(premtimiFulfillmentAllowed(live, {ride24_client_id: owner}, envOf(approved)), true, 'prepared workflow');
  assert.equal(g(live, approved, '99999999-2222-4333-8444-555555555555'), false, 'public sales closed');
  assert.equal(g(live, approved, null), false);
  assert.equal(g(live, {...approved, PREMTIMI_CONTROLLED_USER_ID: undefined}), false, 'no owner named');
  assert.equal(g(live, {...approved, PREMTIMI_LIVE_PUBLIC_SALES: 'true'}, '99999999-2222-4333-8444-555555555555'), true);
  assert.equal(g(live, {...approved, STRIPE_SECRET_KEY: 'sk_test_x'}), false, 'LIVE never with Stripe TEST');
  assert.equal(g(live, {...approved, PREMTIMI_LIVE_FULFILLMENT_APPROVED: undefined}), false);
  assert.equal(g(live, {...approved, PREMTIMI_SANDBOX_CHECKOUT_ENABLED: 'true'}), true, 'sandbox flag is irrelevant to LIVE');
});

test('a workflow prepared in one environment is never executed in the other (switch and rollback)', () => {
  const sandbox = premtimiEnvironment(sandboxCreds, envOf());
  const live = premtimiEnvironment(liveCreds, envOf());
  const sbx = {provider: 'premtimi_sandbox', request: {partner_reference: 'R24-SBX-b1'}};
  const prm = {provider: 'premtimi_live', request: {partner_reference: 'R24-PRM-b2'}};
  assertPreparedEnvironment(sbx, sandbox);
  assertPreparedEnvironment(prm, live);
  assert.throws(() => assertPreparedEnvironment(sbx, live), /ENVIRONMENT_SWITCHED/);
  assert.throws(() => assertPreparedEnvironment(prm, sandbox), /ENVIRONMENT_SWITCHED/);
  assert.throws(() => assertPreparedEnvironment({...prm, request: {partner_reference: 'R24-SBX-b2'}}, live), /ENVIRONMENT_SWITCHED/);
});

test('LIVE preparation uses the production reference and allows real customer e-mail; sandbox still requires a test driver', async () => {
  const live = premtimiEnvironment(liveCreds, envOf());
  const sandbox = premtimiEnvironment(sandboxCreds, envOf());
  const query = {pickup_at: '2026-12-25T10:00:00+01:00', return_at: '2026-12-27T10:00:00+01:00',
    pickup_location: 1, return_location: 2, border: 'none'};
  const offer = {model: 'golf', available: true, total: 93.98, currency: 'EUR', days: 2, extras: []};
  const q = {id: 'q1', booking_id: 'b1', partner_id: id, car_class_id: 'c', external_group_id: 'golf', currency: 'EUR',
    raw_response: {premtimi: {environment:'live', query, offer, extras: [], birth: '1990-01-02'},
      ride24_options: {snapshot: {partner_cents: 9398, online_pln_cents: 5000}}}};
  const booking = {id: 'b1', partner_id: id, api_quote_id: 'q1', car_class_id: 'c', partner_currency: 'EUR',
    partner_terms_snapshot: 't', partner_rules_snapshot: 'r', partners: {rental_terms_url: 't', rental_rules_url: 'r'},
    partner_net_price_snapshot: 93.98, online_payment_pln: 50, main_driver_name: 'Jan Kowalski',
    client_email: 'jan@customer.example', client_phone: '+48500100200', main_driver_license_since: '2010-05-05'};
  const api = {offers: async () => ({data: {border: 'none', offers: [offer]}})};
  const prepared = await preparePremtimi(api, booking, q, live);
  assert.equal(prepared.provider, 'premtimi_live');
  assert.equal(prepared.request.partner_reference, 'R24-PRM-b1');
  assert.equal(prepared.request.return_location, 2);
  assert.equal(prepared.request.total, 93.98);
  assert.ok(!prepared.request.extras.some(x => x.code === 'return_to_a_different_location'));
  await assert.rejects(preparePremtimi(api, booking, q, sandbox), /ACCEPTED_QUOTE_MISMATCH/);
  delete q.raw_response.premtimi.environment;
  await assert.rejects(preparePremtimi(api, booking, q, live), /ACCEPTED_QUOTE_MISMATCH/);
  await assert.rejects(preparePremtimi(api, booking, q, sandbox), /SANDBOX_TEST_DRIVER_REQUIRED/);
  await assert.rejects(preparePremtimi(api, booking, q), /ENVIRONMENT_REQUIRED/);
});

test('airport route approval belongs to a single environment, including legacy sandbox approval',async()=>{
  const {premtimiAirportRoutesEnabled}=await import('../supabase/functions/_shared/premtimi-environment.mjs');
  for(const [setting,sandbox,live] of [[undefined,false,false],['true',true,false],['sandbox',true,false],['live',false,true]]) {
    assert.equal(premtimiAirportRoutesEnabled('sandbox',()=>setting),sandbox);
    assert.equal(premtimiAirportRoutesEnabled('live',()=>setting),live);
  }
});
