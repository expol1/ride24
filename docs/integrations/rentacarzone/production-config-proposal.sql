-- Rent a Car Zone (7fe075ea-60b1-44af-8f83-a18cd269e445): PROPOSED production data changes.
-- NOT APPLIED. Run only after the owner's explicit approval, in the Supabase SQL editor,
-- as ONE transaction. Touches this partner's rows only. Keeps the partner unpublished
-- (api_enabled stays false, api_status stays draft).
--
-- Analysis of partners.commission (read-only, 2026-12-07):
--  * Column default 15. Not read by any price, fee or settlement code:
--    - SQL: calculate_booking_price() uses car_classes.partner_discount_percent and
--      get_global_platform_margin(); the only other reference is the admin view
--      v_inactive_partners (display only).
--    - Edge functions: API prices use apiPriceTotals(group, days, partners.discount_percent,
--      global platform margin). The Ride24 booking fee = rental x global margin %
--      (ride24_pricing_settings.global_margin_percent, currently 2) minus loyalty discount,
--      paid online in PLN. The rental itself is paid to the partner at pick-up.
--    - Partner panel: the field labelled "Partner commission (%)" is partners.discount_percent.
--  * Rent a Car Zone: discount_percent = 0 (correct: no discount/commission from the partner),
--    commission = 15 (legacy, unused; same as Premtimi, Avia, Caravel, Fast Rent a Car).
--  * Setting commission = 0 changes no price, fee or settlement; it aligns the record with
--    the agreement (as for Arvent). The Ride24 fee mechanism is unchanged.

begin;

-- Preconditions: the expected partner, still unpublished, credentials row without secrets.
do $$
declare p record; c record;
begin
  select id, api_enabled, api_status, discount_percent, commission into p
    from public.partners where id = '7fe075ea-60b1-44af-8f83-a18cd269e445' for update;
  if p.id is null then raise exception 'RCZ partner missing'; end if;
  if p.api_enabled is distinct from false then raise exception 'RCZ must still be unpublished'; end if;
  if p.discount_percent is distinct from 0 then raise exception 'unexpected discount_percent %', p.discount_percent; end if;
  select * into c from public.partner_api_credentials where partner_id = p.id for update;
  if c.partner_id is null then raise exception 'RCZ credentials row missing'; end if;
  if c.api_key is not null or c.api_secret is not null or c.bearer_token is not null
     or c.username is not null or c.password is not null or c.runtime_access_token is not null then
    raise exception 'RCZ credentials row unexpectedly holds a secret; stop and review';
  end if;
end $$;

-- 1. Agreement: no commission from the partner (legacy field only; no pricing effect).
--    Environment binding read by the adapter (defaults to test when absent).
update public.partners
   set commission = 0,
       api_settings = coalesce(api_settings, '{}'::jsonb) || '{"rentacarzone_environment":"test"}'::jsonb
 where id = '7fe075ea-60b1-44af-8f83-a18cd269e445'
   and api_enabled = false;

-- 2. Credentials: real base URL, Bearer auth, no template endpoints, no secrets in the DB.
--    The adapter pins the base URL and reads the key from the Edge secret
--    RENTACARZONE_API_TEST_KEY / RENTACARZONE_API_LIVE_KEY; it ignores this row's
--    endpoints and tokens. The row is aligned so admin screens show the truth.
update public.partner_api_credentials
   set api_url = 'https://api.rentacarzone.com/partner/v1',
       auth_type = 'bearer',
       endpoints = '{}'::jsonb,
       timeout_ms = 10000,
       last_error = null,
       updated_at = now()
 where partner_id = '7fe075ea-60b1-44af-8f83-a18cd269e445';

-- Verification (expect one row: commission 0, discount 0, api_enabled false, env test, bearer, no secrets).
select p.commission, p.discount_percent, p.api_enabled, p.api_status,
       p.api_settings->>'rentacarzone_environment' as environment,
       c.api_url, c.auth_type, c.endpoints,
       (c.api_key is null and c.api_secret is null and c.bearer_token is null) as no_secrets_in_db
  from public.partners p join public.partner_api_credentials c on c.partner_id = p.id
 where p.id = '7fe075ea-60b1-44af-8f83-a18cd269e445';

commit;

-- ROLLBACK (restores the values read on 2026-12-07):
-- begin;
-- update public.partners set commission = 15, api_settings = api_settings - 'rentacarzone_environment'
--  where id = '7fe075ea-60b1-44af-8f83-a18cd269e445';
-- update public.partner_api_credentials
--    set api_url = null, auth_type = 'custom_headers', timeout_ms = 10000,
--        endpoints = '{"auth":"/token","groups":"/vehicle-groups","health":"/health","search":"/search","locations":"/locations","booking_save":"/bookings","booking_cancel":"/bookings/{id}/cancel","booking_create":"/bookings","booking_status":"/bookings/{id}"}'::jsonb
--  where partner_id = '7fe075ea-60b1-44af-8f83-a18cd269e445';
-- commit;
