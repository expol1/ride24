-- Ride24 push notifications: delivery ledger, partner dispatch for every
-- partner notification, bounded retry/recovery and diagnostics.
--
-- Scope: push only. No change to bookings, payments, refunds, vouchers,
-- integrations (Caravel, Premtimi, KayFleet, Arvent, AVIA) or e-mail.
-- Existing queueing triggers on bookings/vouchers are untouched; this adds:
--   * public.push_deliveries          — one row per notification delivery
--                                       (dedup_key UNIQUE = at-most-once send)
--   * ride24_push_claim / _finish      — atomic claim + outcome (service_role)
--   * trg_ride24_partner_push_dispatch — partner_app_notifications -> partner-push
--                                       (re-assigned bookings now notify the new
--                                       partner; previously only create-booking-request
--                                       called partner-push)
--   * ride24_push_recover()           — every 5 min: re-dispatch failed (sent=0,
--                                       <3 attempts, <1 h) and lost dispatches of
--                                       notifications created after this rollout
--   * ride24_push_delivery_health      — diagnostics view (service_role only)
--   * partner_app_unregister_device    — trims the token like the client RPC
--
-- Rollback: maintenance/2026-12-02-push-notifications.md (section Rollback).

create table if not exists public.push_deliveries (
  id uuid primary key default gen_random_uuid(),
  dedup_key text not null unique,
  audience text not null check (audience in ('client', 'partner')),
  notification_id uuid,
  booking_id uuid,
  type text not null,
  status text not null default 'claimed'
    check (status in ('claimed', 'sent', 'partial', 'failed', 'uncertain', 'skipped', 'no_devices')),
  attempts integer not null default 1,
  devices integer not null default 0,
  sent integer not null default 0,
  failed integer not null default 0,
  removed_tokens integer not null default 0,
  ttl_seconds integer,
  skip_reason text,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz
);

create index if not exists push_deliveries_status_updated_idx
  on public.push_deliveries (status, updated_at);
create index if not exists push_deliveries_booking_idx
  on public.push_deliveries (booking_id);
create index if not exists push_deliveries_notification_idx
  on public.push_deliveries (audience, notification_id);

alter table public.push_deliveries enable row level security;
revoke all on table public.push_deliveries from public, anon, authenticated;
grant select, insert, update, delete on table public.push_deliveries to service_role;

-- Atomic claim. TRUE = caller may send now. A notification is sent at most
-- once; only a delivery that certainly reached NO device (status failed,
-- sent=0) may be claimed again, at most 3 attempts, not more often than once
-- a minute. 'uncertain' (network error / timeout / FCM 5xx other than 503:
-- FCM may have accepted it), 'partial', 'sent' and a 'claimed' row left by a
-- crashed run are never re-sent.
create or replace function public.ride24_push_claim(
  p_dedup_key text,
  p_audience text,
  p_notification_id uuid,
  p_booking_id uuid,
  p_type text
) returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  if nullif(trim(p_dedup_key), '') is null then
    raise exception 'DEDUP_KEY_REQUIRED';
  end if;

  insert into public.push_deliveries(dedup_key, audience, notification_id, booking_id, type)
  values (left(trim(p_dedup_key), 200), p_audience, p_notification_id, p_booking_id, left(coalesce(p_type, ''), 50))
  on conflict (dedup_key) do nothing
  returning id into v_id;
  if v_id is not null then
    return true;
  end if;

  update public.push_deliveries
     set status = 'claimed',
         attempts = attempts + 1,
         last_error = null,
         skip_reason = null,
         finished_at = null,
         updated_at = now()
   where dedup_key = left(trim(p_dedup_key), 200)
     and status = 'failed'
     and sent = 0
     and attempts < 3
     and updated_at < now() - interval '60 seconds'
  returning id into v_id;

  return v_id is not null;
end;
$$;

create or replace function public.ride24_push_finish(
  p_dedup_key text,
  p_status text,
  p_devices integer default 0,
  p_sent integer default 0,
  p_failed integer default 0,
  p_removed integer default 0,
  p_ttl integer default null,
  p_reason text default null,
  p_error text default null
) returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  update public.push_deliveries
     set status = p_status,
         devices = coalesce(p_devices, 0),
         sent = coalesce(p_sent, 0),
         failed = coalesce(p_failed, 0),
         removed_tokens = removed_tokens + coalesce(p_removed, 0),
         ttl_seconds = p_ttl,
         skip_reason = left(p_reason, 80),
         last_error = left(p_error, 300),
         finished_at = now(),
         updated_at = now()
   where dedup_key = left(trim(p_dedup_key), 200);
$$;

revoke all on function public.ride24_push_claim(text, text, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.ride24_push_finish(text, text, integer, integer, integer, integer, integer, text, text) from public, anon, authenticated;
grant execute on function public.ride24_push_claim(text, text, uuid, uuid, text) to service_role;
grant execute on function public.ride24_push_finish(text, text, integer, integer, integer, integer, integer, text, text) to service_role;

-- Shared HTTP dispatch to client-push / partner-push (same Vault secret that
-- trg_ride24_client_push_dispatch already uses; Edge secrets are project-wide).
create or replace function public.ride24_push_http_dispatch(p_function text, p_notification_id uuid)
returns void
language plpgsql
security definer
set search_path = public, vault, net, pg_temp
as $$
declare
  v_secret text;
begin
  if p_function not in ('client-push', 'partner-push') or p_notification_id is null then
    return;
  end if;
  begin
    select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'client_push_secret' limit 1;
    if nullif(v_secret, '') is null then
      select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'partner_push_secret' limit 1;
    end if;
  exception when others then
    v_secret := null;
  end;
  if nullif(v_secret, '') is null then
    raise warning 'Ride24 push dispatch: missing client_push_secret/partner_push_secret';
    return;
  end if;

  perform net.http_post(
    url := 'https://zwyerdeuvyzgkgwglowr.supabase.co/functions/v1/' || p_function,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-ride24-push-secret', v_secret),
    body := jsonb_build_object('notification_id', p_notification_id),
    timeout_milliseconds := 15000
  );
end;
$$;

revoke all on function public.ride24_push_http_dispatch(text, uuid) from public, anon, authenticated;

-- Partner notifications -> partner-push. partner-push re-checks the booking
-- (still pending for this partner, deadline not passed) before sending, and
-- de-duplicates against the direct call from create-booking-request.
create or replace function public.ride24_partner_dispatch_push()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.ride24_push_http_dispatch('partner-push', new.id);
  return new;
exception when others then
  -- A push must never block or roll back the booking change.
  raise warning 'Ride24 partner push dispatch skipped: %', sqlerrm;
  return new;
end;
$$;

revoke all on function public.ride24_partner_dispatch_push() from public, anon, authenticated;

drop trigger if exists trg_ride24_partner_push_dispatch on public.partner_app_notifications;
create trigger trg_ride24_partner_push_dispatch
after insert on public.partner_app_notifications
for each row
execute function public.ride24_partner_dispatch_push();

-- Notifications created before this migration ran are historical (delivered,
-- or not, by the previous path and without a ledger row): never recovered.
-- The cutoff is frozen at apply time.
do $$
begin
  execute format(
    'create or replace function public.ride24_push_rollout_at() returns timestamptz language sql stable as %L',
    format('select %L::timestamptz', now()));
end;
$$;

-- Bounded recovery. Never touches notifications created before this rollout
-- (no historical sends). Freshness is re-checked by the Edge function, so a
-- recovered notification that is no longer true is skipped, not sent.
create or replace function public.ride24_push_recover(p_limit integer default 20)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_rollout constant timestamptz := public.ride24_push_rollout_at();
  v_retried integer := 0;
  v_recovered integer := 0;
  r record;
begin
  for r in
    select d.audience, d.notification_id
      from public.push_deliveries d
     where d.status = 'failed' and d.sent = 0 and d.attempts < 3
       and d.notification_id is not null
       and d.created_at > now() - interval '1 hour'
       and d.updated_at < now() - interval '2 minutes'
     order by d.updated_at
     limit greatest(1, least(p_limit, 50))
  loop
    perform public.ride24_push_http_dispatch(
      case r.audience when 'client' then 'client-push' else 'partner-push' end, r.notification_id);
    v_retried := v_retried + 1;
  end loop;

  for r in
    select 'client-push' fn, n.id from public.client_app_notifications n
     where n.created_at > greatest(v_rollout, now() - interval '1 hour')
       and n.created_at < now() - interval '3 minutes'
       and not exists (select 1 from public.push_deliveries d
                        where d.audience = 'client' and d.notification_id = n.id)
    union all
    select 'partner-push', n.id from public.partner_app_notifications n
     where n.created_at > greatest(v_rollout, now() - interval '1 hour')
       and n.created_at < now() - interval '3 minutes'
       and not exists (select 1 from public.push_deliveries d
                        where d.audience = 'partner' and d.notification_id = n.id)
     limit greatest(1, least(p_limit, 50))
  loop
    perform public.ride24_push_http_dispatch(r.fn, r.id);
    v_recovered := v_recovered + 1;
  end loop;

  delete from public.push_deliveries where created_at < now() - interval '90 days';

  return jsonb_build_object('retried', v_retried, 'recovered', v_recovered);
end;
$$;

revoke all on function public.ride24_push_recover(integer) from public, anon, authenticated;

create or replace view public.ride24_push_delivery_health
with (security_invoker = true)
as
select audience,
       type,
       status,
       coalesce(skip_reason, last_error) as reason,
       count(*) as deliveries,
       sum(sent) as messages_sent,
       sum(failed) as messages_failed,
       sum(removed_tokens) as tokens_removed,
       max(updated_at) as last_at
  from public.push_deliveries
 where created_at > now() - interval '7 days'
 group by audience, type, status, coalesce(skip_reason, last_error);

revoke all on table public.ride24_push_delivery_health from public, anon, authenticated;
grant select on table public.ride24_push_delivery_health to service_role;

-- Same trimming as client_app_unregister_device (a token with whitespace was
-- never removed on partner logout).
create or replace function public.partner_app_unregister_device(p_fcm_token text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
begin
    if auth.uid() is null then
        raise exception 'AUTH_REQUIRED';
    end if;

    delete from public.partner_app_devices
     where user_id = auth.uid()
       and fcm_token = trim(p_fcm_token);
end;
$$;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'ride24-push-recover') then
    perform cron.unschedule('ride24-push-recover');
  end if;
  perform cron.schedule('ride24-push-recover', '*/5 * * * *', 'select public.ride24_push_recover(20);');
end;
$$;
