import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function voucher({api,sql,root,key,secret}) {
  const headers = {Authorization:'Bearer '+key, apikey:key};
  async function local(path,options) {
    const response = await fetch(api+path,{...options,headers:{...headers,...options?.headers},
      redirect:'error',signal:AbortSignal.timeout(90000)});
    if (!response.ok) {
      const body = await response.text();
      const code = body.match(/WORKER_LIMIT|BOOT_ERROR|WORKER_ERROR|Function not found|Bad Gateway|upstream connect error|INTERNAL_SERVER_ERROR/i)?.[0];
      assert.fail(path+' returned '+response.status+' '+(code || 'request failed'));
    }
    return response;
  }
  for(const id of ['assets','vouchers']) {
    await local('/storage/v1/bucket',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id,name:id,public:false})});
  }
  const fonts = process.platform==='win32'
    ? [join(process.env.WINDIR,'Fonts','arial.ttf'),join(process.env.WINDIR,'Fonts','arialbd.ttf')]
    : process.platform==='darwin'
    ? ['/System/Library/Fonts/Supplemental/Arial.ttf','/System/Library/Fonts/Supplemental/Arial Bold.ttf']
    : ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf','/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'];
  for(const [path,file,type] of [
    ['fonts/Roboto-Regular.ttf',fonts[0],'font/ttf'],['fonts/Roboto-Medium.ttf',fonts[1],'font/ttf'],
    ['bez.png',join(root,'bez.png'),'image/png']]) {
    await local('/storage/v1/object/assets/'+path,{method:'POST',headers:{'Content-Type':type},body:await readFile(file)});
  }
  const id='12345678-1000-4000-8000-000000000001';
  sql(`insert into profiles values ('${id}','Driver E2E','voucher@example.invalid','000000000');
    insert into partners(id,company_name,currency) values('510e5ce5-60e7-4c51-82d5-0308bcf9b446','Premtimi fixture','EUR');
    insert into bookings(id,client_id,partner_id,provider_type,status,stripe_session_id,online_payment_pln,reservation_code,start_date,end_date,partner_currency,pickup_payment_partner_currency)
      values('${id}','${id}','510e5ce5-60e7-4c51-82d5-0308bcf9b446','api','awaiting_payment','cs_test_voucher',5,'R24-E2E01','2027-01-03','2027-01-06','EUR',93.98);`);
  const generate = async()=>(await local('/functions/v1/generate-voucher',{method:'POST',headers:{
    'Content-Type':'application/json','x-internal-secret':secret},body:JSON.stringify({booking_id:id})})).json();
  assert.equal((await generate()).reason,'BOOKING_NOT_PAID');
  assert.equal(sql('select count(*) from vouchers;'),'0');
  sql(`select api_record_verified_payment('${id}','cs_test_voucher','pi_fixture','evt_fixture',500,'pln');
    update api_booking_workflows set state='confirmed', provider_reference='PR-E2E' where booking_id='${id}';
    select api_finalize_confirmed('${id}');`);
  assert.equal((await generate()).existing,false);
  assert.equal((await generate()).existing,true);
  assert.equal(sql("select count(*) from vouchers where status='ready';"),'1');
  assert.equal(sql("select count(*) from email_logs where type='booking_confirmation' and status='queued';"),'1');
  const pdf = await local('/storage/v1/object/authenticated/vouchers/vouchers/R24-E2E01.pdf');
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0,5).toString(),'%PDF-');
  console.log('PASS unpaid voucher blocked, confirmed voucher PDF in private storage, one queued email after replay');
}
