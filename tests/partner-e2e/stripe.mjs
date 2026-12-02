import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

// Dedicated Stripe integration-account test only. Report IDs locally for reconciliation.
export async function stripeSmoke(key, transport = fetch) {
  if (!/^(sk|rk)_test_[A-Za-z0-9]+$/.test(key)) throw Error('Stripe TEST key required');
  const run = randomUUID();
  async function call(path, form, step) {
    const response = await transport('https://api.stripe.com/v1/'+path,{
      method:form?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(20000),
      headers:{Authorization:'Bearer '+key,...(form?{'Idempotency-Key':run+'-'+step}:{})},
      body:form?new URLSearchParams(form):undefined});
    if (!response.ok) throw Error('Stripe TEST HTTP '+response.status+' at '+path);
    return response.json();
  }
  const intent = await call('payment_intents',{amount:'500',currency:'pln',confirm:'true',
    'payment_method_types[]':'card',payment_method:'pm_card_visa','metadata[ride24_local_e2e]':run},'pay');
  assert.equal(intent.livemode,false);
  assert.equal(intent.status,'succeeded');
  assert.equal(intent.amount_received,500);
  console.log('Stripe TEST intent',intent.id);
  const form = {payment_intent:intent.id,amount:'500'};
  const refund = await call('refunds',form,'refund');
  assert.equal((await call('refunds',form,'refund')).id,refund.id);
  const verified = await call('refunds/'+encodeURIComponent(refund.id));
  assert.equal(verified.status,'succeeded');
  assert.equal(verified.amount,500);
  assert.equal(verified.payment_intent,intent.id);
  console.log('PASS Stripe TEST payment and replay-safe refund',verified.id);
}
