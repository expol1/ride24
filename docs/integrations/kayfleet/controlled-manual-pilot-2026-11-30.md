# Fast Rent Cyprus — controlled manual Ride24 booking pilot (2026-11-30)

**Status: PREPARED IN PR, NOT LIVE.** Do not tell customer to pay or switch Fast Rent to `api_enabled=true` before reconciling live code and gated rollout.

## Authorized account / real supplier read

- Tester: `ride24@t.pl`, Supabase user UUID `53332e03-2db5-4895-b75d-48c17339824f`. Confirmed account and profile; required age 25+, contact and license date ready.
- Fast Rent UUID: `776e8e67-0d41-4349-801c-f48fecfdc1d5`.
- Suggested manual transaction: **2027-02-16 10:00 → 2027-02-19 10:00**, **Larnaca Airport (LCA) → Larnaca Airport (LCA)**, group **Economy**, no optional extras, standard driver aged 25+.
- Read-only LIVE KayFleet quote 2026-11-30: rental €105 + full insurance €45 + delivery €0 = **€150 supplier payable on pickup**; deposit **€0**, excess **€0**, available, HTTP 200. This is NOT a held rate; make a fresh quote at checkout. Separate Ride24 booking fee in PLN is calculated by the server, including relevant loyalty discount/rate. Operator must inspect amount and personally approve Stripe payment.
- LIVE credentials only in `KAYFLEET_LIVE_API_KEY` Edge secret; no raw credential in GitHub or partner credentials table. Current `KAYFLEET_STRIPE_FIRST_APPROVED=false` and `KAYFLEET_LIVE_WRITE_ALLOWED=false`.

## Safety gates implemented in PR #187

- Pure `kayfleet-pilot.mjs`: pre-production Fast booking and option/checkout/paid workflow restricted to the verified tester UUID, not email from a form; other partners unchanged. Production release requires separate `api_status=active` and `api_settings.kayfleet_certified=true`.
- Credential loader permits LIVE secret in certified production or exact scoped pilot state (`api_status=pilot`, `pilot_enabled=true`, `pilot_user_id` exact tester).
- Staged Fast `car_classes.active=false` while pilot: public local car query never lists fake €0 catalog entries, but pilot `search-api` returns supplier-priced quotes for the staged classes. Six public points active, no new Laima point.
- Booking-options and create-booking-request refuse all non-tester Fast purchase attempts, even if a direct API request bypasses the website; checkout gate re-verifies ownership. Existing independent Stripe-first and provider-write flags still required.
- GitHub Actions on pilot commit `990b2573`: **531 of 531 tests passed**, isolated Deno KayFleet graph check passed. PR draft, not merged.
- Isolated Edge function `kayfleet-pilot-search` deployed `verify_jwt=true`; smoke: HTTP 200, no cars returned because Fast partner still disabled. It is not the public Ride24 `search-api` and cannot start payments.

## Critical live-code divergence (DO NOT overwrite)

Production Edge contains scoped Arvent manual test changes **not identical to GitHub PR #187**:
- `create_checkout_session` uses `pilot-arvent-kolaycar.ts` and `pilot-api-provider-fulfillment.ts` for one existing Arvent test booking. Do not remove these special handlers.
- `api-booking-dispatch`, `api-booking-status-sync`, `stripe-webhook` contain calls into `pilot-api-payment-runtime.ts` and `pilot-arvent-kolaycar.ts`.
- Existing live `_shared/api-provider-fulfillment.ts` and `_shared/api-payment-flow.mjs` have Arvent-specific source changes not in PR #187; `booking-options/index.ts` differs materially in its Arvent extras policy.
- **Do not deploy the PR's complete Supabase bundles as replacements.** First compose a checked patch on top of current live sources, preserving Arvent pilot and all other partner behavior. Run full regressions + smoke against production read endpoints, then implement staged rollback package.
- Cloudflare Worker `PUBLIC_DEPLOY` front-end also must receive the updated `results.html` guard / canonical Fast category pricing; the repo commit alone does not establish that the currently serving site has been published.

## Exact rollout sequence

1. Reconcile live Supabase indexes and shared modules with **KayFleet-only** changes. Preserve live Arvent pilot overrides, production Stripe/webhooks and all other provider paths. Validate 531+ regressions and LIVE read-only quotes using the secure Edge secret.
2. Confirm `kayfleet-pilot-search` private smoke and prepare deploy + rollback before changing partner flags. Deploy only the reviewed server entrypoints/modules, test unrelated partner search & checkout for regressions; publish safe customer results with Fast local €0 listing excluded.
3. Set the two independent LIVE write / Stripe-first secrets to `true` only after review. Stage partner `api_provider=kayfleet`, `api_enabled=true`, `api_status=pilot`, `api_settings.pilot_enabled=true`, `api_settings.pilot_user_id` as exact test UUID, `kayfleet_certified=false` until the full E2E is verified; keep technical 0-price class rows inactive. Verify a non-tester receives HTTP 403 at options/booking/checkout.
4. Sign in at Ride24 with `ride24@t.pl`; search LCA/LCA 16–19 Feb 2027, Economy, no extras; inspect actual displayed supplier EUR rental + PLN Ride24 fee before manually paying. One real paid attempt maximum; never blind retry if response is ambiguous.
5. Inspect `api_booking_workflows`, `api_quotes`, supplier `GET /bookings/{reference}`, `pending → confirmed/denied` mapping, voucher and email, Stripe settlement, and an audited cancellation/refund cycle (if test is to be cancelled). If the partner doesn't confirm within promised window, apply configured timeout; do not generate voucher until confirmed. Communicate to provider that this is a controlled test.
6. Only after supplier/Stripe/voucher/refund lifecycle is verified: set `kayfleet_certified=true`, `api_status=active`, switch to production access for other users, publish full 9 groups and monitor errors, while preventing zero-price duplicates. Do not claim production completion from quote tests alone.

## Current production state, recheck before release

- `partners.api_provider=custom`, `api_enabled=false`, `api_status=draft`.
- Six partner_locations active, nine car_classes inactive.
- No Fast live bookings or Stripe payments made in this work.
