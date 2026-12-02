# Production step 1 for Premtimi (2 December 2026)

Owner approval: 08:48 CET. PR 200 merged by Claude at 089c124 (CI 11/11) → main **36c5e87**. No database migration. Premtimi stays `api_enabled=false`, `api_status=draft`. No bookings or payments are made.

## Who does what
The Claude session has no Supabase CLI access token, and edge-function source cannot be pasted through the conversation safely (~4.4 MB for 10 functions). The owner runs the CLI. Claude performs the backup inventory, baseline and post-deploy checks.

```powershell
git fetch origin; git checkout deploy/premtimi-20261202
supabase login            # once
powershell -ExecutionPolicy Bypass -File .\docs\integrations\premtimi\deploy-20261202\backup-and-deploy.ps1
# if anything is wrong:
powershell -ExecutionPolicy Bypass -File .\docs\integrations\premtimi\deploy-20261202\rollback.ps1 [-Only search-api,...]
```

The script backs up (versions JSON and downloaded deployed source, zipped next to the repository) **before** deploying, and stops at the first error. It deploys from a clean worktree at 36c5e87 with `--use-api` (no Docker needed), and it sets `verify_jwt` explicitly to the current production value.

## Functions (production before deployment)

| Function | Version | verify_jwt | ezbr_sha256 (prefix) |
| --- | --- | --- | --- |
| generate-voucher | 151 | false | 2799a760 |
| api-partner-admin | 50 | true | 81cd17a6 |
| booking-options | 39 | true | db9a9875 |
| client-cancel-booking | 49 | true | 4cab04eb |
| api-booking-status-sync | 56 | false | 91107d38 |
| api-booking-dispatch | 64 | false | 6ab6391f |
| stripe-webhook | 118 | false | 4f1421aa |
| create-booking-request | 61 | true | d50760b4 |
| create_checkout_session | 124 | false | 52ce1150 |
| search-api | 114 | false | b97b8a31 |

Note: `config.toml` does not set `verify_jwt` for `api-booking-dispatch` and `api-booking-status-sync`. The CLI default (true) would break their internal callers, so the scripts pass `--no-verify-jwt` for them. Other functions that import changed shared modules (Caravel, Arvent, AVIA admin/one-off functions, email-worker, client-push and others) are **not** redeployed and keep their current builds.

## Baseline before deployment (anonymous client, 07:3x UTC)

Search 10–13 Feb 2027, 10:00, same pickup and return location. Fingerprint = md5 of sorted `external_id:final_customer_price:partner_net_price:deposit_amount`.

| Partner | Location | HTTP | Offers | Price range | Fingerprint |
| --- | --- | --- | --- | --- | --- |
| Arvent | Antalya Airport | 200 | 37 | 28.82–79.53 | 858df777… |
| Fast | Agia Napa | 200 | 9 | 59.50–123.76 | 4b604e72… |
| Caravel | Chania Airport | 200 | 8 | 37.71–106.41 | ce9ec807… |
| AVIA (Renteon) | Biograd na moru | 200 | 23 | 69.87–208.56 | 6fe7e8e4… |
| Premtimi | first Premtimi location | 400 "Brak lokalizacji" | 0 | hidden | — |

There were no `provider_errors` and `partial=false` everywhere. Local partners do not use `search-api`: the WWW client reads `car_classes` directly, so their search does not depend on this deployment. Their booking path is covered by the function probes. Supplier prices of live APIs can move between runs, so a fingerprint change is followed by a check of counts, ranges and errors.

Probe with an empty unauthenticated POST, which creates nothing:
- `booking-options`, `create-booking-request`, `client-cancel-booking`, `api-partner-admin`: 401 "Wymagane logowanie";
- `create_checkout_session`: 401 AUTH_REQUIRED;
- `stripe-webhook`: 400 "No signature";
- `api-booking-dispatch`, `api-booking-status-sync`, `generate-voucher`: 401 "Brak autoryzacji wewnętrznej".

## Post-deployment checks (Claude)
1. `list_edge_functions`: the 10 versions incremented, verify_jwt unchanged, others untouched.
2. The same searches and probes: same HTTP codes, offer counts and no provider errors. Premtimi is still hidden.
3. Function logs: no new 5xx or boot errors. Partner row still `api_enabled=false`, `draft`, 0 bookings.
4. Parity with GitHub: deployed revision = main 36c5e87 for the 10 functions.
