// Cancellation e-mail/push queueing: local + API partners, delayed supplier
// confirmation (polling/webhook), resync, no duplicates, no historical sends,
// existing payment/confirmation/rejection notifications unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const {PGlite}=await import(process.env.PGLITE_MODULE || '@electric-sql/pglite');

const CLIENT='10000000-0000-4000-8000-000000000001';
const LOCAL='20000000-0000-4000-8000-000000000001', API='20000000-0000-4000-8000-000000000002';
let seq=0;
const bid=()=>`30000000-0000-4000-8000-${String(++seq).padStart(12,'0')}`;

// Production definitions (2026-12-01) of the existing notification triggers.
const EXISTING=`
create function public.booking_email_queue() returns trigger language plpgsql security definer set search_path to 'public' as $f$
declare client_email text; partner_email text; partner_type text;
begin
  select coalesce(p.email, new.client_email) into client_email from public.profiles p where p.id = new.client_id;
  client_email := coalesce(client_email, new.client_email);
  select coalesce(pa.email, p.email), coalesce(pa.provider_type, 'local') into partner_email, partner_type
    from public.partners pa left join public.profiles p on p.id = pa.user_id where pa.id = new.partner_id;
  if new.status = 'pending' and partner_type = 'local' then
    insert into public.email_logs(booking_id, email, type, status) values(new.id, partner_email, 'partner_new_request', 'queued')
    on conflict (booking_id, type) where booking_id is not null and type is not null do update set email = excluded.email, status = 'queued';
  elsif new.status = 'awaiting_payment' then
    insert into public.email_logs(booking_id, email, type, status) values(new.id, client_email, 'client_payment_required', 'queued')
    on conflict (booking_id, type) where booking_id is not null and type is not null do update set email = excluded.email, status = 'queued';
  elsif new.status = 'rejected' then
    insert into public.email_logs(booking_id, email, type, status) values(new.id, client_email, 'client_booking_rejected', 'queued')
    on conflict (booking_id, type) where booking_id is not null and type is not null do update set email = excluded.email, status = 'queued';
  elsif new.status = 'paid' then
    insert into public.email_logs(booking_id, email, type, status) values(new.id, client_email, 'booking_confirmation', 'queued')
    on conflict (booking_id, type) where booking_id is not null and type is not null do update set email = excluded.email, status = 'queued';
    if partner_type = 'local' then
      insert into public.email_logs(booking_id, email, type, status) values(new.id, partner_email, 'partner_booking_confirmed', 'queued')
      on conflict (booking_id, type) where booking_id is not null and type is not null do update set email = excluded.email, status = 'queued';
    end if;
  end if;
  return new;
end $f$;
create trigger booking_email_trigger after update on public.bookings for each row when ((old.status is distinct from new.status)) execute function booking_email_queue();
create function public.ride24_client_queue_partner_decision_push() returns trigger language plpgsql security definer set search_path to 'public' as $f$
begin
  if new.client_id is null then return new; end if;
  if old.status::text is not distinct from new.status::text then return new; end if;
  if new.status::text in ('accepted', 'awaiting_payment') and old.status::text not in ('accepted', 'awaiting_payment') then
    insert into public.client_app_notifications(client_id, booking_id, type) values (new.client_id, new.id, 'payment_required')
    on conflict (client_id, booking_id, type) where booking_id is not null do nothing;
  elsif new.status::text = 'rejected' and old.status::text <> 'rejected' then
    insert into public.client_app_notifications(client_id, booking_id, type) values (new.client_id, new.id, 'booking_rejected')
    on conflict (client_id, booking_id, type) where booking_id is not null do nothing;
  end if;
  return new;
end $f$;
create trigger trg_ride24_client_partner_decision_push_queue after update of status on public.bookings for each row execute function ride24_client_queue_partner_decision_push();`;

async function db(){
  const d=new PGlite();
  await d.exec(`create role anon; create role authenticated;
  create table public.profiles(id uuid primary key, email text);
  create table public.partners(id uuid primary key, user_id uuid, email text, provider_type text);
  create table public.bookings(id uuid primary key, client_id uuid, partner_id uuid, client_email text, status text,
    provider_type text, api_status text, api_booking_reference text, cancelled_at timestamptz, refund_status text);
  create table public.email_logs(id uuid primary key default gen_random_uuid(), booking_id uuid references public.bookings(id) on delete cascade,
    email text, type text, status text, created_at timestamptz default now());
  create unique index email_logs_booking_type_uidx on public.email_logs(booking_id,type);
  create table public.client_app_notifications(id uuid primary key default gen_random_uuid(), client_id uuid,
    booking_id uuid references public.bookings(id) on delete cascade, type text, created_at timestamptz default now(),
    constraint client_app_notifications_type_check check (type = any (array['payment_required','booking_rejected','booking_confirmed'])));
  create unique index client_app_notifications_booking_type_unique on public.client_app_notifications(client_id,booking_id,type) where booking_id is not null;
  insert into public.profiles values('${CLIENT}','client@example.com');
  insert into public.partners values('${LOCAL}',null,'local@example.com','local'),('${API}',null,'api@example.com','api');`);
  await d.exec(EXISTING);
  await d.exec(await readFile(new URL('../../supabase/migrations/20261201090000_client_cancellation_notifications.sql',import.meta.url),'utf8'));
  return d;
}
async function booking(d,{api=false,ref=null,status='paid',apiStatus=null,cancelledAt=null,client=CLIENT}={}){
  const id=bid();
  await d.query(`insert into bookings values($1,$2,$3,'client@example.com',$4,$5,$6,$7,$8,null)`,
    [id,client,api?API:LOCAL,status,api?'api':'local',apiStatus,ref,cancelledAt]);
  return id;
}
const q=async(d,id)=>({
  email:(await d.query(`select type,email,status from email_logs where booking_id=$1 and type='client_booking_cancelled'`,[id])).rows,
  push:(await d.query(`select type from client_app_notifications where booking_id=$1 and type='booking_cancelled'`,[id])).rows,
});
const cancel=(d,id,extra='')=>d.query(`update bookings set status='cancelled', cancelled_at=now()${extra} where id=$1`,[id]);

test('local partner: one e-mail + one push on cancellation, never twice', async()=>{
  const d=await db(); const id=await booking(d);
  await cancel(d,id);
  let r=await q(d,id);
  assert.deepEqual(r.email,[{type:'client_booking_cancelled',email:'client@example.com',status:'queued'}]);
  assert.equal(r.push.length,1);
  await d.query(`update bookings set api_status='x', refund_status='completed' where id=$1`,[id]);
  await d.query(`update bookings set status='cancelled' where id=$1`,[id]);
  r=await q(d,id); assert.equal(r.email.length,1); assert.equal(r.push.length,1);
  // worker already sent it: a later update never re-queues
  await d.query(`update email_logs set status='sent' where booking_id=$1`,[id]);
  await d.query(`update bookings set api_status='y' where id=$1`,[id]);
  assert.equal((await q(d,id)).email[0].status,'sent');
});

test('local accepted/awaiting_payment cancellations notify too', async()=>{
  const d=await db();
  for(const s of ['accepted','awaiting_payment']){const id=await booking(d,{status:s}); await cancel(d,id);
    const r=await q(d,id); assert.equal(r.email.length,1); assert.equal(r.push.length,1);}
});

test('API partner: nothing until the supplier confirms; delayed polling/webhook confirmation notifies once', async()=>{
  const d=await db(); const id=await booking(d,{api:true,ref:'SUP-1',apiStatus:'confirmed'});
  await cancel(d,id); // local RPC first, supplier not yet confirmed
  assert.deepEqual(await q(d,id),{email:[],push:[]});
  await d.query(`update bookings set api_status='cancel_error' where id=$1`,[id]); // immediate API call failed
  assert.deepEqual(await q(d,id),{email:[],push:[]});
  await d.query(`update bookings set api_status='cancelled' where id=$1`,[id]); // status-sync / webhook 5 min later
  let r=await q(d,id); assert.equal(r.email.length,1); assert.equal(r.push.length,1);
  // resync writes the same / flips state again: no duplicates
  await d.query(`update bookings set api_status='cancelled' where id=$1`,[id]);
  await d.query(`update bookings set api_status='cancelled_state_conflict' where id=$1`,[id]);
  await d.query(`update bookings set api_status='cancelled' where id=$1`,[id]);
  r=await q(d,id); assert.equal(r.email.length,1); assert.equal(r.push.length,1);
});

test('API partner: supplier confirmed in the same step (client-cancel-booking success) notifies once', async()=>{
  const d=await db(); const id=await booking(d,{api:true,ref:'SUP-2',apiStatus:'confirmed'});
  await cancel(d,id,`, api_status='cancelled'`);
  const r=await q(d,id); assert.equal(r.email.length,1); assert.equal(r.push.length,1);
});

test('API booking never sent to the supplier (no reference) is final locally', async()=>{
  const d=await db(); const id=await booking(d,{api:true,ref:null,status:'awaiting_payment'});
  await cancel(d,id);
  const r=await q(d,id); assert.equal(r.email.length,1); assert.equal(r.push.length,1);
});

test('no historical notifications', async()=>{
  const d=await db();
  // cancelled before rollout, supplier confirmation arrives now
  const old=await booking(d,{api:true,ref:'SUP-OLD',status:'cancelled',apiStatus:'cancel_error',cancelledAt:'2026-12-01T07:45:45Z'});
  await d.query(`update bookings set api_status='cancelled' where id=$1`,[old]);
  assert.deepEqual(await q(d,old),{email:[],push:[]});
  // already-final historical rows touched by any update
  const done=await booking(d,{status:'cancelled',cancelledAt:'2026-11-20T10:00:00Z'});
  await d.query(`update bookings set refund_status='completed', status='cancelled' where id=$1`,[done]);
  assert.deepEqual(await q(d,done),{email:[],push:[]});
  // an unrelated mass update over many old cancelled rows queues nothing
  for(let i=0;i<5;i++) await booking(d,{status:'cancelled',cancelledAt:'2026-10-01T00:00:00Z'});
  await d.query(`update bookings set api_status=api_status where status='cancelled'`);
  assert.equal((await d.query(`select count(*)::int n from email_logs where type='client_booking_cancelled'`)).rows[0].n,0);
});

test('no client or not cancelled -> nothing', async()=>{
  const d=await db();
  const anon=await booking(d,{client:null}); await cancel(d,anon);
  assert.deepEqual(await q(d,anon),{email:[],push:[]});
  for(const s of ['expired','payment_expired','rejected']){const id=await booking(d,{status:'awaiting_payment'});
    await d.query(`update bookings set status=$2 where id=$1`,[id,s]); assert.deepEqual(await q(d,id),{email:[],push:[]});}
});

test('existing notifications unchanged (payment required, confirmation, rejection)', async()=>{
  const d=await db();
  const a=await booking(d,{status:'pending'});
  await d.query(`update bookings set status='awaiting_payment' where id=$1`,[a]);
  await d.query(`update bookings set status='paid' where id=$1`,[a]);
  const r=await booking(d,{status:'pending'});
  await d.query(`update bookings set status='rejected' where id=$1`,[r]);
  const emails=(await d.query(`select booking_id,type from email_logs order by type`)).rows.map(x=>x.type).sort();
  assert.deepEqual(emails,['booking_confirmation','client_booking_rejected','client_payment_required','partner_booking_confirmed']);
  const push=(await d.query(`select type from client_app_notifications order by type`)).rows.map(x=>x.type);
  assert.deepEqual(push,['booking_rejected','payment_required']);
  // the extended CHECK still accepts all earlier types and the new one only
  await assert.rejects(d.query(`insert into client_app_notifications(client_id,booking_id,type) values('${CLIENT}','${a}','something_else')`));
  await d.query(`insert into client_app_notifications(client_id,booking_id,type) values('${CLIENT}','${a}','booking_confirmed')`);
});

test('a notification failure never blocks the cancellation', async()=>{
  const d=await db(); const id=await booking(d);
  await d.exec(`alter table client_app_notifications drop constraint client_app_notifications_type_check,
    add constraint client_app_notifications_type_check check (type = 'payment_required')`);
  await cancel(d,id);
  assert.equal((await d.query(`select status from bookings where id=$1`,[id])).rows[0].status,'cancelled');
});
