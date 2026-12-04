# Integrated into the real sources — client 1.0.33 (36), partner 1.0.11 (12), 2026-12-04

Full app sources were provided, so the proposal above was checked against the real code.

## Confirmed causes
1. **Reminder tap** — the reminder is the CLIENT's local `DeadlineWorker` ("Partner ma jeszcze 2 godziny" /
   "2 godziny na płatność", 30-min variants). Its notification had **no content intent at all** and the work
   input had no booking id, so a tap only dismissed it. The **partner app has no time reminders** (no
   WorkManager/AlarmManager in the source, no server reminder: partner push types are only new_booking, paid,
   cancelled, expired, payment_expired). `BookingReminderPolicy` (partner) was therefore not integrated.
2. **Sign-out** — both apps call `/auth/v1/logout` without `scope` (GoTrue default `global`). Auth log:
   2026-12-03 10:25:24 `logout` of the partner account from another device → all sessions revoked;
   2026-12-04 06:27:37/38 two `refresh_token_not_found` = the existing deliberate second attempt 400 ms later
   (not a parallel race). The existing `SessionManager` of both apps already serialises refresh with a
   Mutex (one owner for UI + FCM), persists the rotated pair before use, keeps the session on network/5xx/429/
   non-JSON answers, and quarantines only after two confirmed revocations. `SingleFlightRefresher` /
   `SessionRefreshPolicy` duplicate that and were not integrated; the fix is the logout scope.

## Changes
- client `data/Ride24Api.kt`, partner `data/Ride24Api.kt`: `LOGOUT_PATH = /auth/v1/logout?scope=local`.
- client `work/ClientReminderPolicy.kt` (from this PR, adapted to the existing keys "2h"/"30m",
  "decision"/"payment" and the existing work names `<id>-2h` / `<id>-30m` → REPLACE overrides 1.0.32 work).
- client `work/DeadlineWorker.kt`: booking id/owner/deadline in input data, tag; content intent =
  `OPEN_CLIENT_BOOKING` / `OPEN_PAYMENT_BOOKING` + `booking_id` (the working push path), unique request code,
  tag `r24-client-reminder-<id>` + id per kind/stage; skipped when signed out, for another account or after the
  deadline; shown reminders removed when the status no longer needs them; `cancel` / `cancelAll`.
- client `Ride24ViewModel.kt`: owner passed to the scheduler; reminders cancelled on logout / account deletion.
- client `ClientMessagingService.kt`: rejected / confirmed / cancelled push cancels the booking's reminders.
- versions: client 1.0.33 (36), partner 1.0.11 (12).

## Tests (Gradle, real modules)
- client 133/133 (new: ClientSessionScopeTest 3, ClientReminderPolicyTest 7 — adapted from this PR);
  lint 0 errors (68 warnings, as 1.0.32).
- partner 41/41 (new: SessionScopeTest 8 — two devices local vs global logout, incident reproduction, parallel
  refresh, offline logout, no restore after logout, 5xx/429/HTML, restart/update, account change);
  lint: the 7 pre-existing pt/id translation errors of 1.0.9, no new issue.
