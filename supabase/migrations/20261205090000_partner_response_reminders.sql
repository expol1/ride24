-- 2026-12-05 — Server-side partner reminders: 2 h and 30 min before the response deadline
-- (bookings.partner_response_deadline) of a still pending request.
--
-- Uses the existing pipeline only: a row in partner_app_notifications (types response_reminder_2h /
-- response_reminder_30m) -> trg_ride24_partner_push_dispatch -> partner-push (freshness, TTL bounded by the
-- deadline, push_deliveries ledger, recovery cron, diagnostics). Works without opening the app.
--
-- Scope (ride24_push_settings.partner_response_reminders):
--   'off' | 'all' | comma separated partner ids. Initial value: the owner's test partner only, so partners
--   still on app versions without reminder support are not affected until partner 1.0.12 is released.
--
-- Safety: never for a booking that is not pending, past its deadline, of a non-local partner, of a partner
-- without an app account, or created after the stage time (no "2 h left" for a request made with 1 h left).
-- One row per booking/stage (unique index) -> at most one push per stage.

alter table public.partner_app_notifications
  drop constraint if exists partner_app_notifications_type_check,
  add constraint partner_app_notifications_type_check
    check (type = any (array['new_booking','paid','cancelled','expired','payment_expired','generic',
                             'response_reminder_2h','response_reminder_30m']::text[]));

create table if not exists public.ride24_push_settings (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);
alter table public.ride24_push_settings enable row level security;
revoke all on public.ride24_push_settings from public, anon, authenticated;

insert into public.ride24_push_settings(key, value)
values ('partner_response_reminders', '897a5337-3584-4f10-9f55-47c4bc08cb85')
on conflict (key) do nothing;

create or replace function public.ride24_partner_response_reminders(p_now timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_scope text;
  v_all boolean;
  v_ids text[];
  v_2h integer := 0;
  v_30m integer := 0;
begin
  select lower(trim(value)) into v_scope from public.ride24_push_settings where key = 'partner_response_reminders';
  v_scope := coalesce(v_scope, 'off');
  if v_scope in ('', 'off') then
    return jsonb_build_object('scope', 'off', 'reminder_2h', 0, 'reminder_30m', 0);
  end if;
  v_all := v_scope = 'all';
  v_ids := string_to_array(replace(v_scope, ' ', ''), ',');

  with cand as (
    select b.id, b.partner_id, b.partner_response_deadline as d, b.created_at
      from public.bookings b
      join public.partners p on p.id = b.partner_id
     where b.status::text = 'pending'
       and coalesce(p.provider_type::text, 'local') = 'local'
       and p.user_id is not null
       and b.partner_response_deadline is not null
       and b.partner_response_deadline > p_now
       and b.partner_response_deadline <= p_now + interval '2 hours'
       and (v_all or p.id::text = any(v_ids))
  ), ins2 as (
    insert into public.partner_app_notifications(partner_id, booking_id, type)
    select partner_id, id, 'response_reminder_2h' from cand
     where d > p_now + interval '30 minutes'                 -- 2 h stage window: (30 min, 2 h]
       and created_at <= d - interval '2 hours'
    on conflict (partner_id, booking_id, type) where booking_id is not null do nothing
    returning 1
  ), ins30 as (
    insert into public.partner_app_notifications(partner_id, booking_id, type)
    select partner_id, id, 'response_reminder_30m' from cand
     where d <= p_now + interval '30 minutes'                -- 30 min stage window: (0, 30 min]
       and created_at <= d - interval '30 minutes'
    on conflict (partner_id, booking_id, type) where booking_id is not null do nothing
    returning 1
  )
  select (select count(*) from ins2), (select count(*) from ins30) into v_2h, v_30m;

  return jsonb_build_object('scope', case when v_all then 'all' else 'partners' end,
                            'reminder_2h', v_2h, 'reminder_30m', v_30m);
end;
$function$;
revoke all on function public.ride24_partner_response_reminders(timestamptz) from public, anon, authenticated;

-- every 5 minutes (a reminder arrives at most ~5 min after the stage time)
select cron.unschedule('ride24-partner-response-reminders')
 where exists (select 1 from cron.job where jobname = 'ride24-partner-response-reminders');
select cron.schedule('ride24-partner-response-reminders', '*/5 * * * *',
                     $$select public.ride24_partner_response_reminders()$$);

-- Rollback:
--   select cron.unschedule('ride24-partner-response-reminders');
--   drop function if exists public.ride24_partner_response_reminders(timestamptz);
--   update public.ride24_push_settings set value = 'off' where key = 'partner_response_reminders';
--   (constraint may keep the two extra allowed types; harmless)
