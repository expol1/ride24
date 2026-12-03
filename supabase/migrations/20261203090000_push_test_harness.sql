-- 2026-12-03 — Ride24 PUSH test harness (owner's test accounts only).
--
-- Lets the owner drive every push type on dedicated TEST accounts without
-- Stripe, supplier APIs, refunds, real vouchers or e-mails:
--  * bookings are created only for the configured test partner + test client,
--    always with reservation code R24-SBX-PT-* (sandbox marker: blocked by
--    client-push/partner-push unless PUSH_TEST_ALLOWLIST names both test ids);
--  * every e-mail the existing booking triggers queue for these bookings is
--    marked 'skipped' in the same transaction (email-worker sends only 'queued');
--  * functions refuse any booking that is not such a test booking;
--  * cleanup removes all test rows. Only service_role / SQL editor may execute.
-- Configuration (one row): test partner, test client and a car class of the test partner.

create table if not exists public.ride24_push_test_accounts (
  singleton boolean primary key default true check (singleton),
  partner_id uuid not null references public.partners(id),
  client_id uuid not null,
  car_class_id uuid not null,
  updated_at timestamptz not null default now()
);
alter table public.ride24_push_test_accounts enable row level security;
revoke all on public.ride24_push_test_accounts from public, anon, authenticated;

create or replace function public.ride24_push_test_new()
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  c public.ride24_push_test_accounts;
  v_id uuid := gen_random_uuid();
begin
  select * into c from public.ride24_push_test_accounts;
  if not found then raise exception 'PUSH_TEST_NOT_CONFIGURED'; end if;
  insert into public.bookings(id, client_id, partner_id, car_class_id, status, reservation_code,
                              start_date, end_date, pickup_location)
  values (v_id, c.client_id, c.partner_id, c.car_class_id, 'pending',
          'R24-SBX-PT-' || upper(substr(replace(v_id::text, '-', ''), 1, 8)),
          current_date + 30, current_date + 33, 'PUSH TEST');
  update public.email_logs set status = 'skipped' where booking_id = v_id and status = 'queued';
  return v_id;
end;
$function$;

create or replace function public.ride24_push_test_step(p_booking uuid, p_step text)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  c public.ride24_push_test_accounts;
  b public.bookings;
begin
  select * into c from public.ride24_push_test_accounts;
  if not found then raise exception 'PUSH_TEST_NOT_CONFIGURED'; end if;
  select * into b from public.bookings where id = p_booking for update;
  if not found or b.reservation_code not like 'R24-SBX-PT-%'
     or b.partner_id <> c.partner_id or b.client_id <> c.client_id then
    raise exception 'NOT_A_PUSH_TEST_BOOKING';
  end if;
  case p_step
    when 'accept' then          -- client: payment_required
      update public.bookings set status = 'awaiting_payment', payment_deadline = now() + interval '2 hours' where id = p_booking;
    when 'reject' then          -- client: booking_rejected
      update public.bookings set status = 'rejected' where id = p_booking;
    when 'cancel' then          -- client: booking_cancelled, partner: cancelled
      update public.bookings set status = 'cancelled', cancelled_at = now() where id = p_booking;
    when 'payment_expired' then -- partner: payment_expired
      update public.bookings set status = 'payment_expired' where id = p_booking;
    when 'expire' then          -- partner: expired
      update public.bookings set status = 'expired' where id = p_booking;
    when 'pay' then             -- partner: paid (no payment row, no Stripe)
      update public.bookings set status = 'paid' where id = p_booking;
    when 'voucher' then         -- client: booking_confirmed (placeholder row, no PDF generated)
      insert into public.vouchers(booking_id, status, pdf_path, reservation_code)
      values (p_booking, 'ready', 'push-test/not-a-real-voucher.pdf', b.reservation_code);
    else
      raise exception 'UNKNOWN_STEP %', p_step;
  end case;
  update public.email_logs set status = 'skipped' where booking_id = p_booking and status = 'queued';
  return p_step;
end;
$function$;

create or replace function public.ride24_push_test_cleanup()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  c public.ride24_push_test_accounts;
  v_ids uuid[];
begin
  select * into c from public.ride24_push_test_accounts;
  if not found then raise exception 'PUSH_TEST_NOT_CONFIGURED'; end if;
  select coalesce(array_agg(id), '{}') into v_ids from public.bookings
   where reservation_code like 'R24-SBX-PT-%' and partner_id = c.partner_id and client_id = c.client_id;
  delete from public.push_deliveries where booking_id = any(v_ids);
  delete from public.vouchers where booking_id = any(v_ids);
  delete from public.bookings where id = any(v_ids);   -- notifications, e-mail logs, booking logs cascade
  return jsonb_build_object('removed_bookings', coalesce(array_length(v_ids, 1), 0));
end;
$function$;

revoke all on function public.ride24_push_test_new() from public, anon, authenticated;
revoke all on function public.ride24_push_test_step(uuid, text) from public, anon, authenticated;
revoke all on function public.ride24_push_test_cleanup() from public, anon, authenticated;

-- Rollback:
--   select public.ride24_push_test_cleanup();
--   drop function if exists public.ride24_push_test_new(), public.ride24_push_test_step(uuid, text), public.ride24_push_test_cleanup();
--   drop table if exists public.ride24_push_test_accounts;
