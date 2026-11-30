# Fast Rent Cyprus / KayFleet — Ride24 categories and public locations

Status: staged 2026-11-30; **NOT ACTIVE** pending E2E payment/voucher certification.
Partner: `776e8e67-0d41-4349-801c-f48fecfdc1d5`.
Live API read-only authenticated and verified 2026-11-30: 6 locations, 9 groups, availability and quote; no LIVE booking or Stripe charge.

## Existing shared public pickup identity

`partner_locations` rows are **partner-owned**: a foreign supplier booking needs a distinct `partner_id` and `external_id` per provider. They cannot literally reuse Laima's UUID. Ride24's autocomplete and world map deduplicate by public canonical identity: country, city, location_name, type (plus region in smart search). Therefore use the exact same public name/city/type/empty region as Laima, and keep the external KayFleet ID unchanged.

| Supplier `external_id` | `location_name` / EN | PL dictionary | city, type | Supplier pickup/return fee | Existing Laima entry |
| --- | --- | --- | --- | --- | --- |
| `Larnaca Airport` | Larnaca Airport (LCA) | Lotnisko Larnaka (LCA) | Larnaca, airport | €0 / €0 | Reused dictionary label + Cyprus guide; UUID remains provider-owned |
| `Paphos Airport` | Paphos Airport (PFO) | Lotnisko Pafos (PFO) | Paphos, airport | €25 / €25 | Reused dictionary label + Cyprus guide; UUID remains provider-owned |
| `Nicosia HQ` | Nicosia HQ | Biuro Fast Rent – Nikozja | Nicosia, office | €0 / €0 | New dictionary location; no separate Laima location |
| `Limassol` | Limassol | Limassol | Limassol, city | €20 / €20 | New dictionary location |
| `Protaras` | Protaras | Protaras | Protaras, city | €20 / €20 | New dictionary location |
| `Agia Napa` | Agia Napa | Ajia Napa | Agia Napa, city | €20 / €20 | New dictionary location, also searches Ayia Napa |

`region` is empty throughout, matching the existing Laima airports; do **not** substitute city into region or the smart-search deduplication key will diverge. The existing `Paphos City` belongs only to Laima: KayFleet does **not** advertise it, so do not create an unsupported Fast Rent pickup there.

## Native Ride24 A–F groups

Supplier `group_id` remains unchanged for availability, quotes, and booking. Display group is Ride24's existing category:

| KayFleet `group_id` | Supplier name | Ride24 class | Customer-facing PL name |
| --- | --- | --- | --- |
| `mini` | Mini | A Economy | Mini |
| `economy` | Economy | A Economy | Ekonomiczny |
| `compact-hybrid` | Compact-Hybrid | B Compact | Kompakt hybrydowy |
| `midsize` | Midsize | C Sedan | Klasa średnia |
| `standard-suv` | Standard SUV | D SUV | SUV standardowy |
| `full-size-suv` | Fullsize SUV | D SUV | Duży SUV |
| `luxury` | Luxury | E Premium | Klasa premium |
| `passenger-van` | Passenger Van | F Van / Family | Van osobowy |
| `van` | VAN | F Van / Family | Van |

Unknown supplier location or group ID is **rejected**, not guessed. KayFleet currently returns no validated seats, bags or vehicle photos, so those remain `null` in the Fast Rent catalog and are displayed as unspecified. The indicative `daily_price_from` is metadata, never a customer quote. No invented or guaranteed model is displayed.

## Price and release safety

KayFleet `/quote` is the authoritative full-period EUR price, including full insurance, both legs' supplier delivery fees and any selected extras; `deposit_amount` and `insurance_excess` must both be zero. Do not separately add `partner_locations.extra_fee_amount` or `return_fee_amount` to an API-derived offer (those are retained for audit only). Stripe captures Ride24's booking fee, not supplier rental.

Six `partner_locations` and nine `car_classes` rows are staged as `active=false`, `is_api_managed=true`, and can be safely synchronized by `api-partner-admin`. The two airports share Laima's existing Cyprus `guide_id`; all new dictionary entries are unique per category/name/country. Leave Fast Rent `api_enabled=false` and `api_provider=custom` until the reviewed KayFleet code is deployed and E2E certified.

Certified activation requires scoped LIVE secret `KAYFLEET_LIVE_API_KEY` (never copied to a table), `kayfleet_certified`, both existing explicit LIVE/Stripe-first flags and a tested sync. The activation path publishes the six staged locations and nine groups; deactivation hides them again so they do not leave ghost autocomplete suggestions. Public LCA/PFO queries selected from Laima UUIDs are broadened only to the same canonical Cyprus airports when searching active API providers, not to other cities or other partners' unrelated locations.

Do not deploy/activate without finishing supplier `pending` → `confirmed` / `denied` and Stripe/voucher/refund E2E; no real LIVE writes or payments were used to certify location/group normalization.
