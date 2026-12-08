-- Rent a Car Zone (partner 7fe075ea-60b1-44af-8f83-a18cd269e445) signed webhook inbox.
-- Isolated schema. No raw payload, driver data or credentials are stored.
-- PROPOSAL: not applied to production. Apply only with the owner's approval.
create schema if not exists rentacarzone;
revoke all on schema rentacarzone from public, anon, authenticated;
grant usage on schema rentacarzone to service_role;

-- One row per supplier delivery id (X-Rcz-Delivery). Retries carry the same id.
create table rentacarzone.delivery (
  delivery_id text primary key check (delivery_id ~ '^[A-Za-z0-9_-]{8,100}$'),
  event_type text not null check (event_type in ('booking.created','booking.confirmed','booking.updated',
    'booking.cancelled','booking.started','booking.completed','booking.no_show','ping')),
  booking_number text check (booking_number ~ '^[A-Za-z0-9-]{1,40}$'),
  partner_reference text check (partner_reference ~* '^R24-RCZT?-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  supplier_status text check (supplier_status in ('pending','confirmed','active','completed','cancelled','no_show')),
  environment text check (environment in ('test','live')),
  changed_by text,
  event_created_at timestamptz not null,
  received_at timestamptz not null default now(),
  disposition text not null default 'received'
);
alter table rentacarzone.delivery enable row level security;
revoke all on rentacarzone.delivery from public, anon, authenticated;
grant select, insert, update on rentacarzone.delivery to service_role;
create index rentacarzone_delivery_ref_idx on rentacarzone.delivery(partner_reference, event_created_at desc);

-- Newest supplier state per booking. Out-of-order messages never overwrite a newer one.
create table rentacarzone.booking_state (
  booking_number text primary key,
  partner_reference text not null unique,
  ride24_booking_id uuid,
  environment text not null check (environment in ('test','live')),
  supplier_status text not null,
  event_created_at timestamptz not null,
  delivery_id text not null,
  needs_verification boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table rentacarzone.booking_state enable row level security;
revoke all on rentacarzone.booking_state from public, anon, authenticated;
grant select, insert, update on rentacarzone.booking_state to service_role;

create function public.rentacarzone_record_webhook(
  p_delivery text, p_event text, p_booking_number text, p_partner_reference text, p_status text,
  p_environment text, p_changed_by text, p_created timestamptz
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  v_booking uuid;
  v_state record;
  v_disposition text;
  v_terminal constant text[] := array['cancelled','completed','no_show'];
begin
  if p_delivery is null or p_delivery !~ '^[A-Za-z0-9_-]{8,100}$' or p_created is null or
     p_event not in ('booking.created','booking.confirmed','booking.updated','booking.cancelled',
       'booking.started','booking.completed','booking.no_show','ping') then
    raise exception 'INVALID_RCZ_EVENT' using errcode = '22023';
  end if;
  if p_event <> 'ping' and (p_partner_reference is null
     or p_partner_reference !~* '^R24-RCZT?-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     or p_booking_number !~ '^[A-Za-z0-9-]{1,40}$'
     or p_status not in ('pending','confirmed','active','completed','cancelled','no_show')
     or p_environment not in ('test','live')
     or (p_environment = 'test') <> (upper(p_partner_reference) like 'R24-RCZT-%')) then
    raise exception 'INVALID_RCZ_EVENT' using errcode = '22023';
  end if;

  -- Deduplication: the same delivery id is handled once.
  insert into rentacarzone.delivery(delivery_id, event_type, booking_number, partner_reference, supplier_status,
    environment, changed_by, event_created_at)
  values (p_delivery, p_event, p_booking_number, p_partner_reference, p_status, p_environment,
    left(p_changed_by, 20), p_created)
  on conflict (delivery_id) do nothing;
  if not found then return jsonb_build_object('disposition', 'duplicate'); end if;
  if p_event = 'ping' then
    update rentacarzone.delivery set disposition = 'ping' where delivery_id = p_delivery;
    return jsonb_build_object('disposition', 'ping');
  end if;

  -- Partner isolation: only a Ride24 booking of THIS partner is ever linked.
  select b.id into v_booking from public.bookings b
  where b.id = substring(p_partner_reference from '([0-9a-fA-F-]{36})$')::uuid
    and b.partner_id = '7fe075ea-60b1-44af-8f83-a18cd269e445'::uuid;

  select * into v_state from rentacarzone.booking_state s where s.booking_number = p_booking_number for update;
  if found and v_state.partner_reference <> p_partner_reference then
    v_disposition := 'reference_conflict';
  elsif found and v_state.event_created_at >= p_created then
    -- Out of order or repeated: the stored state is newer. Keep it.
    v_disposition := 'older_observation';
  elsif found and v_state.supplier_status = any(v_terminal) and p_status <> v_state.supplier_status then
    -- A terminal state followed by a different one is contradictory. Do not
    -- apply it: the dispatcher re-reads GET /bookings/{number} (the truth).
    update rentacarzone.booking_state set needs_verification = true, updated_at = now()
      where booking_number = p_booking_number;
    v_disposition := 'verify';
  else
    insert into rentacarzone.booking_state(booking_number, partner_reference, ride24_booking_id, environment,
      supplier_status, event_created_at, delivery_id)
    values (p_booking_number, p_partner_reference, v_booking, p_environment, p_status, p_created, p_delivery)
    on conflict (booking_number) do update set supplier_status = excluded.supplier_status,
      event_created_at = excluded.event_created_at, delivery_id = excluded.delivery_id,
      ride24_booking_id = coalesce(rentacarzone.booking_state.ride24_booking_id, excluded.ride24_booking_id),
      needs_verification = false, updated_at = now();
    v_disposition := case when v_booking is null then 'unmatched' else 'wake' end;
  end if;
  update rentacarzone.delivery set disposition = v_disposition where delivery_id = p_delivery;
  return jsonb_build_object('disposition', v_disposition,
    'booking_id', case when v_disposition in ('wake','verify') then v_booking else null end);
end $$;
revoke all on function public.rentacarzone_record_webhook(text,text,text,text,text,text,text,timestamptz) from public, anon, authenticated;
grant execute on function public.rentacarzone_record_webhook(text,text,text,text,text,text,text,timestamptz) to service_role;
