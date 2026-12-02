# 2026-12-02 — Push notifications audit and fix (clients + partners)

Branch `fix/push-notifications-20261202`, PR #218. Scope: **push only**. No change to
bookings, payments, refunds, vouchers, e-mail, `create-booking-request` or any provider
integration (Caravel, Premtimi — not activated —, KayFleet, Arvent, AVIA).

## Status

| Step | State |
|---|---|
| Audit (production read-only) | done |
| Code + migration on branch | done (commits `ce9b18b` … `a7f3583`) |
| Local regression (full CI list) | main 625 → branch 646 tests, 0 fail (1 pre-existing skip) |
| Isolated E2E (PGlite + real handlers + mocked FCM) | 12/12 |
| GitHub CI (PR #218) | green: tests + Deno check (incl. partner-push) |
| Migration dry-run on production (`BEGIN … ROLLBACK`) | OK, verified nothing persisted |
| **Production deploy** | **NOT DONE — blocked by the session permission guard; awaiting owner approval** |

## Audit findings (production 2026-12-02)

1. `partner-push` v20 sent without `android.ttl` → FCM default 28 days; an expired request can appear days later.
2. `partner-push` is called only by `create-booking-request` (`new_booking`). `partner_app_notifications`
   rows (reassignment `new_booking`, `paid`, `cancelled`, `expired`, `payment_expired`) have no dispatcher →
   **a booking re-assigned to another partner never notifies the new partner**.
3. No delivery-time state check for `new_booking`, `payment_required`, `booking_rejected`.
4. `client-push` did not verify the booking owner for `payment_required` / `booking_rejected`.
5. No delivery record; the 2026-12-01 runbook marks manual re-dispatch as "not idempotent".
6. Partner devices were not bound to the partner account's current user (account hand-over).
7. `partner_app_unregister_device` does not trim the token (the client RPC does).
8. No sandbox guard in either function.
9. No deep-link keys, no collapse key / notification tag.
10. `partner-push` source was not in the repository.

Data snapshot (no PII): 11 partner devices (11 of 33 local partners), 0 user/partner mismatches,
30 client devices (23 not refreshed for 60+ days — FCM cleans them on first send), no token present
in both tables, 0 sandbox bookings in `bookings`.

## What changes

- `supabase/migrations/20261202160000_push_delivery_reliability.sql`
  - `push_deliveries` ledger (RLS on, service_role only), `ride24_push_claim` / `ride24_push_finish`
    (at-most-once; retry only if **certainly no** device was reached; ≤3 attempts; ≥60 s apart).
  - Ambiguous FCM outcome (network error, 10 s timeout, HTTP 500/502/504) → status `uncertain`:
    never retried in-call, never claimed again, never recovered (FCM may already have delivered).
    In-call retry only for 429/503 (FCM did not accept the message).
  - `trg_ride24_partner_push_dispatch` on `partner_app_notifications` → `partner-push {notification_id}`.
  - `ride24_push_recover()` + cron `ride24-push-recover` (`*/5`): retries failed deliveries (<1 h) and
    re-dispatches notifications with no ledger row (3 min – 1 h old, created **after** the migration;
    cutoff frozen at apply time by `ride24_push_rollout_at()`). Deletes ledger rows > 90 days.
  - `ride24_push_delivery_health` view (7 days; service_role only).
  - `partner_app_unregister_device` trims the token.
- `client-push` v26 / `partner-push` v21 (+ `_shared/push-delivery.mjs`, `_shared/push-tracking.mjs`).
  Partner status types other than `new_booking` stay **off** until `PARTNER_PUSH_STATUS_TYPES` is set
  (partner app renders data-only messages itself; not accepted on a device yet).

## Deployment runbook (order matters)

1. Deploy `partner-push` v21 — files `partner-push/index.ts`, `_shared/push-delivery.mjs`,
   `_shared/push-tracking.mjs`; `verify_jwt=false`.
2. Deploy `client-push` v26 — files `client-push/index.ts`, `_shared/client-cancellation-notice.mjs`,
   `_shared/push-delivery.mjs`, `_shared/push-tracking.mjs`; `verify_jwt=false`.
   Between 1–2 and 3 the functions run without the ledger (logged `push-ledger claim unavailable`,
   fail-open = previous behaviour plus freshness checks).
3. Dry-run smoke (no FCM call, no ledger row) — pick existing ids, never real sends:
   ```sql
   select net.http_post(
     url := 'https://zwyerdeuvyzgkgwglowr.supabase.co/functions/v1/client-push',
     headers := jsonb_build_object('Content-Type','application/json','x-ride24-push-secret',
       (select decrypted_secret from vault.decrypted_secrets where name='client_push_secret')),
     body := jsonb_build_object('notification_id','<client_app_notifications.id>','dry_run',true));
   -- same for partner-push with a partner_app_notifications.id
   select id, status_code, content from net._http_response order by id desc limit 2;
   ```
   Expected: `200` with `dry_run:true` (or `skipped` with a reason such as `STALE_STATUS` for old rows).
   Also check a wrong secret → `401`.
4. Apply the migration (`apply_migration` name `push_delivery_reliability`).
5. Verify:
   ```sql
   select to_regclass('public.push_deliveries'), public.ride24_push_rollout_at();
   select jobname, schedule, active from cron.job where jobname = 'ride24-push-recover';
   select * from public.ride24_push_delivery_health;          -- after the next real event
   select status, return_message from cron.job_run_details
    where jobid = (select jobid from cron.job where jobname='ride24-push-recover')
    order by start_time desc limit 3;                         -- {"retried":0,"recovered":0} when idle
   ```
6. Watch Edge logs for `push-ledger`, `FCM client send failed`, `partner-push FCM send failed` for 24 h.

## Rollback

Functions (each takes effect immediately; sources in `maintenance/backups/push-20261202/`):
- `partner-push` → redeploy `partner-push-v20/index.ts` as entrypoint `index.ts`, `verify_jwt=false`.
- `client-push` → redeploy `client-push-v25/index.ts` as `client-push/index.ts` +
  `client-push-v25/client-cancellation-notice.mjs` as `_shared/client-cancellation-notice.mjs`, `verify_jwt=false`.

Database (safe in any order; the ledger table may stay for diagnostics):
```sql
select cron.unschedule('ride24-push-recover');
drop trigger if exists trg_ride24_partner_push_dispatch on public.partner_app_notifications;
drop function if exists public.ride24_partner_dispatch_push();
drop function if exists public.ride24_push_recover(integer);
-- optional full removal:
-- drop view if exists public.ride24_push_delivery_health;
-- drop function if exists public.ride24_push_http_dispatch(text, uuid), public.ride24_push_rollout_at(),
--   public.ride24_push_claim(text,text,uuid,uuid,text),
--   public.ride24_push_finish(text,text,integer,integer,integer,integer,integer,text,text);
-- drop table if exists public.push_deliveries;
```
Previous `partner_app_unregister_device` (only difference: no `trim`):
```sql
create or replace function public.partner_app_unregister_device(p_fcm_token text)
returns void language plpgsql security definer set search_path to 'public' as $$
begin
    if auth.uid() is null then raise exception 'AUTH_REQUIRED'; end if;
    delete from public.partner_app_devices where user_id = auth.uid() and fcm_token = p_fcm_token;
end; $$;
```
If only the functions are rolled back while the migration stays, v20 answers the trigger's
`{notification_id}` calls with 401 (no push, no harm) and v25 ignores the ledger.

## Android (client 1.0.31, partner app) — NOT verified on a device

Neither app's source is available. `Ride24_KLIENT_1.0.31_TEST.apk` exists on Drive (2026-12-01) but was
not decompiled or installed here; no partner APK was found. Server changes are additive:
- existing data keys and texts unchanged; new keys `screen`, `deep_link`
  (`ride24://client/bookings/<id>`, `ride24://partner/bookings/<id>`), `web_url` (client), `sent_at`,
  `response_deadline` (partner `new_booking`);
- no `click_action` was added (it would break taps without a matching intent filter);
- client notifications carry `android.notification.tag` (`r24-<type>-<booking>`) so a repeat replaces
  the earlier banner; both apps get `collapse_key`.

App-side acceptance still required: tap routing by `deep_link`/`booking_id`, foreground handling,
re-registration after login/account change and `unregister` on logout, and partner rendering of
`paid`/`cancelled`/`expired`/`payment_expired` before enabling `PARTNER_PUSH_STATUS_TYPES`.
