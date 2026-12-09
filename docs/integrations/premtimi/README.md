# Premtimi sandbox, PR 200

Ride24 partner 510e5ce5-60e7-4c51-82d5-0308bcf9b446, provider custom, API disabled, status draft. Partner configuration is EUR, age 18–67 and one year of licence experience. The server reads PREMTIMI_SANDBOX_API_KEY only from Edge secrets. HTTPS host and partner UUID are pinned.

## Supplier certification on 30 November 2026

The service-role-only premtimi-sandbox-certification function with action cycle created and cancelled fictional booking PR-2026-0001. All 16 requests returned the expected status. Ping, catalogues, offers, creation, idempotent replay, 409 price_changed, PATCH, cancellation, 409 reference_used and changed_since passed. Two child seats, one free additional driver and the paid roof box were selected. For audi-a3-automatic, 1/2/3 days cost EUR 46.99/93.98/128.97, including Kasko 6.99/13.98/8.97 respectively. The 3-day Schengen offer cost EUR 223.97.

Prishtina Airport to Pristina gave the same base total as a same-location return, and listed return_to_a_different_location at EUR 10 among optional extras. On 1 December the supplier confirmed free city and bus-station returns in both directions. Search and checkout now permit this pair. Different-location airport returns stay blocked. The Tirana example conflicts with international one-way restrictions. SIPP data is absent. Preserve supplier model IDs and display Ride24 categories. Only supplier-owned photos are shown until both clients support adjacent credit.

## Office transitions and polling

The office confirmed PR-2026-0002 and rejected PR-2026-0003. At 15:33:44 UTC all three individual GETs and changed_since agreed. Both changed records had changed_at 15:24:16 UTC. PR-2026-0004 remained pending. Reconciliation read four records including the cancelled PR-2026-0001 and updated two. Polling and verified webhooks write to the same sandbox state, with an atomic newer-timestamp condition. A persisted checkpoint, ten-minute overlap and cursor pagination support retries. Duplicate or older observations have no payment or notification effects. Webhook receiver test previously returned 200/200/401/401. The first supplier delivery is documented below.

Use action read-office for direct reads and changed_since with no supplier writes. Use poll to persist current states. Office action creates the three fixed certification references only if absent. Cycle creates a new fictional booking on each deliberate invocation. Existing api-booking-status-sync supports an opt-in sandbox poll in the PR. Shared production functions have not been deployed. The running sandbox receiver and certification function can be invoked independently.

The return-time change, pickup and automatic expiry have passed. The next office step is the requested correction of PR-2026-0002 to confirmed. Verify that correction before requesting cancellation.

## Ride24 checkout, coverage and remaining tests

The shared catalogue, search, options form, accepted quotes, payment state machine and voucher renderer are reused. The draft checkout supports border re-quoting, driver birth date, saved licence date, free services and provider period prices. The development-only paid adapter requires an explicit test flag, a test-mode Stripe key and fictional customer email. Production payment remains disabled for this partner. The initial local contract suite made no Stripe or email calls. See the later test-mode evidence below. Node contract tests used fake refund, notification and finalization services; the PDF rendering tests generated actual PDFs. Chromium form checks used a mock quote endpoint, in Polish and English on mobile-sized viewports and Polish on desktop. These checks do not certify an installed Android app or merchant test-mode end-to-end checkout.

## Evidence on 1 December 2026

| Check | Observation |
| --- | --- |
| Supplier status and reconciliation | At 15:13 CET, direct GET and changed_since agreed for all three fixtures (HTTP 200, pg_net 344198). 0002 confirmed, return 27 Dec 11:00 CET, EUR 93.98. 0003 rejected. 0004 pending before its deadline. |
| Webhook and replay | Delivery 1 matched the reference, status and changed_at of 0002 (13:40:40 UTC). Excluded synthetic event -21. Poll 344199 observed one record and applied zero updates. Local PostgreSQL tests exercised webhook-first and poll-first delivery, duplicate ids and stale observations against the reconciliation SQL. |
| Stripe TEST | Read back both PaymentIntents by certification metadata. Both succeeded for PLN 5.00 with livemode false. The rejected fixture had one successful PLN 5.00 refund for that intent. These were fixed certification fees. The harness counted finalization and notification callbacks in memory. |
| Voucher and communications | The shared PDF renderer produced the bilingual Premtimi terms. Earlier certification recorded a 72,204-byte confirmation PDF and no rejection voucher, with test email delivery. No customer Ride24 booking or linked email log for this partner exists in the shared project. Device PUSH and delivery through a persisted paid checkout remain open. |
| Catalogue | HTTP 200 on catalogue audit 344200. The 17 models comprised 14 compact (B), one standard (C), one SUV (D) and one van (F). All 17 supplier-owned representative images returned HTTP 200 image/webp. The display model removes the supplier's trailing English “or similar”, since Ride24 renders that suffix in the selected language. |
| Locations and price | The supplier calls the city “Pristina” and the station “Prishtina Bus Station”. Both directions passed the checkout quote tests with the original rental total and no one-way extra. Unconfirmed airport combinations and explicit submission of the EUR 10 extra failed. Airport same-point rentals keep their existing behaviour. City pair tests used fixtures. |
| WWW and Android | Chromium used the actual client HTML and options module with an isolated quote response. PL and EN passed at widths 390 and 1440, including required birth date, border re-quote, pickup amount and included Kasko. Native booking contract tests ran. Installed Android, checkout redirects and physical receipt of PUSH remain open. |
| Regression | Shared API compatibility suite 588/588, including Premtimi. Across the two entire Node test globs 1275/1286 passed. The same 11 failures reproduced on main fda98a3: admin partner address (1), historical payment source snapshot (1), SEO mobile-navigation assertion (1), and Stripe cancellation harness (8). |
| Isolation | Database read confirmed api_enabled=false, api_status=draft and zero Ride24 bookings for this partner. The shared paid adapter accepts a TEST Stripe key with an explicit sandbox checkout flag and a fictional customer. Supplier reads and writes are pinned to the sandbox origin. |

## Continuation on 1 December 2026 (after the ChatGPT Work hand-over)

Branch head before: 11ffef8. Main: fda98a3 (no newer commits on either at 15:30 CET). All work below is limited to Premtimi; AVIA, Arvent, Caravel, Fast, Renteon and local partners are unchanged. Partner row still `api_enabled=false`, `api_status=draft`, zero Ride24 bookings.

| Check | Observation |
| --- | --- |
| Office transition picked_up | Signed webhook delivery `event_id=2` (PR-2026-0002 → `picked_up`, changed_at 14:35:10 UTC) was verified and stored; `premtimi_sandbox.booking_state` shows 0002 `picked_up`. Poll watermark still 13:40:40 UTC (next poll re-reads the 10-minute overlap window). At 14:51 UTC PR-2026-0004 was still `pending` before its ~15:17 UTC expiry; the existing monitor covers expiry. No supplier write was made. |
| Real city offers, both directions | pg_net request 344229 → `catalogue-audit` with `city_quotes`, HTTP 200. Pickup 2027-01-30 10:00, return 2027-02-01 10:00 (2 days), border none. Pristina→Pristina, Bus Station→Bus Station, **Pristina→Prishtina Bus Station** and **Prishtina Bus Station→Pristina** each returned the same 17 available models with identical totals (e.g. audi-a3-automatic EUR 93.98, vw-polo-manual EUR 73.98, Kasko EUR 13.98 included). No EUR 10 different-location fee is added. All 17 supplier-owned images HTTP 200. Stripe TEST key present in Edge secrets (`testStripeAvailable=true`). |
| Deployment drift | Deployed `premtimi-sandbox-certification` v12 contained code that was **not committed** in 11ffef8: actions `catalogue-audit`/`stripe-test`, module `premtimi-stripe-certification.mjs` and an early LIVE draft (`premtimiLive`, fixed host, `PREMTIMI_LIVE_ENABLED`). The two actions and the Stripe module are now committed verbatim. The LIVE draft is superseded by `premtimi-environment.mjs` (below) and was not committed. The certification function was not redeployed. |
| Type check | `deno check` of the changed Edge entry points reports the same 25 pre-existing diagnostics on main and on this branch; none new. |

## Status at pause (1 December 2026, 16:40 CET)

Work on Premtimi is paused by the owner. PR 200 stays unmerged; production unchanged (`api_enabled=false`, `draft`, 0 bookings).

- **PR-2026-0004 automatic expiry: PASS.** Webhook `event_id=3`, `expired`, changed_at 15:20:04 UTC (16:20:04 CET); `premtimi_sandbox.booking_state` identical; direct API read (pg_net 344274) HTTP 200 `expired`. PR-2026-0002 still `picked_up`, EUR 93.98; correction to `confirmed` and partner cancellation outstanding.
- **Free isolated E2E environment: feasible, partly prepared.** Docker Desktop restored locally (engine 29.4.2). `supabase db dump --linked -s public,premtimi_sandbox` (schema only, no rows, no secrets found) restored into the cached `supabase/postgres:17.6.1.063` image with 0 errors and full parity with production: 82 tables, 142 functions (+188 btree_gist extension functions), 188 indexes, 3 views, 93 RLS policies, 36 triggers. Repository migrations alone cannot do this (production base tables predate the first migration, 2026-08-01). The 21 production cron jobs must not be copied (they call production URLs); workers are invoked manually locally. The dump is kept outside the repository (the repository is public).
- Still needed for the local E2E: pulling the remaining free Supabase images (GoTrue, PostgREST, Kong, Storage, Mailpit; roughly 0.5–1 GB, owner approval for the download), a synthetic Premtimi config seed (partner row, credentials, locations, car classes; no customer data), and owner-supplied local secrets (`PREMTIMI_SANDBOX_API_KEY`, Stripe TEST key) because Edge secrets cannot be exported. Physical PUSH and the installed app cannot point at a local stack without a test build.
- Android source: see the Android client work (separate branch/repository, not PR 200).

## Handoff verification on 1 December 2026 at 20:29 CET

On commit 008e73b, all seven GitHub Actions workflow runs returned for this revision had succeeded, including API Compatibility QA and the Caravel sandbox checks. Direct supplier reads and GET changed_since agreed (pg_net 344481, HTTP 200). PR-2026-0002 remained picked_up with return on 27 December at 11:00 CET and total EUR 93.98. PR-2026-0003 remained rejected and PR-2026-0004 expired. The independent poll (344482, HTTP 200) observed one record and applied zero updates. The delivery table contained supplier events 1, 2 and 3 after excluding synthetic event -21. The partner row remained draft with API disabled, no controlled-mode setting and zero Ride24 bookings.

## Place fees agreed on 1 December 2026

The partner confirmed final place fees: for rentals of 1–4 days, Prishtina Airport pick-up EUR 10 and airport return EUR 10 (EUR 20 for both); from 5 days free; Pristina city and Prishtina Bus Station always free. **The partner includes these fees in `total` and `breakdown.place_fees`; Ride24 never adds them.** The sandbox acceptance criterion is removal of the EUR 10 `return_to_a_different_location` extra. Its LIVE catalogue status still needs supplier confirmation. Ride24 does not automatically charge it.

Changes (Premtimi only):
- `premtimi-catalog.mjs`: `provider_quote_data` drops `return_to_a_different_location` from offered extras and carries the supplier's `place_fees` for display/audit; the shown price stays the supplier total. The options form already listed only roof box, child seat and additional driver; `supplierTotal` rejects the one-way code.
- Airport ↔ city/bus-station one-way is prepared but **closed** until the partner confirms the new tariff is live in sandbox: `allowedPremtimiRoute(..., {airportOneWay})`, enabled per environment by `PREMTIMI_AIRPORT_ONE_WAY_ENABLED` in search and options. International returns and other domestic towns stay closed in every mode. Same-point airport rentals keep the existing behaviour.
- `expectedPlaceFees()` encodes the agreed table for verification only. Read-only certification action `place-fee-audit` (not yet deployed) quotes 1/4/5-day rentals for all nine directed pickup/return combinations among the airport, city and bus station. Each of the 27 cells requires an available model. Every available offer must report the requested days, EUR, the expected fee, a total equal to rental + Kasko + place fees + border fee, and no one-way extra in its extras list.
- Voucher terms PL/EN (`partner-voucher-notices.mjs`) now state the free city/bus-station points, the airport fees for 1–4 days, free from 5 days, and that any airport fee is already included in the price.
- Tests: `tests/premtimi-place-fees.test.mjs` (4 active + 1 pending). The pending test runs with `PREMTIMI_PLACE_FEE_AUDIT=<saved audit JSON>` once the partner confirms sandbox deployment. Voucher notice suite 16/16 (fonts via `VOUCHER_FONT_REGULAR/BOLD`).

After partner confirmation, deploy the existing sandbox certification function from this revision. Invoke its `place-fee-audit` action with the same server-side authorization as `read-office`. Save the HTTP 200 response body as a local JSON file and run:

```sh
PREMTIMI_PLACE_FEE_AUDIT=/path/to/audit.json node --test --test-name-pattern='sandbox place-fee audit' tests/premtimi-place-fees.test.mjs
```

Record the request ID, read time and result. An empty route, missing breakdown or failed cell leaves airport one-way closed. After a successful sandbox audit, the existing setting accepts `sandbox` (legacy `true` is sandbox-only). LIVE requires separate verification and the explicit value `live`.

## LIVE adapter (prepared, not activated)

`supabase/functions/_shared/premtimi-environment.mjs` binds every Premtimi call to exactly one environment. The environment is never taken from a request; it is derived from three server-owned facts that must agree:

1. `partner_api_credentials.api_url` of partner 510e5ce5-… (existing credential path);
2. `partners.api_settings.premtimi_environment` (`sandbox` default, or `live`);
3. the Edge secret of that environment, and for LIVE the operator-pinned `PREMTIMI_LIVE_API_URL`.

| Aspect | Sandbox | LIVE |
| --- | --- | --- |
| API URL | fixed `https://sandbox.rentacarpremtimi.com/api/partner/v1` | `https://rentacarpremtimi.com` or a sub-domain, HTTPS, default port, path `/api/partner/v1`, never a sandbox/staging/test/dev/demo/qa host; must equal `PREMTIMI_LIVE_API_URL` |
| Key (Edge secret) | `PREMTIMI_SANDBOX_API_KEY` | `PREMTIMI_LIVE_API_KEY`; identical keys in both secrets are rejected |
| Webhook signing secret (Vault) | `PREMTIMI_SANDBOX_WEBHOOK_SECRET` | `PREMTIMI_LIVE_WEBHOOK_SECRET` (separate; LIVE receiver not built, see below) |
| Ride24 partner reference | `R24-SBX-<booking id>` | `R24-PRM-<booking id>` |
| Workflow provider | `premtimi_sandbox` | `premtimi_live` |
| Paid fulfilment gate | `PREMTIMI_SANDBOX_CHECKOUT_ENABLED=true` + `sk_test_` Stripe + `@example.invalid` driver | `PREMTIMI_LIVE_FULFILLMENT_APPROVED=true` + `sk_live_` Stripe; while `PREMTIMI_LIVE_PUBLIC_SALES` is not `true`, only the booking client equal to `PREMTIMI_CONTROLLED_USER_ID` may pay |

Further guarantees:
- **Partner identity**: `testProviderConnection` calls `GET /ping`; `data.partner` must be `ride24`; if the supplier reports `data.environment`, it must match (sandbox ↔ live/production). Without it, the pinned host and separate key are the binding.
- **Switch and rollback safety**: a payment workflow prepared in one environment can never be created, read or cancelled in the other (`PREMTIMI_ENVIRONMENT_SWITCHED`); such a booking stops in manual review instead of reaching the wrong supplier.
- `loadPartnerCredentials` has a Premtimi-only branch that never forwards database tokens; keys come only from Edge secrets.
- Search, booking options, checkout revalidation, supplier create, status reads and cancellation all use the same binding (`provider-adapters.ts`, `booking-options`, `api-provider-fulfillment.ts`). The recovery lookup reads by the stored Ride24 reference instead of a hard-coded `R24-SBX-` prefix.
- **Synchronisation and statuses**: LIVE uses the existing paid workflow (`api-payment-runtime` / `api-payment-flow`) — `pending`→provider_pending, `confirmed`→voucher/finalize, `rejected`/`cancelled`/`expired`→one refund; `picked_up`/`completed` or any price/route/extra mismatch→manual review, never an automatic voucher or refund. No Ride24 approval timeout is applied: the supplier's own expiry (`expired`) leads to the single refund. The sandbox reconciliation (`premtimi_sandbox` schema, `PREMTIMI_SANDBOX_POLL_ENABLED`) stays sandbox-only.
- **LIVE webhook**: not built on purpose. LIVE launch is polling-first through the existing workflow. A LIVE receiver (separate function URL and `PREMTIMI_LIVE_WEBHOOK_SECRET`) is added only once the partner confirms the LIVE signing contract.
- Sandbox protections (certification function pinned to the sandbox host, test-driver e-mail, Stripe TEST requirement) are unchanged.
- Tests: `tests/premtimi-environment.test.mjs` (10 tests, in CI) covers key separation, host allow-list, environment mismatch, identity, gates, controlled e-mails and switch protection.

## Controlled access for an owner-only LIVE booking (prepared, OFF)

Premtimi-only gate that lets **one server-named owner account** search, quote, add extras, book and pay while public sales are closed (`partners.api_enabled=false`). Everyone else, including anonymous users, continues to see no Premtimi offers. Module: `_shared/premtimi-controlled-access.mjs`. It reuses the existing Supabase JWT check (`auth.getUser`) and the existing Ride24 admin role (`profiles.role='admin'`, as in `requireAdmin`).

Access is granted only when **all** hold:
1. Edge secret `PREMTIMI_CONTROLLED_ACCESS_ENABLED=true`;
2. Edge secret `PREMTIMI_CONTROLLED_USER_ID` = the owner's auth user UUID (the server names the account; nothing comes from the client);
3. the caller's verified JWT belongs to that user and `profiles.role='admin'`;
4. `partners.api_settings.premtimi_controlled_live = true` (database switch);
5. Premtimi partner row active, `api_enabled=false`, environment binding valid.

| Step | Server-side check |
| --- | --- |
| Search (`search-api`) | Extra location set for partner 510e5ce5-… with `api_enabled=false` is read only after the gate passes; the public query (`api_enabled=true`) is unchanged. With the mode off there is no extra work at all. |
| Quote, extras, border, DOB (`booking-options`) | For Premtimi with closed sales the gate must pass (previously any authenticated user holding a quote id could call it). |
| Booking (`create-booking-request`) | Premtimi with closed sales requires the gate **and** the LIVE environment (`canBook`). In sandbox the owner may only browse and quote. |
| Checkout (`create_checkout_session`) | Same as booking, checked again before any Stripe session. |
| Payment workflow (`api-provider-fulfillment`) | LIVE requires approval + Stripe LIVE + booking client = `PREMTIMI_CONTROLLED_USER_ID` (replaces the earlier e-mail list). |

**Immediate switch-off**: `update partners set api_settings = jsonb_set(coalesce(api_settings,'{}'), '{premtimi_controlled_live}', 'false') where id='510e5ce5-60e7-4c51-82d5-0308bcf9b446';` (or unset `PREMTIMI_CONTROLLED_ACCESS_ENABLED`). Search, options, booking and checkout close at once. A controlled booking that is already paid still completes or refunds through the normal workflow; to stop dispatch too, unset `PREMTIMI_LIVE_FULFILLMENT_APPROVED`.

Tests: `tests/premtimi-controlled-access.test.mjs` (7) — owner admin LIVE allowed and can book; owner in sandbox browse-only; off by default and closed by each switch; other account, another admin, non-admin owner id, anonymous, anon key, forged/Basic token refused; public sales open, inactive partner, failed lookups refused; source wiring in all four entry points with the public query unchanged. Payment gate covered in `premtimi-environment.test.mjs`. `deno check` of the four entry points: same diagnostic counts as main.

Limits: Premtimi location names may still be visible wherever the clients read `partner_locations` directly (not offers or prices). The gate only applies while `api_enabled=false`; once public sales open it is inert.

## Full E2E and Android: status

**Full linked E2E (search → options → driver/DOB/licence → quote → Stripe TEST checkout → Ride24 booking → supplier create → confirmation → voucher → e-mail → PUSH → cancel/reject → single refund): NOT executed — BLOCKED.** Reasons:
- The only Supabase project is production (`zwyerdeuvyzgkgwglowr`, no branches). Its shared functions (`search-api`, `booking-options`, `create-booking-request`, `create_checkout_session`, `stripe-webhook`, `api-booking-dispatch`) run main code without Premtimi, and its `STRIPE_SECRET_KEY` is the production key, so the sandbox checkout gate cannot open there. Deploying branch code to these shared functions would change every partner and is outside the agreed scope.
- The local schema restore described above is on the owner’s workstation. This Work session has no Docker daemon/socket, no local supplier or Stripe TEST keys and no linked Supabase branch. Edge secrets (Premtimi sandbox key, Stripe TEST key) cannot be exported, so a local stack would need them supplied by the owner.
- A new paid sandbox booking would also need an office decision from the partner, which this session may not request.

What is covered instead: real supplier calls (16/16, 30 Nov), real city offers in both directions (above), Stripe TEST intents/refund on the two fixtures, shared workflow and duplicate-protection unit tests (one voucher per confirmation, one refund per rejection/expiry, no re-create after an ambiguous dispatch, duplicate/older webhook observations without effects).

**Android handoff to Claude — 1.0.30 TEST.** Version supplied by the owner. Device behaviour is unverified. For the controlled account, supply the signed-in JWT to search and options. Preserve the selected pickup/return IDs and server quote, re-quote after changing dates, border or extras, and submit the latest derived `api_quote_id`, `pricing_version=2`, `pricing_fingerprint`, extras and full `premtimi_birth_date` with the booking. An additional driver requires the saved driver ID and matching extra selection; the main driver's licence date comes from their saved record. Show the authoritative pickup amount, online PLN fee, included Kasko and optional extras in PL/EN. Verify Stripe TEST return/cancel redirects, voucher access, push token registration and receipt on the test device. A version number alone provides no evidence for these checks.

**E-mail and PUSH**: unchanged shared paths (`email-worker`, `client-push`, `generate-voucher`). Delivery for a Premtimi booking has not been observed in this continuation (no Ride24 Premtimi booking exists).

**New isolated delivery test.** On this revision, the actual `createVoucherPdf` renderer generated a 91,635-byte PDF for a synthetic Premtimi booking using local assets. A real SMTP connection to a loopback-only mailbox delivered the attachment; the decoded MIME payload matched the generated bytes exactly. This exercise covered PDF rendering and local SMTP transport. The Stripe checkout, database-backed email worker and handset PUSH were outside this test.

**Quote and rollback review.** Search and accepted quotes now carry their server-selected Premtimi environment through options and payment revalidation. Quotes issued before the marker existed are accepted only in sandbox. A switch of environment invalidates a prior quote even when the offer and price match. Prepared workflows retain their environment-specific reference checks. Targeted tests cover direction changes, pre-marker quotes and environment-scoped airport approval.

## Continuation on 2 December 2026 (Claude, after the ChatGPT Work hand-over)

Branch head at start: fe853c3, already containing main a177baf (#216, #217); no rebase needed. Partner row: `api_enabled=false`, `api_status=draft`, `active=true`, `api_settings=null`, 0 Ride24 bookings.

| Check | Observation |
| --- | --- |
| Supplier reads (07:02 UTC, pg_net 345102, HTTP 200) | Direct GET and changed_since agree: 0002 `picked_up` (return 27 Dec 11:00 CET, EUR 93.98), 0003 `rejected`, 0004 `expired`. No supplier write. No new webhook since event 3; partner has not yet corrected 0002 to `confirmed`. |
| Sandbox catalogue (pg_net 345103, HTTP 200) | 17 models. Extras still list `return_to_a_different_location` EUR 10, so **the agreed airport place-fee tariff is not yet live in sandbox**. Deployed certification function has no `place-fee-audit` action (pg_net 345104 → 400); not deployed, because the audit would fail on the old tariff. Airport one-way stays closed. |
| Local E2E in CI | `Partner local E2E` had failed since cb6b4ce: `generate-voucher` 502. Redacted Edge log: `RangeError: "value" argument is out of bounds` in `@pdf-lib/fontkit` subset encoding inside the CLI 2.75 edge runtime. The same `createVoucherPdf` code under Deno 2.9 (npm imports) produced a 78,625-byte PDF with the repository fonts, and the Node voucher-notice suite passed 16/16, so the defect is in the old local runtime, not Ride24 code. With CLI 2.122.1 the whole suite passed on a scratch branch: payment replay/dispatch, signed webhook + replay + poll convergence, Mailpit Auth e-mail, unpaid voucher blocked, confirmed PDF in private Storage, one queued e-mail after replay. Workflow and runner now pin/require 2.122.x. |
| Regression (this Linux session) | Same Node globs on main a177baf and on this branch: identical failing set except two Premtimi suites that only lacked `@electric-sql/pglite` here; with it, all Premtimi suites 41 pass, 1 pending (place-fee audit). Remaining local failures are missing PostgreSQL/jsdom/typescript in this session and reproduce on main. Authoritative regression is GitHub Actions. |
| GitHub Actions on e40cd61 | 11/11 checks succeeded, including `Partner local E2E` (all five local stages PASS; external Stripe TEST skipped on the public runner without a key) and API Compatibility QA. Scratch branch `ci/premtimi-e2e-debug` can be deleted by the owner (this session may not delete refs). |
| Android 1.0.31 | Source is not in this repository. No server change in this session touches shared contracts; no Android change is needed. |

## Owner test scenario (isolated environment, before LIVE)

> Superseded on 2 December 2026 by the owner decision below: the acceptance test is the controlled production booking. Kept for reference only.

Pre-requisites: the free local Supabase stack on the owner’s Docker host, with its own Auth, Postgres, Storage and mail capture with this branch deployed, a synthetic Premtimi partner enabled only in the local database, `PREMTIMI_SANDBOX_API_KEY`, a Stripe TEST `STRIPE_SECRET_KEY` and webhook secret, `PREMTIMI_SANDBOX_CHECKOUT_ENABLED=true`, a synthetic account ending in `@example.invalid` with mail captured by a local SMTP mailbox, saved driver licence date, and a test build of the WWW client and Android app pointing at that environment.

1. WWW and Android, PL and EN: search Pristina → Prishtina Bus Station and back; check Ride24 categories, model names without "or similar", supplier photos, location names, prices equal to the supplier total, Kasko shown as included, no EUR 10 fee.
2. Open options: select roof box, child seat, additional driver; switch border to Schengen and confirm the price is re-quoted; enter the full date of birth; confirm the licence date is taken from the profile.
3. Pay with Stripe test card 4242…; confirm return redirects on WWW and Android.
4. Verify in the database: one `bookings` row, one `api_booking_workflows` row with the PaymentIntent, `prepared_quote.request.partner_reference = R24-SBX-<booking id>`, supplier reference `PR-…` stored once.
5. Ask the partner to confirm. Verify one voucher (PL/EN), one e-mail, one PUSH; re-run the worker and replay the Stripe webhook — no second voucher/e-mail/PUSH.
6. Second booking: ask the partner to reject (or let it expire). Verify exactly one Stripe TEST refund of the paid amount, one notice; replay the worker — no second refund.
7. Client cancellation in WWW and Android: verify supplier status `cancelled`, refund per the cancellation policy, status shown in both clients.

## Regression

Run on 1 December 2026 on the owner's Windows workstation, three LF checkouts (main fda98a3, previous head 11ffef8, new head), same globs (`tests/*.test.mjs`, `tests/backend-hardening/test-*.mjs`), Node 24.13.1:

| Checkout | tests/backend-hardening | tests | Failing tests |
| --- | --- | --- | --- |
| main fda98a3 | 677 pass / 47 fail | 54 pass / 37 fail | 84 |
| 11ffef8 | 678 / 48 | 69 / 37 | 85 |
| this branch (place-fee commit) | 678 / 48 | 83 / 37 | 85 |
| this branch (controlled-access commit) | 678 / 48 | 90 / 37 | 85 (identical set) |

- The failing set of this branch is **identical** to 11ffef8. The only difference from main is the Premtimi voucher test, which on Windows fails like every voucher test because `/usr/share/fonts/.../DejaVuSans.ttf` is absent; with `VOUCHER_FONT_REGULAR/BOLD` set to Arial the whole voucher-notice suite passes 16/16.
- Windows-only failures (no PostgreSQL for the `*-db` suites, Linux font paths, Caravel suites needing their Linux fixtures) explain why these counts differ from Work's Linux run (1275/1286). The 11 failures Work reported on main (admin partner address 1, historical payment source snapshot 1, SEO mobile navigation 1, Stripe cancellation harness 8) are all inside the identical main/branch failing set here; none touches Premtimi code paths or blocks a safe Premtimi deployment, so they remain separate issues and were not changed.
- GitHub Actions on 75b6445 (controlled-access gate, Linux): 10/10 checks succeeded. Its first version (4472491) failed API Compatibility QA because `search-api` imported the gate module on every search; the module is now loaded only when `PREMTIMI_CONTROLLED_ACCESS_ENABLED=true`, so with the mode off `search-api` behaves exactly as on main.
- GitHub Actions on the pushed head ce34e41 (Linux): 10/10 checks succeeded, including the API compatibility suite with the new `premtimi-environment` and `premtimi-place-fees` tests.
- Premtimi suites: 36 pass, 1 pending (sandbox place-fee audit awaiting partner confirmation).
- `deno check` of changed entry points: same 25 pre-existing diagnostics as main, none new.

## Partner actions still required

1. Continue the agreed office sequence on PR-2026-0002: correction back to `confirmed` (requested), then cancellation by the partner. `picked_up` passed: webhook event_id=2 at 14:35:10 UTC, confirmed independently via Supabase and GET API, price still EUR 93.98.
2. Provide the LIVE API base URL (exact host) and the LIVE API key through the normal secret channel.
3. Confirm the LIVE account identity: `GET /ping` returning `partner: ride24`, ideally with `environment: production`.
4. Provide the LIVE webhook signing secret and confirm the same signature contract (or confirm LIVE may run polling-only at launch).
5. Confirm that the agreed place fees (1 Dec) are live in sandbox and `return_to_a_different_location` is no longer offered; until then airport one-way stays closed. International returns stay closed.
6. Confirm that LIVE prices, Kasko inclusion, free city/bus-station returns and the 18–67 / 1-year licence rules equal sandbox.
7. Process (confirm in the office) one controlled LIVE reservation from Ride24 after owner approval, and then its cancellation.

## Owner decision, 2 December 2026, 08:46 CET

The local E2E environment and Stripe TEST configuration are frozen as they are (CI 11/11 on e40cd61). They will not be extended. The final acceptance test is a **controlled production booking**, as for Fast and Arvent: Stripe LIVE, a real Premtimi LIVE reservation, owner account only. The owner performs the standard refund manually after the cancellation. Existing refund rules are unchanged: manual after a standard client cancellation, and automatic single refund after supplier rejection or expiry. Android 1.0.31 and the working partners stay unchanged. Public sales stay closed until the controlled LIVE booking passes and the owner approves.

## Production procedure (controlled LIVE test)

Each step needs the owner's go-ahead. Stop at the first failed check and go to Rollback.

### 1. Merge PR 200 and deploy with Premtimi sales closed

1. Pre-checks: PR CI green on the head. `partners` row 510e5ce5-… shows `api_enabled=false`, `api_status=draft`, `api_settings` without `premtimi_controlled_live`. No Premtimi workflows exist. Edge secrets `PREMTIMI_CONTROLLED_ACCESS_ENABLED`, `PREMTIMI_LIVE_FULFILLMENT_APPROVED` and `PREMTIMI_LIVE_PUBLIC_SALES` are unset.
2. Record, for rollback, the deployed version and the source commit of every function below (`supabase functions list`).
3. The owner merges PR 200, with a merge commit and no squash of unrelated history. No database migration is part of this PR.
4. Deploy from the merged `main` **only** the functions on the Premtimi path, one at a time, with the repository `config.toml` (it keeps `create_checkout_session verify_jwt=false`): `search-api`, `booking-options`, `create-booking-request`, `create_checkout_session`, `stripe-webhook`, `api-booking-dispatch`, `api-booking-status-sync`, `generate-voucher`, `client-cancel-booking`, `api-partner-admin`. The other functions that import the changed shared modules are not redeployed and keep running their current build. `premtimi-sandbox-*` stay as deployed.
5. Smoke test immediately after each deployment, with no new bookings. Search, read-only options and a quote for Fast, Arvent, Caravel, AVIA, Renteon and one local partner: same offers and prices as before the deployment. Anonymous and normal-user search shows **no** Premtimi offer. Check function logs for new errors.

### 2. LIVE configuration (after the partner sends the address and key)

1. Edge secrets: `PREMTIMI_LIVE_API_KEY`, which must differ from the sandbox key, and `PREMTIMI_LIVE_API_URL`, the exact base URL: HTTPS `rentacarpremtimi.com` or a sub-domain, path `/api/partner/v1`. Do not set `PREMTIMI_LIVE_FULFILLMENT_APPROVED` yet.
2. In one transaction: `partner_api_credentials.api_url` = the LIVE base URL and `partners.api_settings.premtimi_environment='live'`. `api_enabled` stays false.
3. Admin connection test: `GET /ping` returns `partner=ride24`, and `environment`, if reported, is production.

### 3. Verify real offers and prices (read-only)

Through the admin connection test and searches as the owner after step 4, with no booking:
- Locations: Prishtina Airport, Pristina city and Prishtina Bus Station are present. Models carry Ride24 categories, display names without the supplier's "or similar", and supplier-owned photos.
- Price shown = supplier `total` + border fee only. CASCO (Kasko) is included in the price. No deposit, no credit card required, unlimited km. Payment at pickup, plus the separate Ride24 booking fee (PLN, online).
- Extras: roof box (paid), child seat and additional driver (free). Re-quote after a change of border or extras.
- Place fees, compared with `total` and `breakdown.place_fees`:
  - 1–4 days, airport pickup: +10 EUR; airport return: +10 EUR; both: +20 EUR.
  - 5 days or more, airport: 0 EUR.
  - City and bus station: 0 EUR.
  - Ride24 never adds a fee of its own.
- `return_to_a_different_location` is not offered. If LIVE still offers it, airport one-way stays closed (`PREMTIMI_AIRPORT_ONE_WAY_ENABLED` unset). Only same-point and city↔bus-station rentals are tested.
- Driver rules: 18–67 years and one year of licence.

### 4. Owner-only access

Set `PREMTIMI_CONTROLLED_USER_ID`, the owner's auth UUID (`profiles.role='admin'`), then `PREMTIMI_CONTROLLED_ACCESS_ENABLED=true`, and in the database `api_settings.premtimi_controlled_live=true`. Keep `api_enabled=false`. Check that a second account and a logged-out session see no Premtimi offers on WWW and on Android 1.0.31.

### 5. Real booking

1. Set `PREMTIMI_LIVE_FULFILLMENT_APPROVED=true`. The production `STRIPE_SECRET_KEY` (`sk_live_`) is used unchanged.
2. The owner books on WWW (or Android 1.0.31): a city or bus-station rental, preferably with a date far ahead and at least one extra. The owner pays the Ride24 fee with Stripe LIVE.
3. Check:
   - exactly one `bookings` row and one `api_booking_workflows` row;
   - `partner_reference=R24-PRM-<booking id>`;
   - one supplier `PR-…` reference;
   - the price equals the supplier total.
4. The partner confirms in its office. Check: workflow `confirmed`, one voucher PDF (PL/EN terms: CASCO, airport fees, free city and bus station), one confirmation e-mail, and one PUSH on the owner's device. A re-run of the worker sends no duplicate.

### 6. Cancellation and synchronisation

The owner cancels as a client on WWW or Android. Check that the supplier status is `cancelled` (status sync, GET API) and that Ride24 shows "cancelled" in both clients. Following the existing rules there is **no** automatic refund: the owner issues the standard refund manually in Stripe. Check that no second refund is created by the system. Then switch off the owner-only mode: `premtimi_controlled_live=false` and unset `PREMTIMI_CONTROLLED_ACCESS_ENABLED`. Record the evidence in this README.

### 7. Public sales (only after a passed step 5–6 and explicit owner approval)

`PREMTIMI_LIVE_PUBLIC_SALES=true`, `api_enabled=true`, `api_status` according to the existing release convention. Monitor the first public bookings.

## Rollback

1. Close new sales: `api_enabled=false` (and `api_status=draft`), set `api_settings.premtimi_controlled_live=false`, unset `PREMTIMI_CONTROLLED_ACCESS_ENABLED`, `PREMTIMI_LIVE_PUBLIC_SALES` and `PREMTIMI_LIVE_FULFILLMENT_APPROVED`. New payments stop at the checkout gate (`ADAPTER_NOT_READY` / `API_PAYMENT_FLOW_PAUSED`).
2. Keep `PREMTIMI_LIVE_API_KEY`, `PREMTIMI_LIVE_API_URL` and the LIVE configuration while any LIVE workflow is open: status reads for in-flight bookings do not depend on the sales gates and continue through the existing workflow.
3. Only when no LIVE workflow remains, return `api_url` to the sandbox URL and `premtimi_environment` to `sandbox`. Any workflow from the other environment then stops with `PREMTIMI_ENVIRONMENT_SWITCHED` (manual review) instead of reaching the wrong supplier.
4. Compare pending and paid bookings individually with supplier status and Stripe before any cancellation or refund. Never replay a supplier create to resolve an uncertain response.
5. If a shared function must be rolled back, redeploy its recorded revision after checking later deployments for other partners; verify existing partners and in-flight Premtimi reservations afterwards.

### Reusable local partner E2E

From a checkout of this branch on Windows, start Docker Desktop (Linux containers).
Install Node 24 and **Supabase CLI 2.122.1 or a newer 2.x** on PATH (CLI 2.75 ships an
edge runtime whose fontkit subsetting crashes the voucher function with HTTP 502; CLI 3.x
rejects the `[inbucket]` config). The runner checks the version. From the repository directory run:

```powershell
powershell -ExecutionPolicy Bypass -File .\tests\partner-e2e\run.ps1
# optional Stripe TEST smoke; key asked without echo, kept only in process memory:
powershell -ExecutionPolicy Bypass -File .\tests\partner-e2e\run.ps1 -StripeTest
```

Linux/macOS: `node tests/partner-e2e/run.mjs`. The first run downloads the CLI's
local container images. Keep ports 58320–58324 and 58383 available. Each run
uses a new temporary project ID and removes its own containers and volumes.
Only the payment fixture schema, the existing payment migration, sandbox
SQL, Premtimi webhook and existing voucher function are copied. The suite needs no hosted Supabase
project, production dump, customer records or supplier credentials.

The suite checks a synthetic payment replay and single dispatch in PostgreSQL,
signature rejection, valid and duplicate webhook delivery over HTTP, convergence
with the polling observation RPC, PDF generation in private local Storage, a single queued booking email, and local Auth email delivery to Mailpit. The PDF uses repository-local PL/EN subsets of the upstream Roboto Regular and Medium test fonts on all platforms.
The fixture calls the verified-payment RPC directly. It does not exercise Stripe
Checkout, a supplier order, delivery of the queued Ride24 voucher email or device PUSH.

Optional separate Stripe TEST smoke: copy `tests/partner-e2e/.env.example` to
`tests/partner-e2e/.env` and set a dedicated test key. The runner creates a
PLN 5 test PaymentIntent, issues a refund, replays the refund with the same
idempotency key and verifies its amount and final state. The workflow runs
without Stripe credentials on a standard public-repository GitHub runner.

## 2026-12-04 — sandbox passed; isolated LIVE readiness and webhook deployed

This entry supersedes the earlier polling-only receiver-not-built note. Public sales remain closed; no production booking or payment was made.

- Supplier confirmed the agreed airport tariff and removed the different-location extra. Sandbox certification v13: request 347912, HTTP 200, 27/27 route-duration cells and 459/459 model prices pass (1/4/5 days). Request 347914 confirms 17 models, roof box EUR 7/day, child seats and additional driver free. Request 347913: GET and changed_since agree on PR-2026-0002 cancelled, 0003 rejected, 0004 expired. Signed sandbox events 4 and 5 record confirmed and cancelled on 4 Dec, 10:30:43 and 10:31:19 UTC.
- LIVE URL supplied by partner: https://rentacarpremtimi.com/api/partner/v1. LIVE key is not yet available. Partner authorizes polling meanwhile and a separate signing secret/endpoint. The newer guide/OpenAPI mentioned by partner has not yet been received in this workspace; the earlier 30 Nov documents establish raw-body HMAC-SHA256, timestamp and event-ID contract, confirmed in sandbox.
- `premtimi-live-audit` v1 is deployed with JWT verification and exact service-role authorization. It is read-only with respect to bookings, Stripe and local DB, uses the pinned supplier URL and separate LIVE key, checks identity, catalogue, three agreed domestic points, extras, 27 place-fee scenarios and polling. Status 347919: HTTP 200, key_present=false, url_pinned=false, all sale/fulfilment gates false. Audit without key 347920: 409; no auth 347921: 401; unsupported action 347922: 400. Actual LIVE audit remains untested until credentials arrive.
- `premtimi-live-webhook` v1 deployed at https://zwyerdeuvyzgkgwglowr.supabase.co/functions/v1/premtimi-live-webhook with verify_jwt=false and mandatory raw-body HMAC, separate LIVE secret in Vault `PREMTIMI_LIVE_WEBHOOK_SECRET`, size/timestamp/header/reference validation. Private `premtimi_live.delivery` stores only minimal event metadata; no raw payload/driver PII. Both RPCs are invoker functions executable only by service_role; RLS enabled, anon/authenticated have no private-schema access. Migrations are recorded in Supabase history and this branch. No shared payment or partner functions redeployed.
- Webhook exact event-ID dedup and LIVE reference binding. Only a matching already-paid, pending, LIVE-pinned workflow with known supplier reference can wake the existing reconciliation worker, which independently reads supplier status. Existing five-minute scheduled poll is fallback. Post-fulfilment supplier cancellation/rejection/expiry or booking.changed for a matched paid booking goes to manual review, never a new order or direct automatic refund; other statuses are recorded. No change to existing Stripe/refund policies. The matched-workflow paths must be checked with real LIVE booking/partner event; no synthetic bookings were inserted into production.
- HTTP tests: first valid/duplicate exposed a SQL disposition qualification error (503); follow-up migration fixed it. Retest 347938/347939: both 200, exactly one unmatched synthetic delivery, then only that synthetic record removed. Bad signature 347930 and stale 347931: 401; sandbox reference 347932 and header mismatch 347933: 400; unsigned 347934: 401. Secret generated in Vault without returning its value to chat or git. Owner must convey it through the agreed one-time link; never send service-role or sandbox credentials.
- At 11:11:37 UTC partner remains draft/api_enabled=false, sandbox credential URL unchanged, 0 locations, 0 Ride24 bookings, 0 real LIVE deliveries. No LIVE key/config activation, Stripe charge, refund or public sale.

### Remaining release steps
1. Owner securely stores supplier-issued LIVE key and exact LIVE URL in Edge Function secrets `PREMTIMI_LIVE_API_KEY` and `PREMTIMI_LIVE_API_URL`. Existing tools do not set Edge secrets; do not put any key in chat, git, or logs. Owner retrieves only the Premtimi LIVE signing secret in the authenticated dashboard and sends to supplier via the same one-time-link method as sandbox, with LIVE webhook URL above. The two environments remain separate.
2. Call service-role-only LIVE audit (action audit) before switching the partner credential URL; require all checks pass. Confirm latest supplier documentation and terms. Then configure LIVE credential URL and `premtimi_environment=live`, import/normalize the three Kosovo domestic locations only, verify offers, exclusions and correct prices. Keep sales closed. Enable airport one-way only for LIVE after successful LIVE audit.
3. Set controlled access for the owner's authenticated administrator account using the existing approval gates. Check public invisibility and quotes; make one real controlled Stripe LIVE booking with supplier's agreement. Verify single paid workflow and supplier reference, confirmation, voucher, email, PUSH, and real webhook/poll convergence. Owner cancels and performs the agreed manual standard refund. Test/review matched webhook reconciliation and post-confirmation supplier-change review policy. No other partner changes.
4. Disable controlled access after the booking, review results and obtain separate owner approval for public release. Rollback closes Premtimi gates, leaves paid/in-flight workflows reconcilable and does not touch the sandbox secret or other partners.

## 2026-12-05 — LIVE key verified; Kosovo catalogue staged

Partner enabled the LIVE account, configured the LIVE webhook and agreed to a real controlled booking/payment/cancellation (notify their office first). LIVE key is saved in Edge secrets; pinned URL verified. No key returned to logs/chat. Audit v4 accepts explicit null for free domestic points only; all quotes must still reconcile. Request 349393 HTTP 200: 27/27 route-duration cells, 405/405 available-model quotes, 17 catalogue models, 15 available for the test period, extras and polling passed. Identity ride24, environment unreported by ping but pinned host and separate key checked. Stripe LIVE present. Public sales, fulfillment approval and airport-one-way flags false at request 349391.

Imported three API-managed points (external IDs 1/2/5): Prishtina International Airport (PRN), Pristina City, Pristina Bus Station; Kosovo/Pristina canonical country/region/city; EN/PL dictionary. All location surcharges in local tables zero to prevent duplicate fees. No Albania or North Macedonia point imported. Seventeen car classes are API-managed with 0 catalogue price (supplier quote supplies actual price), six Ride24 categories: A 3 (2 active), B 7, C 4, D 1, E 1, F 1. Explicit model mapping matches existing Ride24 catalogue rather than supplier category labels. The supplier code vw-polo-automatic currently reports transmission manual; this one group is disabled pending supplier correction. No invented transmission, no forced availability. Audit v5 catalogue request 349401 HTTP 200, 17/17 mapped records match DB and active flags. Partner credential URL and server setting premtimi_environment=live switched together, status synced, minimum lead 2h, api_enabled=false. Anonymous PRN search request 349400 HTTP 200, count 0 (sales closed).

Search/admin changes in PR #224 still require CI/deployment verification. The existing generic API admin lifecycle must not erase the environment or bypass the release gates; targeted guard and settings preservation added. Before public activation, verify the LIVE fulfillment/public-sales and airport-one-way Edge secrets and the updated search deployment; notify supplier and run the real controlled booking/payment/cancellation as agreed. Existing other partners and refunds unchanged. Do not use the generic API configuration form to change Premtimi credentials.

## 2026-12-05 — production certification and close-out

**Current operating state supersedes earlier staging instructions.** Owner authorized public launch. Premtimi is active in LIVE with three normalized domestic locations and sixteen active groups (seventeen imported); vw-polo-automatic remains disabled because the supplier reports a manual transmission. No international one-way return enabled. Minimum rental one day, minimum booking lead 48 hours (24h supplier confirmation window plus buffer); production checks at 24h/47h blocked and 49h returned offers. Public Ride24 search verified 98/98 reconciled quotes over seven searches; the earlier 405/405 supplier quote audit passed all 27 route-duration cells. No other partner changes.

Real booking R24-CA13CB / PR-2026-0143, 7–8 Dec 2026, PRN pickup and Pristina city return, selected regional_serbia border package, child seat and additional driver. Confirmed supplier total EUR 66.99: rental 30.00, Kasko 6.99, airport 10.00, border 20.00. Ride24 online PLN 5.96, gross EUR 68.33. Stripe LIVE payment succeeded at 15:15:10 UTC; one payment and one supplier reference. Initial checkout failed with HTTP 409 due to Renteon-only accepted-quote guard; fixed in merged PR #226 (targeted Premtimi LIVE check). User paid existing booking, no duplicate payment. Supplier confirmed 15:19:22 UTC; actual signed webhook event 1 received 15:20:10 UTC, workflow fulfilled/confirmed 15:20:09 UTC, voucher ready and confirmation e-mail sent. Reconciliation can observe the status before webhook arrives. Confirmation PUSH initially skipped CONFIRMED_SCOPE; owner appended Premtimi to existing CLIENT_CONFIRMED_SCOPE without changing other partners. Dry-run request 349477 HTTP 200 would_send=1 before cancellation; no stale confirmed PUSH was sent after cancellation.

PR #227 separated included airport/cross-border fees from rental, exposed supplier border tariffs and web dropdown labels, regenerated voucher and improved layout. PR #228 labels actual confirmed package: AL/MK/ME, RS, AL/MK/ME/RS, Schengen + all those countries (guide section 8 confirms Schengen covers all others). Both PRs merged after CI success, including isolated E2E. Production booking-options v48 and generate-voucher v160. Regeneration request 349478 returned HTTP 200 and user verified border labels in voucher. Targeted administrator update to the existing test booking's display snapshot split the original accepted rental row into rental EUR 38.33 gross / EUR 36.99 partner, airport EUR 10, border EUR 20; all totals and selections unchanged, original accepted quote/fingerprint retained. No re-charge, no duplicate confirmation e-mail. Existing Android details consume server snapshot; actual refreshed view not separately confirmed. WWW changes merged; public static asset fetch could not be verified in this session. Native Android selection-label and post-payment UI polish remain for next APK build; no current native source archive accessible in this session.

Client cancelled from APK at 15:50:57 UTC, client-cancel-booking HTTP 200. Persisted supplier API cancellation response reference PR-2026-0143/status cancelled (adapter checks real supplier reference before cancellation and supplier status before recording success); local booking status/api_status cancelled, manual_review=false, voucher cancelled, historical fulfilled workflow remains confirmed intentionally, no reprocessing. Cancellation email sent; actual FCM sent 1/1 and owner confirmed receipt on device. No separate cancellation webhook observed as of 15:57 UTC; API documentation describes webhooks for office-side changes; absence is not evidence that cancellation failed. No independent post-cancel supplier GET in this session. A proposed extra read-only auditor action could not be invoked due tool security restriction and was reverted to the previously certified auditor (production v11); no supplier writes in close-out.

Stripe LIVE charge checked after cancellation: amount received PLN 5.96, amount_refunded=0. **Customer-initiated cancellation must not automatically refund Stripe.** Admin controls refund and amount manually; no refund performed here. Automatic refund policy for pre-fulfillment definitive supplier failure is unchanged. Paid roof box: actual stored LIVE quote rows 47 x EUR 7 for 1 day, 112 x EUR 21 for 3 days, 14 x EUR 35 for 5 days (173 quotes total). Automated options/fulfillment tests include roof box and free extras; roof box was not selected in this real paid test, so paid-extra end-to-end live booking remains unobserved. No second charge to prove it. Public production active; remaining follow-up evidence: real confirmation PUSH on next confirmed booking, partner-originated cancellation webhook if relevant, full paid-extra live booking, Android selector labels/payment-return UX and public static WWW verification. Do not mark those as tested when only code/dry-run/quote evidence exists. No paid services added.


## 2026-12-08 — airport tariff update (supplier notification)

Airport pickup AND return: EUR 20 for one day, free from two days. Airport pickup OR return: EUR 10 for 1–4 days, free from five days. The supplier reports `place_fee_same_place_free_from_days=2` at PRN. Supplier `/offers` and booking totals remain authoritative. Do not recalculate accepted historical bookings. Existing pre-payment revalidation remains enabled; do not silently accept a changed total. The read-only audit matrix now covers 1–5 days (45 cells); no scheduled polling is added and the existing LIVE public-sales guard is unchanged. Premtimi voucher retains the booked cross-border cover, but general terms are in the separate rental document. Update section 5 of that document separately; do not rewrite previously accepted documents. New sandbox/LIVE evidence and customer recovery UX still require verification before release.
