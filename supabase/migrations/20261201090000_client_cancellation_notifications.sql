-- Client e-mail + push after an EFFECTIVE booking cancellation, for every
-- partner (local and API). Uses the existing queues: email_logs (email-worker)
-- and client_app_notifications (-> client-push via trg_ride24_client_push_dispatch).
--
-- Effective cancellation:
--   * local partner / API booking never sent to the supplier: status='cancelled';
--   * API booking with a supplier reference: status='cancelled' AND the supplier
--     confirmed it (api_status='cancelled'), whenever that confirmation arrives
--     (client-cancel-booking, api-booking-status-sync polling or a webhook).
-- Fires once, on the transition into the effective state. Idempotent through
-- the existing unique indexes (booking_id,type) / (client_id,booking_id,type).
-- No historical notifications: rows already cancelled before the rollout
-- (cancelled_at < 2026-12-01 08:00 UTC) are ignored.
-- Existing triggers/functions (payment, confirmation, rejection) are untouched.

alter table public.client_app_notifications
  drop constraint client_app_notifications_type_check,
  add constraint client_app_notifications_type_check
    check (type = any (array['payment_required','booking_rejected','booking_confirmed','booking_cancelled']::text[]));

create or replace function public.ride24_queue_client_cancellation_notifications()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_new_effective boolean;
  v_old_effective boolean;
  v_email text;
begin
  if new.client_id is null or new.status::text is distinct from 'cancelled' then
    return new;
  end if;

  v_new_effective := not (coalesce(new.provider_type, 'local') = 'api'
                          and new.api_booking_reference is not null)
                     or new.api_status = 'cancelled';
  if not v_new_effective then
    return new;
  end if;

  v_old_effective := old.status::text = 'cancelled'
    and (not (coalesce(old.provider_type, 'local') = 'api'
              and old.api_booking_reference is not null)
         or old.api_status = 'cancelled');
  if v_old_effective then
    return new;
  end if;

  -- A booking that was already cancelled before the rollout and only now gets
  -- its supplier confirmation is historical: no notification.
  if old.status::text = 'cancelled'
     and (new.cancelled_at is null or new.cancelled_at < timestamptz '2026-12-01 08:00:00+00') then
    return new;
  end if;

  select coalesce(p.email, new.client_email) into v_email
    from public.profiles p where p.id = new.client_id;
  v_email := coalesce(v_email, new.client_email);

  insert into public.email_logs(booking_id, email, type, status)
  values (new.id, v_email, 'client_booking_cancelled', 'queued')
  on conflict (booking_id, type) do nothing;

  insert into public.client_app_notifications(client_id, booking_id, type)
  values (new.client_id, new.id, 'booking_cancelled')
  on conflict (client_id, booking_id, type) where booking_id is not null do nothing;

  return new;
exception when others then
  -- A notification must never block or roll back a cancellation.
  raise warning 'Ride24 cancellation notification skipped: %', sqlerrm;
  return new;
end;
$$;

revoke all on function public.ride24_queue_client_cancellation_notifications() from public, anon, authenticated;

drop trigger if exists trg_ride24_client_cancellation_notifications on public.bookings;
create trigger trg_ride24_client_cancellation_notifications
after update of status, api_status on public.bookings
for each row
execute function public.ride24_queue_client_cancellation_notifications();
