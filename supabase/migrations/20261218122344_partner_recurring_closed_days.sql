create table public.partner_closed_days (
 partner_id uuid not null references public.partners(id) on delete cascade,
 month smallint not null check (month between 1 and 12),
 day smallint not null check (day between 1 and 31),
 primary key (partner_id,month,day),
 check (day <= case when month=2 then 29 when month in (4,6,9,11) then 30 else 31 end)
);
alter table public.partner_closed_days enable row level security;
revoke all on public.partner_closed_days from public, anon, authenticated;
grant select on public.partner_closed_days to anon, authenticated;
grant select,insert,update,delete on public.partner_closed_days to service_role;
create policy partner_closed_days_public_read on public.partner_closed_days for select to anon, authenticated using (true);
create function public.partner_closed_on(p_partner_id uuid,p_date date) returns boolean language sql stable security invoker set search_path='' as $$
 select exists(select 1 from public.partner_closed_days h where h.partner_id=p_partner_id and h.month=extract(month from p_date) and h.day=extract(day from p_date));
$$;
revoke all on function public.partner_closed_on(uuid,date) from public;
grant execute on function public.partner_closed_on(uuid,date) to anon,authenticated,service_role;
create function public.enforce_partner_closed_days() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if tg_op='UPDATE' then
   if new.partner_id is not distinct from old.partner_id and new.start_date is not distinct from old.start_date and new.end_date is not distinct from old.end_date then return new; end if;
 end if;
 if public.partner_closed_on(new.partner_id,new.start_date) or public.partner_closed_on(new.partner_id,new.end_date) then
   raise exception using errcode='23514', message='PARTNER_CLOSED_DATE';
 end if;
 return new;
end; $$;
revoke all on function public.enforce_partner_closed_days() from public,anon,authenticated;
grant execute on function public.enforce_partner_closed_days() to service_role;
create trigger enforce_partner_closed_days before insert or update of partner_id,start_date,end_date on public.bookings for each row execute function public.enforce_partner_closed_days();
