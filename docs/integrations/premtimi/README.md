# Premtimi sandbox certification

Account 510e5ce5-60e7-4c51-82d5-0308bcf9b446 in Ride24. Baseline main 7c48762, API provider custom, draft, API disabled. Only the separately named sandbox webhook and its private evidence storage have been installed. The server secret for supplier requests is PREMTIMI_SANDBOX_API_KEY. The independently generated inbound signing secret is PREMTIMI_SANDBOX_WEBHOOK_SECRET in Supabase Vault. Share the latter with the verified partner developer using a single-use encrypted link.

The catalogue adapter reuses the provider registry, group identifiers scoped to partner, A–F classes, total-price quote contract and existing voucher notice rendering. Supplier model codes are preserved. OpenAPI has no SIPP field. Confirm an authoritative mapping before attaching SIPP codes. Only domestic XK locations and supplier-owned pictures are eligible in this draft. The Tirana return example conflicts with the signed international one-way restriction.

## Verification

- Run `node --test tests/premtimi-sandbox.test.mjs` for local contract checks.
- Run `node tests/premtimi-live-sandbox.mjs` in a server environment with the sandbox token injected. This creates and cancels a fictional booking, checks idempotency, re-pricing, Kasko tiers, border quotes, children, driver and change polling. Do not substitute production credentials.
- Observed deployed endpoint: https://zwyerdeuvyzgkgwglowr.supabase.co/functions/v1/premtimi-sandbox-webhook . Signed request and duplicate returned 200 with one persisted row. Bad and stale signatures returned 401. This test receiver records delivery metadata only. Existing Caravel routes require a different signature, event model and database procedure.
- Supplier ping from Supabase with Accept application/json and no token returned 401. No authenticated supplier test has passed yet.
- Ride24 compatibility and additional local/normalization tests: 490 passed, including a generated bilingual Premtimi PDF. Native contract tests run in Node, not on Android hardware. No customer notifications or payment calls.

## Remaining integration work

Complete the shared extras and border-selection UI, real date-of-birth capture at checkout, authenticated quote refresh, snapshot binding, confirmed-only fulfillment and reconciliation, and customer notification tests. The live sandbox runner is independent of checkout. It is not evidence that Ride24 checkout, Stripe test flows or status synchronization are certified. Check the 47-hour and urgent paths with the supplier, expiration, corrections, duplicate and out-of-order events, refunds and dynamic voucher fields. Wire changed-since pagination into the shared worker with persistent checkpoint and deduplication before enablement. Validate in browser and Android. Recheck all existing partners including Fast against the deployed versions.

## Release and rollback

Keep api_enabled=false and api_status=draft throughout certification. Jointly obtain supplier confirmation, rejection, correction and expiry. After complete end-to-end evidence and written owner approval, configure a separately reviewed production URL/key and signing secret, test production connectivity, then stage the release. Current adapter explicitly rejects production URLs.

To roll back this draft, close the PR without merging. Separately disable the sandbox webhook at Premtimi, remove only the premtimi-sandbox-webhook Edge Function, revoke its isolated signing key, and remove its two RPCs once deliveries have stopped. Archive test evidence before removing the premtimi_sandbox schema. Never delete the partner or change shared payment, reconciliation or voucher configuration.
