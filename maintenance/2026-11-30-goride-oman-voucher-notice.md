# 2026-11-30 – GoRide Oman: insurance notice on vouchers

## Scope
- Partner: GoRide Oman (Ayoun Salalah Commercial Business SPC), `partners.id = a2a18fc8-7d80-434c-893e-fb16c3e111f6`,
  info@gorideoman.com, Oman, locations Muscat International Airport (MCT) and Salalah International Airport (SLL),
  `provider_type=local`, `api_enabled=false`.
- Notice is keyed **only** by that partner id (`supabase/functions/_shared/partner-voucher-notices.mjs`), never by country.
  Same pattern as the existing AVIA voucher notice, but isolated in a shared, tested module.
- Vouchers are generated server-side by `generate-voucher` for every paid booking, so WWW and Android bookings are covered
  by the same code path. The voucher stays bilingual EN / PL, exactly like today.

## Layout
- Page 1 layout is unchanged; a small callout (EN / PL title + "See page N / Zobacz stronę N") sits in the free slot
  above the footer, left of the QR code (the slot AVIA uses for its notice; the two partners never overlap).
- Full EN and PL text is on a dedicated last page styled like the payment-detail pages, with the correct page number.

## Not changed
Other partners' vouchers (verified identical text output vs `main` for a local partner and AVIA), booking/confirmation,
prices, booking fees, Stripe, auth, other API integrations, Ride24 general insurance terms.

## Open issue (not changed here)
GoRide's customer-facing documents linked before booking (`rental_terms_url` terms.pdf, `rental_rules_url` rules.pdf)
mention obtaining a police report after an accident, but do **not** state that zero-excess insurance covers only one
accident, nor the OMR 200 charge when no ROP report is provided. terms.pdf is also marked by its own header as a draft
"Not yet approved as a Ride24 final policy" and states minimum age 25, while the partner record has `min_driver_age=21`.
The partner terms need updating by the partner / Ride24 admin.

## Production deployment
- Before: `generate-voucher` v143 ACTIVE, source functionally identical to `main` 2a0fe1e (only a regex written with
  literal instead of escaped characters and one blank line); v143 files backed up locally before deploy.
- Deployed `generate-voucher` **v144 ACTIVE** (Supabase CLI, `verify_jwt=false` retained per config.toml). All six deployed
  files byte-match this branch. Unauthenticated POST returns 401 (boots; internal-secret guard intact).
- No real or paid test bookings were created; the existing GoRide booking was not touched.
- Rollback: redeploy `generate-voucher` from `main` 2a0fe1e.
- Merged to `main` via PR #198 (merge commit `7c48762`) after all CI checks passed. Live `generate-voucher` was
  re-downloaded after the merge and is identical to `main`.

## Minimum driver age: 21 → 25 (production data change, 2026-11-30)
The partner record (`min_driver_age=21`) did not match GoRide's rental terms (minimum age 25). Vehicle-level
`car_classes.min_driver_age` overrides the partner value (`_shared/driver-age.mjs`), so two class A vehicles at 22 were
also changed. Locations have no age setting; Muscat (MCT) and Salalah (SLL) needed no change.

| Record | id | Before | After |
|---|---|---|---|
| `partners` (GoRide Oman) | `a2a18fc8-7d80-434c-893e-fb16c3e111f6` | 21 | 25 |
| `car_classes` class A | `454a5cd8-b998-4ed2-8db9-5a6d49cc7889` | 22 | 25 |
| `car_classes` class A | `8720f596-4750-4109-bf8a-0453cdf6aff5` | 22 | 25 |
| `car_classes` class B | `2e8cd188-e497-46d7-bb77-84e5732b72e9` | 25 | 25 (unchanged) |
| `car_classes` class D | `dd9fece6-3f04-4ff9-83a8-8c5b362f21ef` | 25 | 25 (unchanged) |

- Single transaction; each `UPDATE` was scoped to the GoRide ids and to the previous value. `max_driver_age` stays null.
- Not changed: existing bookings, Ride24 global settings, other partners, the partner's terms/rules PDFs, application code.
- Rollback: set the partner back to 21 and the two class A vehicles back to 22 (ids above).

### Verification
- Read-back after commit: 25 on the partner and on all four vehicles.
- `driverAgeAllowed` with the live values: ages 21, 22, 24 rejected; 25, 26, 70 accepted. Other partners' default (21) unchanged.
- Server enforcement (all channels): `booking-options` and `create-booking-request` reject any driver below the limit with
  `DRIVER_AGE_NOT_ALLOWED` ("Wymagany wiek każdego kierowcy: 25+ lat").
- WWW: `results.html` and `klient.html` read the limit from the database (vehicle value, then partner value) and show 25+.
- Android: per the Android patches in `maintenance/proposed/`, the app books through the same `booking-options` and
  `create-booking-request` functions, so the server check applies. Android source is not in this repo; the app itself
  was not run. No real or paid bookings were made.

## Production vs `main` (found during verification, not changed)
- `generate-voucher`: identical to `main`.
- `booking-options` and `create-booking-request`: live versions are **older than `main`**. All differences are in
  Arvent code (`arvent-kolaycar*.{ts,mjs}`, `api-payment-*`, `api-provider-fulfillment.ts`, `api-booking-options.ts`,
  `provider-normalization.mjs` and Arvent branches in the two `index.ts` files) from Arvent commits merged to `main`
  but not deployed (e.g. `2cfdb70`, `3bdbd88`, `e7ccf54`, `c76abdd`). The local-partner age check (`driver-age.mjs`)
  is identical in both. Not redeployed here: deploying them is an Arvent integration change and needs its own release.

## Status
GoRide technical work is complete. Open, non-technical item: GoRide's terms/rules PDFs still omit the one-accident
limit and the OMR 200 charge without an ROP report (see "Open issue").
