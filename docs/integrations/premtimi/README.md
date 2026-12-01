# Premtimi sandbox, PR 200

Ride24 partner 510e5ce5-60e7-4c51-82d5-0308bcf9b446, provider custom, API disabled, status draft. Partner configuration is EUR, age 18–67 and one year of licence experience. The server reads PREMTIMI_SANDBOX_API_KEY only from Edge secrets. HTTPS host and partner UUID are pinned.

## Supplier certification on 30 November 2026

The service-role-only premtimi-sandbox-certification function with action cycle created and cancelled fictional booking PR-2026-0001. All 16 requests returned the expected status. Ping, catalogues, offers, creation, idempotent replay, 409 price_changed, PATCH, cancellation, 409 reference_used and changed_since passed. Two child seats, one free additional driver and the paid roof box were selected. For audi-a3-automatic, 1/2/3 days cost EUR 46.99/93.98/128.97, including Kasko 6.99/13.98/8.97 respectively. The 3-day Schengen offer cost EUR 223.97.

Prishtina Airport to Pristina gave the same base total as a same-location return, and listed return_to_a_different_location at EUR 10 among optional extras. On 1 December the supplier confirmed free city and bus-station returns in both directions. Search and checkout now permit this pair. Different-location airport returns stay blocked. The Tirana example conflicts with international one-way restrictions. SIPP data is absent. Preserve supplier model IDs and display Ride24 categories. Only supplier-owned photos are shown until both clients support adjacent credit.

## Office transitions and polling

The office confirmed PR-2026-0002 and rejected PR-2026-0003. At 15:33:44 UTC all three individual GETs and changed_since agreed. Both changed records had changed_at 15:24:16 UTC. PR-2026-0004 remained pending. Reconciliation read four records including the cancelled PR-2026-0001 and updated two. Polling and verified webhooks write to the same sandbox state, with an atomic newer-timestamp condition. A persisted checkpoint, ten-minute overlap and cursor pagination support retries. Duplicate or older observations have no payment or notification effects. Webhook receiver test previously returned 200/200/401/401. The first supplier delivery is documented below.

Use action read-office for direct reads and changed_since with no supplier writes. Use poll to persist current states. Office action creates the three fixed certification references only if absent. Cycle creates a new fictional booking on each deliberate invocation. Existing api-booking-status-sync supports an opt-in sandbox poll in the PR. Shared production functions have not been deployed. The running sandbox receiver and certification function can be invoked independently.

The return-time change has been verified. Await one office transition at a time: picked_up, correction to confirmed, then cancellation. Compare the direct GET, changed_since, the webhook delivery and Ride24 state after each transition. The office expects PR-2026-0004 to expire on 1 December at about 16:17 CET (15:17 UTC). An existing monitor checks expiry.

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

## Production configuration and controlled activation

The current adapter is pinned to sandbox. A LIVE key alone cannot switch it to production. Keep the existing partner row in draft with sales disabled. Record the approved LIVE API origin and account identity, webhook signing contract, rental terms, EUR quote basis and the two free city points on this partner’s existing credential and configuration path. Obtain LIVE credentials through the normal server-side secret channel. Keep the sandbox URL, signing key and certification references scoped to sandbox. Public clients must only receive Ride24 quotes and booking references.

1. Before deployment, complete partner transitions and expiry, assess the outstanding regression failures, and exercise an authenticated paid booking on isolated test WWW and installed Android. Match booking, test payment, supplier reference and voucher; check delivery to the test mailbox and device; verify a single full refund on rejection. Require separate evidence for handset delivery.
2. Review and test the LIVE adapter binding to the approved origin, the partner identity and existing payment, cancellation, webhook and polling mechanisms. Preserve the environment guards on the certification function. Confirm how the installed client supplies the required birth date and quote. Keep airport one-way combinations closed pending the partner’s tariff.
3. After operator approval, record the deployed revisions, current partner settings and pending workflows. Deploy the approved revision with public visibility closed. Verify read-only LIVE account identity, catalogue, city pair offers and signed webhook configuration before allowing a controlled booking.
4. With separate approval for the LIVE booking, follow a single operator-controlled reservation through its quote, PLN fee, supplier approval, voucher, email and PUSH. Compare amount and currency at each step. Enable public sales only after explicit release approval.

## Rollback

Close new sales for the Premtimi partner and restore its previous visibility and API settings. Keep the credentials, signed delivery log, poll watermark and existing booked workflows available for reconciliation. Compare pending and paid bookings individually with supplier status and Stripe before any cancellation or refund. Never replay a supplier create to resolve an uncertain response. If a shared function must be rolled back, restore its recorded revision after checking subsequent deployments for other partners. Verify existing partners and any in-flight Premtimi reservations after rollback.
