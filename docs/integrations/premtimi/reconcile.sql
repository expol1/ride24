-- Minimal operational state in the isolated sandbox namespace.
begin;
create table if not exists premtimi_sandbox.booking_state (
  supplier_reference text primary key,
  partner_reference text not null unique,
  supplier_status text not null check (supplier_status in
    ('pending','confirmed','rejected','expired','cancelled','picked_up','completed')),
  changed_at timestamptz not null
);
create table if not exists premtimi_sandbox.poll_checkpoint (
  singleton boolean primary key check(singleton), watermark timestamptz not null
);
create or replace function public.premtimi_sandbox_observe(
  p_supplier text,p_partner text,p_status text,p_changed timestamptz)
returns boolean language sql security definer set search_path='' as $$
 with updated as (
   insert into premtimi_sandbox.booking_state as old values(p_supplier,p_partner,p_status,p_changed)
   on conflict(supplier_reference) do update set supplier_status=excluded.supplier_status,
    changed_at=excluded.changed_at where old.changed_at<excluded.changed_at and old.partner_reference=excluded.partner_reference
   returning 1)
 select exists(select 1 from updated)
$$;
create or replace function public.premtimi_sandbox_record(
  p_id bigint,p_supplier text,p_partner text,p_status text,p_changed timestamptz)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 insert into premtimi_sandbox.delivery values(p_id,p_supplier,p_partner,p_status,p_changed)
 on conflict(event_id) do nothing;
 if not found then return false; end if;
 perform public.premtimi_sandbox_observe(p_supplier,p_partner,p_status,p_changed);
 return true;
end $$;
create or replace function public.premtimi_sandbox_checkpoint(p_watermark timestamptz default null)
returns timestamptz language plpgsql security definer set search_path='' as $$
begin
 if p_watermark is not null then
   insert into premtimi_sandbox.poll_checkpoint values(true,p_watermark)
   on conflict(singleton) do update set watermark=greatest(poll_checkpoint.watermark,excluded.watermark);
 end if;
 return (select watermark from premtimi_sandbox.poll_checkpoint where singleton);
end $$;
revoke all on function public.premtimi_sandbox_observe(text,text,text,timestamptz), public.premtimi_sandbox_checkpoint(timestamptz) from public,anon,authenticated;
grant execute on function public.premtimi_sandbox_observe(text,text,text,timestamptz), public.premtimi_sandbox_checkpoint(timestamptz) to service_role;
commit;
