import {test} from 'node:test';
import assert from 'node:assert/strict';
import {stripeSmoke} from './stripe.mjs';

test('rejects live credentials before contacting Stripe', async () => {
  await assert.rejects(stripeSmoke('sk_live_fixture',()=>assert.fail('network')),/TEST key required/);
});

test('sends one refund operation and reads its final state', async () => {
  const calls = [];
  await stripeSmoke('sk_test_fixture',async(url,request)=>{
    calls.push({url,request});
    assert.equal(request.redirect,'error');
    let body;
    if(url.endsWith('/payment_intents')) body={id:'pi_fixture',status:'succeeded',amount_received:500,livemode:false};
    else body={id:'re_fixture',status:'succeeded',payment_intent:'pi_fixture',amount:500};
    return Response.json(body);
  });
  assert.equal(calls.length,4);
  assert.equal(calls[1].request.headers['Idempotency-Key'],calls[2].request.headers['Idempotency-Key']);
  assert.equal(calls[3].request.method,'GET');
});
