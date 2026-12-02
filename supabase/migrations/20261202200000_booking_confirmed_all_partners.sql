-- 2026-12-02 (2) — booking_confirmed for every partner, not only FAST.
-- PREPARED, NOT APPLIED. Order: deploy client-push v27 first, then this.
--
-- Why the voucher: generate-voucher writes vouchers.status='ready' only after
-- the process-specific confirmation (booking paid + paid payment row; for API
-- partners — Caravel, Arvent, AVIA, FAST — a confirmed supplier workflow with
-- a matching provider reference; Caravel additionally its supplier-confirmation
-- guard). A ready voucher is therefore the common "confirmed and documents
-- ready" signal for local and API partners.
--
-- The FAST trigger (trg_ride24_kayfleet_voucher_push) stays exactly as it is.
-- This trigger only queues the row; client-push v27 decides at delivery time
-- (CLIENT_CONFIRMED_SCOPE, default FAST only => rows of other partners are
-- recorded as skipped "CONFIRMED_SCOPE" and never sent). No historical
-- confirmations are created: only a voucher that becomes ready AFTER this
-- migration fires the trigger.

create or replace function public.ride24_queue_voucher_confirmation_push()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if new.status::text <> 'ready' or new.pdf_path is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.status::text = 'ready' and old.pdf_path is not null then
    return new; -- regeneration of an existing voucher is not a new confirmation
  end if;
  insert into public.client_app_notifications(client_id, booking_id, type)
  select b.client_id, b.id, 'booking_confirmed'
  from public.bookings b
  join public.partners p on p.id = b.partner_id
  left join public.api_booking_workflows w on w.booking_id = b.id
  where b.id = new.booking_id
    and b.partner_id <> '776e8e67-0d41-4349-801c-f48fecfdc1d5'   -- FAST: own trigger
    and b.client_id is not null
    and b.status::text = 'paid'
    and b.cancelled_at is null
    and b.manual_review is not true
    and (
      -- local partner: paid booking with a ready voucher
      (coalesce(b.provider_type, 'local') <> 'api' and coalesce(p.provider_type::text, 'local') <> 'api')
      or
      -- API partner: active integration and confirmed supplier workflow
      (p.api_enabled is true
       and b.api_status = 'confirmed' and b.api_booking_reference is not null
       and w.state = 'confirmed' and w.paid_at is not null
       and w.provider_reference = b.api_booking_reference)
    )
  on conflict (client_id, booking_id, type) where booking_id is not null do nothing;
  return new;
exception when others then
  -- A notification must never block or roll back voucher generation.
  raise warning 'Ride24 confirmation notification skipped: %', sqlerrm;
  return new;
end;
$function$;
revoke all on function public.ride24_queue_voucher_confirmation_push() from public, anon, authenticated;

drop trigger if exists trg_ride24_voucher_confirmation_push on public.vouchers;
create trigger trg_ride24_voucher_confirmation_push
after insert or update of status, pdf_path on public.vouchers
for each row execute function public.ride24_queue_voucher_confirmation_push();

-- Rollback:
--   drop trigger if exists trg_ride24_voucher_confirmation_push on public.vouchers;
--   drop function if exists public.ride24_queue_voucher_confirmation_push();
