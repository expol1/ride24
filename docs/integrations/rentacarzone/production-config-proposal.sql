-- Rent a Car Zone (7fe075ea-60b1-44af-8f83-a18cd269e445): PROPOSED production data changes.
-- NOT APPLIED. Each part runs only after the owner's explicit approval, in the Supabase
-- SQL Editor, as ONE transaction. Touches this partner's rows only. Never `supabase db push`.
--
-- Production state read on 2026-12-07 (read-only), unchanged on re-check:
--   partners: commission 15, discount_percent 0, api_enabled false, api_status 'draft',
--             api_provider 'custom', provider_type 'api', api_settings {"status":"draft","configured":false},
--             min_driver_age 25, min_rental_days 3, currency EUR, terms/rules PDFs present
--   partner_api_credentials: api_url null, auth_type 'custom_headers', template endpoints, no secrets
--   car_classes 0, partner_locations 0, bookings 0, api_quotes 0; global margin 2 %
--
-- Analysis of partners.commission:
--  * Not read by any price, fee or settlement code (SQL calculate_booking_price() uses
--    car_classes.partner_discount_percent + get_global_platform_margin(); the admin view
--    v_inactive_partners only displays it). The admin label "Partner commission (%)" is discount_percent.
--  * The Ride24 booking fee = rental x global margin % (ride24_pricing_settings.global_margin_percent = 2)
--    minus loyalty discount, paid online in PLN (Stripe). The rental is paid to the partner at pick-up.
--  * Agreement: 0 % commission and 0 % discount. Setting commission = 0 changes no price and no fee;
--    the Ride24 booking fee mechanism stays exactly as it is.
--
-- Environment separation (enforced in code, rentacarzone-environment.mjs):
--  * partners.api_settings.rentacarzone_environment = 'test' | 'live' (absent = test) is the only switch;
--  * keys only in Edge secrets: RENTACARZONE_API_TEST_KEY (rcz_test_...) / RENTACARZONE_API_LIVE_KEY (rcz_live_...);
--    the same key in both, or a key of the wrong prefix, fails closed; the DB row never holds a key;
--  * references: TEST R24-RCZT-<booking uuid>, LIVE R24-RCZ-<booking uuid>;
--  * TEST offers are never shown on the production project (rczOffersVisible); TEST checkout is blocked there.

-- =====================================================================================
-- PART A - before launch (safe now; keeps the partner unpublished, environment TEST)
-- =====================================================================================
begin;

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

-- A1. Agreement: 0 % commission (legacy field, no pricing effect), discount stays 0.
--     Environment binding: TEST until the controlled LIVE booking (Part B).
update public.partners
   set commission = 0,
       api_settings = coalesce(api_settings, '{}'::jsonb) || '{"rentacarzone_environment":"test"}'::jsonb
 where id = '7fe075ea-60b1-44af-8f83-a18cd269e445'
   and api_enabled = false;

-- A2. Credentials row aligned with what the adapter really uses (display only: the adapter pins the
--     host and reads keys from Edge secrets; endpoints and tokens in this row are ignored).
update public.partner_api_credentials
   set api_url = 'https://api.rentacarzone.com/partner/v1',
       auth_type = 'bearer',
       endpoints = '{}'::jsonb,
       timeout_ms = 9000,
       last_error = null,
       updated_at = now()
 where partner_id = '7fe075ea-60b1-44af-8f83-a18cd269e445';

-- Verification (one row: 0, 0, false, draft, test, bearer, {}, 9000, true).
select p.commission, p.discount_percent, p.api_enabled, p.api_status,
       p.api_settings->>'rentacarzone_environment' as environment,
       c.api_url, c.auth_type, c.endpoints, c.timeout_ms,
       (c.api_key is null and c.api_secret is null and c.bearer_token is null
        and c.username is null and c.password is null and c.runtime_access_token is null) as no_secrets_in_db
  from public.partners p join public.partner_api_credentials c on c.partner_id = p.id
 where p.id = '7fe075ea-60b1-44af-8f83-a18cd269e445';

commit;

-- Rollback of Part A (restores the values read on 2026-12-07):
-- begin;
-- update public.partners set commission = 15, api_settings = api_settings - 'rentacarzone_environment'
--  where id = '7fe075ea-60b1-44af-8f83-a18cd269e445';
-- update public.partner_api_credentials
--    set api_url = null, auth_type = 'custom_headers', timeout_ms = 10000,
--        endpoints = '{"auth":"/token","groups":"/vehicle-groups","health":"/health","search":"/search","locations":"/locations","booking_save":"/bookings","booking_cancel":"/bookings/{id}/cancel","booking_create":"/bookings","booking_status":"/bookings/{id}"}'::jsonb
--  where partner_id = '7fe075ea-60b1-44af-8f83-a18cd269e445';
-- commit;

-- Locations and vehicle classes are NOT written by SQL. They come from the partner API through the
-- admin panel (api-partner-admin: "Test połączenia" -> "Synchronizuj"), after the RCZ functions are
-- deployed and the Edge secret of the current environment exists. The sync withholds every class
-- whose offer does not state CDW + max EUR 200 excess, so it fails ("API nie zwróciło poprawnych grup
-- pojazdów") until the partner fixes the API. Synced rows stay invisible while api_enabled = false.

-- =====================================================================================
-- PART B - switch to LIVE for the ONE controlled LIVE booking (separate approval, after
--          RENTACARZONE_API_LIVE_KEY is set). Still unpublished: api_enabled stays false.
-- =====================================================================================
-- Also opens the DB switch of the controlled mode (rentacarzone-controlled-access.mjs). It works only
-- together with the Edge secrets RENTACARZONE_ENABLED=true, RENTACARZONE_CONTROLLED_ACCESS_ENABLED=true and
-- RENTACARZONE_CONTROLLED_USER_ID=<owner's auth user id, role admin>; nobody else sees the partner.
-- begin;
-- update public.partners
--    set api_settings = api_settings || '{"rentacarzone_environment":"live","rentacarzone_controlled_live":true}'::jsonb
--  where id = '7fe075ea-60b1-44af-8f83-a18cd269e445' and api_enabled = false
--    and api_settings->>'rentacarzone_environment' = 'test';
-- select api_enabled, api_settings->>'rentacarzone_environment', api_settings->>'rentacarzone_controlled_live'
--   from public.partners where id = '7fe075ea-60b1-44af-8f83-a18cd269e445';   -- false | live | true
-- commit;
-- Then: admin panel "Test połączenia" + "Synchronizuj" again (LIVE locations/classes replace TEST ones).
-- Kill switch (instant, controlled mode only):
-- update public.partners set api_settings = api_settings || '{"rentacarzone_controlled_live":false}'::jsonb
--  where id = '7fe075ea-60b1-44af-8f83-a18cd269e445';
-- Rollback of Part B: set "rentacarzone_environment":"test","rentacarzone_controlled_live":false.

-- =====================================================================================
-- PART C - certification marker, ONLY after the controlled LIVE booking passed every check
--          (payment, partner confirmation, voucher, cancellation, refund). Required by the admin
--          "activate" gate together with LIVE, RENTACARZONE_ENABLED, RENTACARZONE_LIVE_FULFILLMENT_APPROVED
--          and a sk_live_ Stripe key. Publication itself = the admin "Aktywuj" action (separate approval).
-- =====================================================================================
-- begin;
-- update public.partners
--    set api_settings = api_settings || jsonb_build_object('rentacarzone_certified', true,
--          'rentacarzone_certified_at', now(), 'rentacarzone_certified_booking', '<Ride24 booking id>',
--          'rentacarzone_controlled_live', false)
--  where id = '7fe075ea-60b1-44af-8f83-a18cd269e445' and api_settings->>'rentacarzone_environment' = 'live';
-- commit;
