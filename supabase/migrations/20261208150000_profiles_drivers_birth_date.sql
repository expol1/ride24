-- Optional saved date of birth for the account owner and saved drivers.
-- Additive and nullable: no rewrite, no new table, no new policy. Existing
-- owner-only RLS on profiles/drivers covers the column; the Android app
-- selects explicit columns and is unaffected. The age column stays (APK).
-- Rollback of code never drops these columns (saved data is kept).
alter table public.profiles add column if not exists birth_date date null;
alter table public.drivers add column if not exists birth_date date null;

alter table public.profiles drop constraint if exists profiles_birth_date_range;
alter table public.profiles add constraint profiles_birth_date_range
  check (birth_date is null or birth_date >= date '1900-01-01');
alter table public.drivers drop constraint if exists drivers_birth_date_range;
alter table public.drivers add constraint drivers_birth_date_range
  check (birth_date is null or birth_date >= date '1900-01-01');

comment on column public.profiles.birth_date is 'Optional date of birth (owner-only via RLS). Used server-side for partner age checks on the pick-up day.';
comment on column public.drivers.birth_date is 'Optional date of birth of a saved driver (owner-only via RLS). Used server-side for partner age checks on the pick-up day.';
