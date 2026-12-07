# Rent a Car Zone (SERMED TRADING LTD.) – integracja API Ride24

Partner: `7fe075ea-60b1-44af-8f83-a18cd269e445` · Cypr Północny · EUR · API `https://api.rentacarzone.com/partner/v1` (Bearer).
Gałąź: `feature/rentacarzone-integration`. **Stan: kod gotowy, NIEWDROŻONY, oferty niepublikowane.**

## Architektura

Osobny adapter (wzorzec: Premtimi, bez współdzielenia kodu z Premtimi). Każde rozgałęzienie we wspólnym kodzie
jest strzeżone przez `partner_id === 7fe075ea-…` – pozostali partnerzy idą dokładnie dotychczasową ścieżką.

| Moduł | Rola |
|---|---|
| `_shared/rentacarzone-environment.mjs` | TEST/LIVE, klucz tylko z sekretu Edge, wyłącznik, bramki płatności, `partnerReference` `R24-RCZT-<uuid>` / `R24-RCZ-<uuid>` |
| `_shared/rentacarzone-client.mjs` | klient HTTP: Bearer, limity (100/16/100 na min, poniżej limitów partnera 120/20/120), 429/Retry-After, backoff tylko dla timeout/5xx, `Content-Length: 0` dla pustego POST, klucz nigdy w błędach |
| `_shared/rentacarzone-catalog.mjs` | mapowanie lokalizacji/aut/ofert, **kontrola zgodności z warunkami** (oferta niezgodna = wstrzymana i raportowana, dane API nie są nadpisywane), pozycje wyceny, żądanie rezerwacji, 6 statusów |
| `_shared/rentacarzone-options.mjs` | `booking-options`: świeże `/offers` + `POST /quote`, nowa wycena ważna 30 min, flaga `price_changed` (klient musi zaakceptować nową cenę) |
| `_shared/rentacarzone-fulfillment.mjs` | po opłaceniu opłaty Ride24: ponowny `/quote` (inna cena = stop), `POST /bookings` z `expectedTotal`, ponowienie z tym samym `partnerReference`, `offer_expired` → re-quote tylko przy identycznej cenie, odczyt, anulowanie |
| `_shared/rentacarzone-webhook.mjs` + `rentacarzone-webhook/` | webhook: HMAC-SHA256(`timestamp.rawBody`), porównanie w stałym czasie, okno 5 min, deduplikacja, ochrona przed powtórką, kolejność zdarzeń, weryfikacja przez `GET /bookings/{n}`, odpowiedź < 10 s |
| `migrations/20261207120000_rentacarzone_webhook_inbox.sql` | **PROPOZYCJA (niezastosowana)**: schemat `rentacarzone` (delivery, booking_state) + RPC `rentacarzone_record_webhook`, tylko `service_role` |

Wpięcia: `partner-api.ts` (poświadczenia RCZ bez tokenów w DB), `provider-adapters.ts` (ping, lokalizacje, grupy, wyszukiwanie,
status, anulowanie), `api-provider-fulfillment.ts` + `api-payment-runtime.ts` (płatny workflow), `booking-options`, `create-booking-request`
(data urodzenia, min. 25 lat), `create_checkout_session` (Stripe tylko dla wyceny LIVE po ponownej weryfikacji), voucher (warunki PL/EN,
numer rezerwacji partnera), `assets/helper/bookingExtras.js` (tekst CDW, „bez kaucji”, data urodzenia, zmiana ceny).

Opłata Ride24 = dotychczasowy mechanizm opłaty rezerwacyjnej; najem płatny u partnera przy odbiorze. CDW nie jest dodawane drugi raz
(cena partnera już je zawiera); płatne `FULL_INSURANCE` partnera nie jest sprzedawane przez Ride24.

Tekst ubezpieczenia (tylko gdy partner potwierdzi CDW w API):
- PL: „CDW w cenie – udział własny maks. 200 EUR dla szkód objętych ochroną.”
- EN: „CDW included – maximum excess of EUR 200 for covered damage.”

## Sekrety (Supabase Edge Functions → Secrets; wartości nigdy w repo/logach)

| Nazwa | Znaczenie |
|---|---|
| `RENTACARZONE_ENABLED` | `true` = partner włączony; brak/inna wartość = **natychmiastowe wyłączenie tylko RCZ** |
| `RENTACARZONE_API_TEST_KEY` | klucz TEST (`rcz_test_…`) |
| `RENTACARZONE_API_LIVE_KEY` | klucz LIVE (`rcz_live_…`) – dopiero przy starcie produkcji |
| `RENTACARZONE_WEBHOOK_SECRET` | sekret webhooka (`whsec_…`) od partnera |
| `RENTACARZONE_TEST_CHECKOUT_ENABLED` | płatny przepływ TEST (wymaga Stripe `sk_test_`) |
| `RENTACARZONE_LIVE_FULFILLMENT_APPROVED` | zgoda na rezerwacje LIVE (wymaga Stripe `sk_live_`) |
| `RENTACARZONE_TEST_ALLOW_UNCONFIRMED_TERMS` | tylko TEST: pozwala przejść ścieżkę, gdy API zwraca `deposit/insurance = null`; nigdy nie działa dla LIVE i nie pokazuje CDW/„bez kaucji” |

Środowisko wybiera `partners.api_settings.rentacarzone_environment` (`test` domyślnie / `live`).

Webhook: `https://zwyerdeuvyzgkgwglowr.supabase.co/functions/v1/rentacarzone-webhook`

## Testy

- Jednostkowe/kontraktowe (w CI): `cd tests/backend-hardening && node --experimental-strip-types --test ../rentacarzone.test.mjs`
- Na żywo (ręcznie, TEST API, tworzy i anuluje rezerwacje `T-…`, kierowca `@example.invalid`):
  `RENTACARZONE_API_TEST_KEY=… node tests/rentacarzone-live-test.mjs [wygasły-offerId]`

## Wdrożenie (dopiero po zgodzie właściciela)

1. Merge gałęzi po review.
2. Migracja webhooka (`supabase db push` lub SQL Editor) – osobna zgoda.
3. Sekrety: `RENTACARZONE_API_TEST_KEY`, `RENTACARZONE_WEBHOOK_SECRET` (bez `RENTACARZONE_ENABLED` = partner nadal wyłączony).
4. `supabase functions deploy rentacarzone-webhook booking-options create-booking-request create_checkout_session api-booking-dispatch search-api sync-api-locations generate-voucher` (oraz pozostałe funkcje importujące zmienione moduły `_shared`).
5. Zmiany danych partnera (osobna zgoda, patrz raport): `api_settings.rentacarzone_environment`, prowizja, `partner_api_credentials`, synchronizacja lokalizacji i klas.
6. Publikacja: `RENTACARZONE_ENABLED=true` + `partners.api_enabled=true` – dopiero gdy API potwierdza warunki i wszystkie testy przejdą.

## Wycofanie

- Natychmiast (tylko RCZ): usuń sekret `RENTACARZONE_ENABLED` **lub** `update partners set api_enabled=false where id='7fe075ea-60b1-44af-8f83-a18cd269e445'`.
- Kod: redeploy funkcji z `main`. Migracja jest addytywna (osobny schemat); w razie potrzeby
  `drop function public.rentacarzone_record_webhook(...); drop schema rentacarzone cascade;`.
