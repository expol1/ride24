-- Existing client notification types stay valid; only verified FAST bookings
-- gain a new confirmation event after the PDF is ready.
alter table public.client_app_notifications
  drop constraint client_app_notifications_type_check,
  add constraint client_app_notifications_type_check
    check (type in ('payment_required','booking_rejected','booking_confirmed'));

create function public.ride24_queue_kayfleet_voucher_push()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if new.status::text <> 'ready' or new.pdf_path is null then
    return new;
  end if;
  insert into public.client_app_notifications(client_id,booking_id,type)
  select b.client_id,b.id,'booking_confirmed'
  from public.bookings b
  join public.api_booking_workflows w on w.booking_id=b.id
  where b.id=new.booking_id
    and b.partner_id='776e8e67-0d41-4349-801c-f48fecfdc1d5'
    and b.client_id is not null
    and b.status::text='paid' and b.api_status='confirmed'
    and b.manual_review is not true and b.cancelled_at is null
    and b.api_booking_reference is not null
    and w.state='confirmed' and w.paid_at is not null
    and w.provider_reference=b.api_booking_reference
    and w.prepared_quote->>'provider'='kayfleet'
  on conflict (client_id,booking_id,type) where booking_id is not null do nothing;
  return new;
end;
$function$;
revoke all on function public.ride24_queue_kayfleet_voucher_push() from public, anon, authenticated;

create trigger trg_ride24_kayfleet_voucher_push
after insert or update of status,pdf_path on public.vouchers
for each row execute function public.ride24_queue_kayfleet_voucher_push();
