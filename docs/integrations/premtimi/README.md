# Premtimi sandbox, PR 200

Ride24 partner 510e5ce5-60e7-4c51-82d5-0308bcf9b446, provider custom, API disabled, status draft. Partner configuration is EUR, age 18–67 and one year of licence experience. The server reads PREMTIMI_SANDBOX_API_KEY only from Edge secrets. HTTPS host and partner UUID are pinned.

## Supplier certification on 30 November 2026

The service-role-only premtimi-sandbox-certification function with action cycle created and cancelled fictional booking PR-2026-0001. All 16 requests returned the expected status. Ping, catalogues, offers, creation, idempotent replay, 409 price_changed, PATCH, cancellation, 409 reference_used and changed_since passed. Two child seats, one free additional driver and the paid roof box were selected. For audi-a3-automatic, 1/2/3 days cost EUR 46.99/93.98/128.97, including Kasko 6.99/13.98/8.97 respectively. The 3-day Schengen offer cost EUR 223.97.

Prishtina Airport to Pristina gave the same base total as a same-location return, and listed return_to_a_different_location at EUR 10 among optional extras. Keep different return points unavailable until the supplier confirms when it applies. The Tirana example conflicts with international one-way restrictions. SIPP data is absent. Preserve supplier model IDs and display Ride24 categories. Only supplier-owned photos are shown until both clients support adjacent credit.

## Office transitions and polling

The office confirmed PR-2026-0002 and rejected PR-2026-0003. At 15:33:44 UTC all three individual GETs and changed_since agreed. Both changed records had changed_at 15:24:16 UTC. PR-2026-0004 remained pending. Reconciliation read four records including the cancelled PR-2026-0001 and updated two. Polling and verified webhooks write to the same sandbox state, with an atomic newer-timestamp condition. A persisted checkpoint, ten-minute overlap and cursor pagination support retries. Duplicate or older observations have no payment or notification effects. Webhook receiver test previously returned 200/200/401/401. Actual supplier webhook registration and delivery remain pending.

Use action read-office for direct reads and changed_since with no supplier writes. Use poll to persist current states. Office action creates the three fixed certification references only if absent. Cycle creates a new fictional booking on each deliberate invocation. Existing api-booking-status-sync supports an opt-in sandbox poll in the PR. Shared production functions have not been deployed. The running sandbox receiver and certification function can be invoked independently.

Next, the office can move the confirmed booking’s return time from 27 December 10:00 to 11:00 local, pause for a read-back, mark picked_up, pause, correct to confirmed, pause, then cancel. Alternative completed scenario needs pickup again. Read status and changed_at after each single change, and verify changed time and amount after PATCH. PR-2026-0004 must expire on the supplier side. A read-only check is scheduled for 1 December at 16:22 UTC.

## Ride24 checkout, coverage and remaining tests

The shared catalogue, search, options form, accepted quotes, payment state machine and voucher renderer are reused. The draft checkout supports border re-quoting, driver birth date, saved licence date, free services and provider period prices. The development-only paid adapter requires an explicit test flag, a test-mode Stripe key and fictional customer email. Production payment remains disabled for this partner. No Stripe call or real email was made. Node contract tests used fake refund, notification and finalization services; the PDF rendering tests generated actual PDFs. Chromium form checks used a mock quote endpoint, in Polish and English on mobile-sized viewports and Polish on desktop. These checks do not certify an installed Android app or merchant test-mode end-to-end checkout.

Production readiness requires a separate test-mode payment environment; end-to-end payment, notice, voucher delivery and refund; installed Android compatibility; supplier office transitions including expiry; webhook registration, and written approval. Conditional evidence from supplier status never auto-confirms a pending reservation. Preserve existing global payment and booking rules.

## Rollback

Keep the draft unmerged and the partner API disabled. For sandbox teardown stop partner deliveries, disable sandbox poll and checkout flags if enabled, and remove premtimi-sandbox-certification and premtimi-sandbox-webhook. Revoke the two isolated secrets. Archive evidence before dropping the premtimi_sandbox schema and its four public service-role-only RPCs. The standalone configuration inserted one previously absent sandbox credential row without any token, and changed this partner’s driver age range from 20/unset to 18–67. Restore those settings only if withdrawing this partner. Leave all shared production functions and other partner settings untouched.
