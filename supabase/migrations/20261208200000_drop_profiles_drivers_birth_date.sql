-- Rent a Car Zone API 1.0 (8.12.2026) accepts the driver's age: Ride24 no longer
-- collects dates of birth. Apply ONLY with apply_migration, after the code that
-- no longer reads birth_date is deployed (PR #239) and both columns are empty.
-- Never `supabase db push`. The CHECK constraints on the columns are dropped with them.
do $$
begin
  if exists (select 1 from public.profiles where birth_date is not null)
     or exists (select 1 from public.drivers where birth_date is not null) then
    raise exception 'birth_date is not empty: stop and inform the owner';
  end if;
end $$;

alter table public.profiles drop column if exists birth_date;
alter table public.drivers drop column if exists birth_date;
