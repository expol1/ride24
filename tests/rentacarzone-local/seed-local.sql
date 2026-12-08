-- LOCAL ONLY seed for the Rent a Car Zone local tests (never run on production).
-- Fake users (@example.invalid), the Rent a Car Zone partner in TEST mode and
-- one other partner to prove isolation. No real customer data, no secrets.
do $$
begin
  if exists (select 1 from public.bookings where client_id not in
      ('00000000-0000-4000-8000-00000000c001','00000000-0000-4000-8000-00000000c002','00000000-0000-4000-8000-00000000c003')) then
    raise exception 'This database holds real bookings: refusing to seed (local stack only).';
  end if;
end $$;

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
 ('00000000-0000-0000-0000-000000000000','00000000-0000-4000-8000-00000000c001','authenticated','authenticated',
  'rcz-client@example.invalid', crypt('local-only-password', gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}', '{"full_name":"Test Ride24"}', now(), now()),
 ('00000000-0000-0000-0000-000000000000','00000000-0000-4000-8000-00000000c002','authenticated','authenticated',
  'rcz-partner@example.invalid', crypt('local-only-password', gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}', '{}', now(), now()),
 ('00000000-0000-0000-0000-000000000000','00000000-0000-4000-8000-00000000c003','authenticated','authenticated',
  'other-partner@example.invalid', crypt('local-only-password', gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}', '{}', now(), now())
on conflict (id) do nothing;
-- GoTrue reads these token columns as strings: empty, not NULL.
update auth.users set confirmation_token = coalesce(confirmation_token, ''), recovery_token = coalesce(recovery_token, ''),
  email_change_token_new = coalesce(email_change_token_new, ''), email_change = coalesce(email_change, '')
 where id::text like '00000000-0000-4000-8000-00000000c00_';

insert into public.profiles (id, name, phone, age, email, country, license_since) values
 ('00000000-0000-4000-8000-00000000c001','Test Ride24','+48500000000',35,'rcz-client@example.invalid','Poland','2010-01-01'),
 ('00000000-0000-4000-8000-00000000c002','RCZ Local',null,null,'rcz-partner@example.invalid',null,null),
 ('00000000-0000-4000-8000-00000000c003','Other Local',null,null,'other-partner@example.invalid',null,null)
on conflict (id) do update set name = excluded.name, phone = excluded.phone, age = excluded.age, email = excluded.email,
  country = excluded.country, license_since = excluded.license_since;

-- Rent a Car Zone: same id as production, TEST environment, enabled ONLY in this local database.
insert into public.partners (id, user_id, company_name, active, account_status, provider_type, api_provider, api_enabled, api_status,
  api_settings, currency, min_driver_age, discount_percent, commission, email, country,
  rental_terms_url, rental_rules_url)
values ('7fe075ea-60b1-44af-8f83-a18cd269e445','00000000-0000-4000-8000-00000000c002','SERMED TRADING LTD. Rent a Car Zone (LOCAL TEST)',
  true,'active','api','custom',true,'draft','{"status":"draft","configured":true,"rentacarzone_environment":"test"}','EUR',25,0,0,
  'rcz-partner@example.invalid','North Cyprus','https://example.invalid/rcz-terms','https://example.invalid/rcz-rules')
on conflict (id) do update set api_enabled = true, active = true, account_status = 'active', api_settings = excluded.api_settings;

insert into public.partners (id, user_id, company_name, active, account_status, provider_type, currency, discount_percent, commission, email, country)
values ('00000000-0000-4000-8000-0000000000aa','00000000-0000-4000-8000-00000000c003','Other partner (LOCAL TEST)',
  true,'active','local','EUR',0,15,'other-partner@example.invalid','Poland')
on conflict (id) do nothing;

-- Ercan airport (ECN) as served by the partner (location code from the TEST API).
insert into public.partner_locations (id, partner_id, external_id, country, region, city, location_name, type, active)
values ('00000000-0000-4000-8000-0000000000e1','7fe075ea-60b1-44af-8f83-a18cd269e445','ECN','North Cyprus','Nicosia','Ercan',
  'Ercan Airport (ECN)','airport',true)
on conflict (id) do nothing;

insert into public.partner_api_credentials (partner_id, api_url, auth_type, endpoints, timeout_ms)
values ('7fe075ea-60b1-44af-8f83-a18cd269e445','https://api.rentacarzone.com/partner/v1','bearer','{}',10000)
on conflict (partner_id) do update set api_url = excluded.api_url, auth_type = excluded.auth_type, endpoints = excluded.endpoints;

-- Production values read on 2026-12-07 (global margin 2 %); API payments switched on locally.
insert into public.ride24_pricing_settings (id, global_margin_percent) values (1, 2)
on conflict (id) do update set global_margin_percent = 2;
insert into public.api_payment_settings (id, enabled) values (true, true)
on conflict (id) do update set enabled = true;
