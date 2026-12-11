# 2026-12-02 (2) — Push: Android apps, booking_confirmed for all partners, test path

Branch `fix/push-confirmed-all-partners-20261202` (from `main` `a49e067`). Follow-up to PR #218/#219
(`maintenance/2026-12-02-push-notifications.md`). **Nothing in this document is deployed.**
Production stays on partner-push v21 / client-push v26 and migration `20261202155518`.

## 1. Android apps (sources received 2026-12-02, not stored in this repository)

| App | Before | After | Needed? |
|---|---|---|---|
| Client `pl.ride24.client` | 1.0.31 (versionCode 34) | **1.0.32 (35)** | yes |
| Partner `pl.ride24.partner` | 1.0.9 (versionCode 10) | **1.0.10 (11)** | yes (logout / stale) |

Client 1.0.31 defects found in the source:
1. Foreground (`onMessageReceived`) rendered only `payment_required` and `booking_rejected`;
   `booking_confirmed` / `booking_cancelled` were silently dropped while the app was open.
2. Tap on a background (system) banner for `booking_confirmed` / `booking_cancelled` opened the
   app without navigating (MainActivity accepted only the two old types).
3. Local banners used `notify(bookingId.hashCode())`; Firebase posts background banners with
   tag `r24-<type>-<booking>` and id 0 → the in-app fallback could show a **second** banner for the
   same event (the 20 s poll also ran in the background).
4. An old "pay now" banner stayed after the booking was paid / rejected / cancelled / expired.
5. Logout: unregister RPC only (fails offline) and the cached token was re-used later → the device
   could keep receiving the previous account's pushes. Account deletion did not unregister at all.
6. Cold start from a notification while signed out ended on Search; foreign / missing booking
   silently opened the list.

Client 1.0.32 changes (push only; no UI, payment, search or login change):
`push/ClientPushPolicy.kt` (new, unit-tested), `push/ClientPushTokenRotation.kt` (new),
`push/ClientMessagingService.kt`, `push/ClientPushNotifications.kt`, `push/ClientPushTokenStore.kt`,
`MainActivity.kt`, `Ride24Application.kt`, `data/SecureSessionStore.kt` (`hasStoredSession()`),
`ui/Ride24ViewModel.kt`, `app/build.gradle.kts` (version), test `push/ClientPushPolicyTest.kt`.
- all four types rendered in the foreground with the backend texts, same channel `ride24_client_payments`;
- local banner = backend tag + id 0 (`setOnlyAlertOnce`) → replaces, never duplicates; 1.0.31 dedup keys kept;
- `payment_required` not shown after its deadline; removed when a later state arrives or the server
  status is no longer payable;
- tap: type + UUID-validated `booking_id` (fallback `deep_link` `ride24://client/bookings/<uuid>`),
  consumed once (not again from Recents); booking opened only if the server returns it in the
  signed-in customer's list (fresh status); otherwise list + message; signed out → login → that booking;
- logout / account deletion: bounded unregister, then `FirebaseMessaging.deleteToken()` with a persisted
  "rotation pending" flag retried at start/resume/login until it succeeds; cached token cleared;
  banners cleared; nothing is shown in the foreground without a stored session;
- registration uses the live Firebase token first (cache only as fallback).

Partner 1.0.9 findings: data-only messages are rendered by the app (works in foreground and
background), tap → `OPEN_BOOKING` works, `paid` / `cancelled` / `expired` / `payment_expired` texts exist
in all 8 languages. Defects: a logged-out device (unregister failed offline) still showed the previous
account's requests; an expired `new_booking` delivered late was still shown; no id validation.
Partner 1.0.10 changes: `push/PartnerPushPolicy.kt` (new, unit-tested), `push/Ride24MessagingService.kt`,
`MainActivity.kt`, `MainViewModel.kt`, `data/SecureSessionStore.kt`, `app/build.gradle.kts`,
test `push/PartnerPushPolicyTest.kt`.

Compatibility: both new APKs accept every message format of v21/v26 and of the v22/v27 prepared here.
Old APKs keep working with v22/v27 (no key removed or renamed).

Limits that no app change can lift: a force-stopped app receives nothing until it is opened again;
with notifications disabled (Android 13+ permission or channel off) nothing is displayed; FCM delivers
only while the phone has connectivity (stored up to the TTL set by the server).

## 2. booking_confirmed for every partner (prepared, not deployed)

Today only FAST/KayFleet gets `booking_confirmed` (trigger `trg_ride24_kayfleet_voucher_push`).
Production has 0 paid bookings (26 bookings total, none paid on 2026-12-02), so no real confirmation
flow of any partner has been observed yet.

- Signal: the voucher becoming `ready`. `generate-voucher` produces it only after the process-specific
  checks (booking `paid` + paid payment row; for API partners a confirmed workflow with matching
  provider reference; Caravel's supplier-confirmation guard).
- `supabase/migrations/20261202200000_booking_confirmed_all_partners.sql`: new trigger
  `trg_ride24_voucher_confirmation_push` for partners other than FAST (FAST trigger untouched); local
  partner = paid + ready voucher; API partner = `api_enabled` + confirmed workflow; never for a
  regenerated voucher, a cancelled / manual-review booking, or Premtimi (`api_enabled=false`).
- `client-push` v27: FAST branch unchanged; other partners only when `CLIENT_CONFIRMED_SCOPE` allows
  (`""` default = FAST only = v26 behaviour; `all`; or a comma list of partner ids) and
  `confirmationEligible()` re-checks booking, partner, workflow, sandbox and voucher at delivery.

## 3. Test partner path (prepared, not enabled)

Sandbox isolation stays global. New optional Edge secrets (empty by default = v21/v26 behaviour):
- `PUSH_TEST_ALLOWLIST="partner:<uuid>,client:<uuid>"` — a sandbox booking (code `R24-SBX-*`,
  `*.invalid` e-mail) reaches a device only if its partner is listed and, for client pushes, its client too;
- `PARTNER_PUSH_STATUS_TEST_PARTNERS="<uuid>"` — partner status types only for listed partners;
- `CLIENT_CONFIRMED_SCOPE="<test partner uuid>"` — confirmations only for the test partner.
Proposed test partner set-up: `maintenance/proposed/push-test-partner.sql` (not executed; needs owner
agreement on the account and device).

## 4. Tests (local)
- `test-push-delivery.mjs` (+4 tests), `test-push-e2e-isolated.mjs` (+4 tests; harness now also loads the
  FAST migration and the new migration): default scope sends only FAST; scope `all` covers local and
  active API partners and never unconfirmed / draft / cancelled / regenerated; delivery re-check;
  allowlisted test partner path; non-allowlisted sandbox still blocked.
- Android: `ClientPushPolicyTest`, `PartnerPushPolicyTest` + existing unit tests, lint, qaRelease build.
Simulated tests do not prove real FCM delivery to a phone.

## 5. Deployment (only after owner approval)
1. Deploy `partner-push` (v22) and `client-push` (v27) from this branch (same files as the v21/v26
   runbook). With all new secrets unset they behave like v21/v26 — verify with the dry-run smoke.
2. Apply `20261202200000_booking_confirmed_all_partners.sql`.
3. Test path: create the test partner/client, set the three secrets to the TEST ids only, run the
   phone test, then clear the secrets.
4. Enable confirmations for real partners: `CLIENT_CONFIRMED_SCOPE=all` (owner decision).

## 6. Rollback
- Functions: redeploy v21 / v26 from `main` (`f18fa6e`) or the copies in `maintenance/backups/push-20261202/`
  for v20 / v25.
- Migration: `drop trigger if exists trg_ride24_voucher_confirmation_push on public.vouchers;
  drop function if exists public.ride24_queue_voucher_confirmation_push();`
- Secrets: unset `CLIENT_CONFIRMED_SCOPE`, `PUSH_TEST_ALLOWLIST`, `PARTNER_PUSH_STATUS_TEST_PARTNERS`.
- Android: reinstall 1.0.31 / 1.0.9 (same package and signing key; Android blocks downgrade of a
  release build — uninstall first, which clears local app data, or keep the new version).

## 7. FCM retry classification (checked against the FCM v1 docs)
FCM documents 429 `QUOTA_EXCEEDED`, 500 `INTERNAL` and 503 `UNAVAILABLE` as retryable with back-off.
The deployed rule retries only 429/503 in-call (500 ms) and records 500/502/504, timeouts and network
errors as `uncertain` without retry. This is stricter than the docs (accepts a rare missed push on a
500 instead of risking a duplicate) and stays unchanged. 429 does not honour `Retry-After` in-call;
`ride24_push_recover` retries failed deliveries after ≥ 60 s, which covers it.

## 8. `dynamic-handler` (Edge function, v20, created 2026-08-09)
Code = old partner-push (service-role bearer, no TTL, no freshness, no ledger). References found: none —
repository (all history), SQL functions/views/triggers, cron jobs and run history, pg_net queue,
Vault, both Android apps, Edge/API logs for 2026-11-30…2026-12-02. Cloudflare configuration outside
the repository was not inspectable. Recommended retirement (owner approval):
1. Save its source (`get_edge_function dynamic-handler`, ezbr `52e9c209...`) to `maintenance/backups/`
   immediately before retiring it.
2. Replace it with a stub that returns 410 and logs `dynamic-handler called` (no FCM), keep 14 days,
   watch logs.
3. If nothing called it, delete the function. Rollback = redeploy the saved source.

## 9. DEPLOYED 2026-12-03 (owner approval)

| Step | Result |
|---|---|
| PR #220 | CI green on `d67b177` (test, Deno check, Cloudflare Pages); merged `e3c4dee` |
| Migration dry run | compiled on the real production schema inside a rolled-back transaction |
| `partner-push` | **v22** (ezbr `fbaaf738...`), `verify_jwt=false`, files from `e3c4dee` |
| `client-push` | **v27** (ezbr `3d29500a...`), `verify_jwt=false`, files from `e3c4dee` |
| Smoke dry_run | cancelled/rejected -> would_send 1, TTL 43200, PL titles, deep-link keys; historical payment_required -> `STALE_STATUS`; historical confirmed -> `BOOKING_NOT_CONFIRMED`; partner status types -> `TYPE_DISABLED`; new_booking (old) -> `STALE_STATUS`; wrong secret -> 401 (both); ledger 0 rows |
| Migration `booking_confirmed_all_partners` | applied as version `20261203081054` (repo file `20261202200000_...`); triggers on `vouchers`: FAST + new one; anon/authenticated cannot execute |
| Migration `push_test_harness` | applied (repo file `20261203090000_push_test_harness.sql`) |
| New secrets | **not set** -> behaviour = v21/v26 for every real partner and client |

### Test accounts and isolation
- Test partner = existing owner test partner account (local, id `897a5337-…`), test client = existing owner test
  client account (id `53332e03-…`); both pre-existing, no new accounts created.
- Isolation: the test partner's 2 car classes set `active=false` (2026-12-03) -> not in search, `create-booking-request`
  refuses them; the partner account itself stays active (the partner app requires it).
  Rollback: `update car_classes set active=true where id in ('f7c20bf4-8cf7-4042-bb34-7b0357762f80','2c0bbf34-9c00-415b-89a9-585f53ba651d');`
- Harness: `ride24_push_test_new()`, `ride24_push_test_step(id, step)` with steps
  `accept | reject | cancel | payment_expired | expire | pay | voucher`, `ride24_push_test_cleanup()`;
  only for `R24-SBX-PT-*` bookings of the configured test pair; e-mails queued by triggers are set to `skipped`
  in the same transaction; service_role / SQL editor only.
- Production end-to-end check (no FCM sent, secrets unset): 4 test bookings -> 11 notifications through
  triggers -> pg_net -> v22/v27 -> ledger: client 4 types (`SANDBOX`, confirmed `CONFIRMED_SCOPE`), partner
  new_booking `SANDBOX`, paid/cancelled/payment_expired `TYPE_DISABLED`; 0 sent; all 5 e-mails `skipped`;
  cleanup removed everything (0 bookings, 0 ledger rows, 0 queued e-mails).

### To enable the real phone test (owner, Supabase Dashboard -> Edge Functions -> Secrets)
```
PUSH_TEST_ALLOWLIST=partner:897a5337-3584-4f10-9f55-47c4bc08cb85,client:53332e03-2db5-4895-b75d-48c17339824f
PARTNER_PUSH_STATUS_TEST_PARTNERS=897a5337-3584-4f10-9f55-47c4bc08cb85
CLIENT_CONFIRMED_SCOPE=897a5337-3584-4f10-9f55-47c4bc08cb85
```
These affect only the test partner/client pair. Remove them after the test.
