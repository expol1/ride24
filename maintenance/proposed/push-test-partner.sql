-- PROPOSED — NOT EXECUTED. Reusable, isolated Ride24 push test partner.
-- Run only after the owner agreed on the test accounts and the phone.
--
-- Isolation:
--  * partner `active = false` and no cars/locations -> never in search, no real customer can book;
--  * test bookings are inserted directly (no create-booking-request, no Stripe, no supplier API,
--    no refunds/vouchers); reservation code R24-SBX-PUSHTEST-*, client e-mail *.invalid
--    -> sandbox marker: blocked by client-push/partner-push unless PUSH_TEST_ALLOWLIST names
--    BOTH this partner and the test client; e-mails queued by triggers go to *.invalid only;
--  * partner e-mail *.invalid (booking e-mail trigger cannot reach a real partner);
--  * remove everything with the cleanup block at the end.
--
-- Prerequisites (owner): a test partner login (created via admin-create-partner with a
-- *.invalid e-mail, or an existing test auth user) and a test client login, both used only
-- on the agreed phone. Fill the three ids below.

-- \set test_partner_user  '<auth.users.id of the test PARTNER login>'
-- \set test_client_user   '<auth.users.id of the test CLIENT login>'
-- \set test_partner_id    '<new uuid>'

-- 1) partner row (hidden)
-- insert into public.partners(id, user_id, company_name, email, provider_type, active, country, commission)
-- values (:'test_partner_id', :'test_partner_user', 'Ride24 PUSH TEST (hidden)',
--         'push-test-partner@ride24-test.invalid', 'local', false, 'PL', 0);

-- 2) Edge secrets (Dashboard -> Edge Functions -> Secrets), TEST ids only:
--    PUSH_TEST_ALLOWLIST=partner:<test_partner_id>,client:<test_client_user>
--    PARTNER_PUSH_STATUS_TEST_PARTNERS=<test_partner_id>
--    CLIENT_CONFIRMED_SCOPE=<test_partner_id>     (requires client-push v27)

-- 3) One scenario = one booking (statuses drive the existing triggers):
-- insert into public.bookings(id, client_id, partner_id, status, reservation_code, client_email,
--   pickup_location, start_date, end_date)
-- values (gen_random_uuid(), :'test_client_user', :'test_partner_id', 'pending',
--   'R24-SBX-PUSHTEST-001', 'push-test-client@ride24-test.invalid', 'TEST', current_date + 30, current_date + 33)
-- returning id;                                              -- partner: new_booking
-- update public.bookings set status = 'awaiting_payment', payment_deadline = now() + interval '2 hours'
--  where reservation_code = 'R24-SBX-PUSHTEST-001';          -- client: payment_required
-- update public.bookings set status = 'cancelled', cancelled_at = now()
--  where reservation_code = 'R24-SBX-PUSHTEST-001';          -- client: booking_cancelled, partner: cancelled

-- 4) Observe
-- select audience, type, status, skip_reason, devices, sent, failed, last_error, created_at
--   from public.push_deliveries where booking_id in
--   (select id from public.bookings where reservation_code like 'R24-SBX-PUSHTEST-%') order by created_at;

-- 5) Cleanup (also clear the three secrets)
-- delete from public.push_deliveries where booking_id in (select id from public.bookings where reservation_code like 'R24-SBX-PUSHTEST-%');
-- delete from public.client_app_notifications where booking_id in (select id from public.bookings where reservation_code like 'R24-SBX-PUSHTEST-%');
-- delete from public.partner_app_notifications where booking_id in (select id from public.bookings where reservation_code like 'R24-SBX-PUSHTEST-%');
-- delete from public.email_logs where booking_id in (select id from public.bookings where reservation_code like 'R24-SBX-PUSHTEST-%');
-- delete from public.bookings where reservation_code like 'R24-SBX-PUSHTEST-%';
--
-- OPEN POINTS to verify before running (production schema): bookings has further NOT NULL
-- columns and BEFORE triggers (set_reservation_code may overwrite the code; booking_email_queue,
-- booking_status_logger, set_booking_snapshot); check them on a Supabase branch first.
