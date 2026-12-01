# 2026-12-01 — Client e-mail + push after an effective booking cancellation

Scope: all partners (local and API). PR #214 (merged, `be774fe`). No change to
booking, cancellation, payment, refund, voucher or partner-adapter logic.

## Production versions

| Component | Version | Notes |
|---|---|---|
| DB migration `client_cancellation_notifications` (`20261201090000`) | applied 2026-12-01 | trigger `trg_ride24_client_cancellation_notifications`, CHECK extended with `booking_cancelled` |
| `email-worker` | v101 | `verify_jwt: true` (as v100); template `client_booking_cancelled` |
| `client-push` | v25 | `verify_jwt: false` (as v24); type `booking_cancelled` |
| `client-cancel-booking` | v49 | `verify_jwt: true`; = branch `deploy/client-cancel-booking-v49` (`0092a2e`), 31/31 files identical (FAST cancellation) |
| `generate-voucher` | v151 | unchanged |

## How it works

1. `trg_ride24_client_cancellation_notifications` — `AFTER UPDATE OF status, api_status ON bookings`.
   Queues **once**, on the transition into an *effective* cancellation:
   - local partner, or API booking without supplier reference: `status = 'cancelled'`;
   - API booking with supplier reference: additionally `api_status = 'cancelled'`
     (set by `client-cancel-booking`, the 5-min `api-booking-status-sync` polling,
     `avia-cancel-watch` or a webhook — also when it arrives later).
   - Inserts `email_logs(type='client_booking_cancelled', status='queued')` and
     `client_app_notifications(type='booking_cancelled')` with `ON CONFLICT DO NOTHING`
     (existing unique indexes) → no duplicates on resync.
   - Historical guard: a booking already cancelled before `2026-12-01 08:00 UTC`
     never notifies (all 14 cancellations existing at rollout predate it).
   - `EXCEPTION WHEN OTHERS → RAISE WARNING`: a notification problem never blocks or
     rolls back a cancellation.
2. `email-worker` (cron `invoke-email-worker`, every 5 min) re-checks the effective
   cancellation at send time, picks the language (app device locale → profile country:
   Poland/none → PL, other → EN) and shows the stored refund:
   manual transfer (`bookings.refund_status/refund_amount_pln`), Stripe card refund
   (API workflow `refund_pending/refunding/refunded/refund_failed`, `amount_cents`),
   "not refundable under the terms" (paid, no refund) or "no payment taken".
   A refund line without a stored amount is never sent (log → `failed`).
3. `client-push` (triggered by `trg_ride24_client_push_dispatch` via pg_net) re-checks the
   cancellation and sends PL/EN per device locale; `data.type = booking_cancelled`,
   `booking_id`, `reservation_code`.

Existing notifications (payment required, confirmation, rejection, API refunds,
partner e-mails, FAST voucher push) are untouched (tests below).

## Verification (2026-12-01)

- CI + local: 592/592 tests (`test-client-cancellation-notifications-db.mjs`,
  `test-client-cancellation-notice.mjs` + full api-compatibility suite).
- Live DB (single transaction, rolled back; pg_net requests rolled back too):
  R24-C6A7DA (Arvent) cancelled locally → 0/0; `cancel_error` → 0/0;
  `api_status=cancelled` + resync → 1 e-mail / 1 push; historical local cancellation
  touched → 0; fresh local cancellation → 1/1. After rollback: 0 new rows, R24-C6A7DA
  still `paid/confirmed`.
- Deployed `email-worker` v101 / `client-push` v25 source reviewed against `main`.

## Error logging and retry — current state

| Stage | Logged | Retry |
|---|---|---|
| Trigger (queueing) | Postgres log `WARNING Ride24 cancellation notification skipped` only | none (cancellation itself succeeds) |
| E-mail | `email_logs.status = 'failed'` (persistent, kept 30 days by `cleanup_old_email_logs`) + Edge log | **manual** (below); no automatic retry |
| Push dispatch | Postgres WARNING; pg_net `net._http_response` (6 h) | **manual** (below); no delivery status column |
| Push delivery | Edge log `client-push` (`PUSH_FAILED`, `FCM client send failed`) | invalid tokens are removed automatically |

### Safe manual e-mail retry

```sql
-- only for a log that really failed; the worker locks queued→processing atomically
update public.email_logs set status = 'queued'
 where id = '<email_logs.id>' and type = 'client_booking_cancelled' and status = 'failed';
```
Safe because: Resend `Idempotency-Key: ride24-email/<log id>` (no second delivery within
Resend's idempotency window), the worker re-checks the effective cancellation, and the
unique (booking_id,type) row means one message per booking.

### Manual push re-dispatch (one notification)

```sql
select net.http_post(
  url := 'https://zwyerdeuvyzgkgwglowr.supabase.co/functions/v1/client-push',
  headers := jsonb_build_object('Content-Type','application/json','x-ride24-push-secret',
    (select decrypted_secret from vault.decrypted_secrets where name='client_push_secret')),
  body := jsonb_build_object('notification_id','<client_app_notifications.id>'));
```
Not idempotent at FCM: use only when the Edge log shows the first attempt failed.

### Recommended follow-up (not implemented — out of scope "no other changes")

- `client_app_notifications.delivery_status/attempts/last_error` + a cron that retries
  `PUSH_FAILED` with back-off.
- Automatic, bounded retry of `email_logs.failed` for transient Resend errors only.

## Android client app — NOT VERIFIED

The Android source is not available (GitHub `expol1` has only `ride24`; Google Drive has only
`Ride24_Klient_1.0.27_TEST.apk`, 2026-11-14; see `docs/integrations/caravel-android-required-changes.md`).
What is known from the server side:
- The FCM message has a `notification` block → Android shows title/body in the
  system tray when the app is in the background, regardless of `type`.
- Tap behaviour and routing to the booking depend on the app's handling of
  `data.type`/`data.booking_id`; `booking_cancelled` is a new value.

Required app change (client 1.0.28+), to be verified on a device:
1. Treat `data.type == "booking_cancelled"` like the other booking types: open the
   booking details for `data.booking_id` (fallback: bookings list), refresh from the
   server, never use `payment_deadline`/`online_payment_pln` (sent empty).
2. Foreground: show the same notification (channel `ride24_client_payments`) with the
   server `title`/`body` (already PL/EN by device `locale`).
3. Unknown types must not crash the app (already required for safe rollout).
Acceptance: background tap → booking R24-… details with status "Anulowana/Cancelled";
foreground → banner + same navigation; EN device locale → English texts.
