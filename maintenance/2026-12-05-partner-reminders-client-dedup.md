# 2026-12-05 — Partner response reminders (server) + client reminder de-duplication

## Findings
- **Partner received no time reminders**: neither the app (no WorkManager/AlarmManager) nor the server
  (no reminder job; partner push types were new_booking/paid/cancelled/expired/payment_expired) had any.
- **Client "double" reminders**: production data of 2026-12-04 shows two bookings of the test client created one
  minute apart — R24-5C9306 (awaiting payment, payment deadline 2026-12-05 08:22:50 UTC) and R24-3B9667 (pending,
  response deadline 08:23:53). Their local reminders therefore come in pairs ("2 godziny na płatność" 06:22:50 +
  "Partner ma jeszcze 2 godziny" 06:23:53; then both 30-min reminders, whose text had no booking code and looked identical).
  In-app weaknesses that could also repeat a banner: no persistent record of shown reminders (a WorkManager re-run
  re-posted it with sound), status not checked at fire time, `setLanguage`/settings re-sync without owner.

## Server (partner)
- Migration `20261205090000_partner_response_reminders.sql`: types `response_reminder_2h` / `response_reminder_30m`
  in `partner_app_notifications`; `ride24_partner_response_reminders()` (cron `*/5`) inserts one row per booking and
  stage for pending local bookings with an app account, deadline window (30 min, 2 h] / (0, 30 min], created before
  the stage time; scope `ride24_push_settings.partner_response_reminders` = `off` | `all` | partner ids —
  **initially only the owner's test partner** (`897a5337-…`).
- Delivery through the existing trigger → `partner-push` **v23** (freshness = pending + deadline, TTL bounded by the
  deadline, ledger, recovery, sandbox isolation, deep link `ride24://partner/bookings/<id>`).
- Tests: unit (+1), isolated E2E (+3: both stages once, never for answered/late/foreign/out-of-scope, sandbox blocked,
  status change after queueing → `STALE_STATUS`, scope off). Rolled-back run on the production schema: R24-3B9667 → 2 h at
  06:30, nothing at 06:35, 30 min at 08:00.
- Enable for every partner (after partner 1.0.12 is published):
  `update ride24_push_settings set value='all' where key='partner_response_reminders';`
  Rollback: `select cron.unschedule('ride24-partner-response-reminders');` and/or value `off`; partner-push v22 from `e3c4dee`.
- App compatibility: partner 1.0.10/1.0.11 drop unknown types (no banner); 1.0.9 shows a generic banner.

## Android
- Client 1.0.34 (37): `ReminderLedger` (persistent, atomic, key user|booking|kind|deadline|stage), live status/owner/
  deadline check from the server in the worker (cached status offline), shown reminders never re-planned,
  `setOnlyAlertOnce(true)`, owner passed by every re-sync, booking code in the 30-min text. Tests 139/139.
- Partner 1.0.12 (13): renders `response_reminder_2h/30m` (8+2 languages), own tag per booking + id per stage,
  tap opens the booking, dropped after the deadline / when logged out, removed when the booking stops being pending
  or a paid/cancelled/expired push arrives; in-app list title. Tests 45/45.
Patches: `maintenance/proposed/android-reminders-20261205/`.
