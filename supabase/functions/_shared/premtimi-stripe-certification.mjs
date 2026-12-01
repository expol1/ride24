// Service-role-only certification of the two fixed supplier fixtures in Stripe test mode.
// Recovered from deployed premtimi-sandbox-certification v12 (was not committed in 11ffef8).
import {advanceApiPayment} from './api-payment-flow.mjs';
import {receipt} from './premtimi-fulfillment.mjs';

export async function stripeCertification(api,key) {
  if (!/^(sk|rk)_test_/.test(key??'')) throw Error('STRIPE_TEST_KEY_REQUIRED');
  async function stripe(path,form,idempotency) {
    const headers={Authorization:'Bearer '+key};
    if(form) headers['Content-Type']='application/x-www-form-urlencoded';
    if(idempotency) headers['Idempotency-Key']=idempotency;
    const res=await fetch('https://api.stripe.com/v1/'+path,{method:form?'POST':'GET',headers,
      body:form?new URLSearchParams(form):undefined,redirect:'error',signal:AbortSignal.timeout(12000)});
    const data=await res.json();
    if(!res.ok) throw Error('STRIPE_TEST_'+res.status+'_'+(data.error?.code||data.error?.type||'FAILED'));
    if(data.livemode===true) throw Error('STRIPE_TEST_MODE_MISMATCH');
    return data;
  }
  const results=[];
  for(const [ref,expected] of [['PR-2026-0002','confirmed'],['PR-2026-0003','rejected']]) {
    const row=(await api.booking(ref)).data;
    if(row.status!==expected) throw Error('FIXTURE_STATUS_CHANGED');
    const ctx='premtimi-pr200-test-'+ref;
    // A fixed synthetic PLN booking fee. No customer or financial objects from live mode.
    const intent=await stripe('payment_intents',{amount:'500',currency:'pln',confirm:'true',
      'payment_method_types[]':'card',payment_method:'pm_card_visa','metadata[ride24_certification]':ctx},ctx+'-intent-v1');
    if(intent.livemode!==false||intent.status!=='succeeded'||intent.amount_received!==500) throw Error('TEST_INTENT_NOT_PAID');
    const request={partner_reference:row.partner_reference,model:row.model.code,total:93.98,currency:'EUR',
      border:'none',pickup_at:'2026-12-25T10:00:00+01:00',return_at:'2026-12-27T10:00:00+01:00',
      pickup_location:row.pickup_location,return_location:row.return_location,extras:[]};
    let state={state:'provider_pending',provider_reference:ref,paid_at:new Date().toISOString(),payment_intent:intent.id,
      prepared_quote:{provider:'premtimi_sandbox'}};
    let finalized=0,notices=0,verifiedRefund=null;
    const deps={get:()=>state,move:(_id,from,patch)=>state.state===from?(state={...state,...patch}):null,
      status:()=>receipt(row,request),finalize:()=>finalized++,refundNotice:()=>notices++,
      refund:async()=>{
        const refund=await stripe('refunds',{payment_intent:intent.id,amount:'500','metadata[ride24_certification]':ctx},ctx+'-refund-v1');
        verifiedRefund=await stripe('refunds/'+encodeURIComponent(refund.id));
        if(verifiedRefund.payment_intent!==intent.id||verifiedRefund.amount!==500||verifiedRefund.status!=='succeeded')
          throw Error('TEST_REFUND_UNVERIFIED');
        return verifiedRefund;
      }};
    await advanceApiPayment(deps,ref);
    if(state.state==='refund_pending') await advanceApiPayment(deps,ref);
    if(state.state!==(expected==='confirmed'?'confirmed':'refunded')) throw Error('WORKFLOW_STATE_UNEXPECTED');
    results.push({reference:ref,mode:'test',intent:intent.id,amountPln:5,state:state.state,
      refund:verifiedRefund?.id??null,finalizeCalls:finalized,notificationCalls:notices});
  }
  return results;
}
