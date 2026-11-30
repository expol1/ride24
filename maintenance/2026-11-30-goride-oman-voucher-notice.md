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
