begin;
do $$
declare
  booking uuid := gen_random_uuid();
  session_id text := 'cs_test_' || booking;
  intent text := 'pi_local_' || booking;
  event_id text := 'evt_local_' || booking;
begin
  insert into bookings(id,provider_type,status,stripe_session_id,online_payment_pln)
    values(booking,'api','awaiting_payment',session_id,5.00);
  perform api_record_verified_payment(booking,session_id,intent,event_id,500,'pln');
  perform api_record_verified_payment(booking,session_id,intent,event_id,500,'pln');
  if (select count(*) from payments where booking_id=booking) <> 1
     or (select state from api_booking_workflows where booking_id=booking) is distinct from 'paid'
     or api_finalize_confirmed(booking) then
    raise exception 'Unexpected payment replay or premature confirmation';
  end if;
  update api_booking_workflows set state='revalidating' where booking_id=booking;
  if api_claim_paid_dispatch(booking,'{"provider":"premtimi_sandbox"}') is null
     then raise exception 'Missing dispatch claim'; end if;
  if api_claim_paid_dispatch(booking,'{}') is not null then raise exception 'Duplicate dispatch'; end if;
  update api_booking_workflows set state='confirmed', provider_reference='PR-E2E'
    where booking_id=booking;
  if not api_finalize_confirmed(booking) then raise exception 'Confirmation missing'; end if;
  if (select status from bookings where id=booking) is distinct from 'paid' then
    raise exception 'Wrong final booking status';
  end if;
end $$;
rollback;
