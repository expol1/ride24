# Rent a Car Zone (SERMED TRADING LTD.) – integracja API Ride24

Partner: `7fe075ea-60b1-44af-8f83-a18cd269e445` · Cypr Północny · EUR · API `https://api.rentacarzone.com/partner/v1` (Bearer).
Gałąź: `feature/rentacarzone-integration`. **Stan: kod gotowy, NIEWDROŻONY, oferty niepublikowane.**

## Architektura

Osobny adapter (wzorzec: Premtimi, bez współdzielenia kodu z Premtimi). Każde rozgałęzienie we wspólnym kodzie
jest strzeżone przez `partner_id === 7fe075ea-…` – pozostali partnerzy idą dokładnie dotychczasową ścieżką.

| Moduł | Rola |
|---|---|
| `_shared/rentacarzone-environment.mjs` | TEST/LIVE, klucz tylko z sekretu Edge, wyłącznik, bramki płatności, `partnerReference` `R24-RCZT-<uuid>` / `R24-RCZ-<uuid>` |
| `_shared/rentacarzone-controlled-access.mjs` | tryb kontrolowany (domyślnie OFF): jedna osoba (właściciel, admin), tylko LIVE, tylko przy `api_enabled=false`; wpięty w `search-api`, `booking-options`, `create-booking-request`, `create_checkout_session`, a w realizacji płatności `rczControlledPayer` |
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

Opłata Ride24 = dotychczasowy mechanizm opłaty rezerwacyjnej; najem płatny u partnera przy odbiorze. CDW, podatki i opłaty lokalizacyjne
nie są dodawane drugi raz (są w `price.total` partnera; suma pozycji wyceny musi równać się `total`); `FULL_INSURANCE` i każdy kod z
`includedExtras` nigdy nie są wysyłane ani naliczane (`RCZ_EXTRA_DOUBLE_CHARGE`).

Reguły zgodności oferty (adapter, API v1.117.0): CDW + udział własny maks. 200 EUR muszą być podane przez partnera w `insurance` lub
`includedExtras` (inaczej oferta jest wstrzymana: `CDW_NOT_CONFIRMED` / `EXCESS_NOT_CONFIRMED`); tekst o zerowym udziale/„full insurance” →
wstrzymanie; `taxesIncluded=true` wymagane (`vat:null` akceptowane); `deposit:null` nigdy nie jest traktowane jako 0 (oferta, wycena,
rezerwacja). Bagaże z `car.bags`, a gdy brak – z `terms.classes[].bags`.

Lokalizacje (potwierdzone przez partnera 8.12.2026: jedno fizyczne biuro, pozostałe punkty = dostawa i odbiór auta):

| Kod | Rodzaj | PL | EN |
|---|---|---|---|
| ALSANCAK | biuro (`office`) | Alsancak – biuro Rent a Car Zone | Alsancak – Rent a Car Zone office |
| ECN | dostawa na lotnisko (`airport_delivery`) | Lotnisko Ercan (ECN) – podstawienie auta | Ercan Airport (ECN) – car delivery |
| KYRENIA | dostawa w mieście (`city_delivery`) | Kyrenia (Girne) – dostawa na terenie miasta | Kyrenia (Girne) – delivery within the city |
| NICOSIA | dostawa w mieście | Nikozja (Lefkoşa) – dostawa na terenie miasta | Nicosia (Lefkoşa) – delivery within the city |
| FAMAGUSTA | dostawa w mieście | Famagusta (Gazimağusa) – dostawa na terenie miasta | Famagusta (Gazimağusa) – delivery within the city |

`RCZ_LOCATION_LABELS` / `rczLocationDetails` (`rentacarzone-catalog.mjs`): adres, kod pocztowy i współrzędne tylko dla biura (tak jak poda partner);
punkty dostawy nigdy nie dostają adresu biura ani wymyślonego adresu/współrzędnych, miasto z mapy Ride24 (nie „Kyrenia” z API); dla ECN
tylko miejsce spotkania z API („Ercan Airport, arrivals hall”). `location_name` bez zmian (klucz dopasowania wyszukiwarki). Dostawa w mieście:
`contact_required=true` → istniejący komunikat o kontakcie z partnerem przed odbiorem. Opłaty lokalizacyjne: wartości z API bez zmian
(`null` zostaje `null`), tylko informacyjnie, zawarte w sumie partnera, nigdy druga opłata Ride24 (`extra_fee=false`, kwoty 0).
Raport braków (`rczLocationGaps`): biuro – adres, miasto, godziny (telefon pokrywa zatwierdzony numer partnera); punkty dostawy – tylko godziny.

Wyświetlanie (tylko RCZ; dane: `_shared/rentacarzone-locations.mjs` + lustro `assets/helper/rentacarzoneLocations.js`): wyniki wyszukiwania,
szczegóły rezerwacji w panelu klienta i voucher pokazują etykiety PL/EN, rozróżnienie „Biuro wypożyczalni” / „Dostawa samochodu”, przy dostawie
informację o uzgodnieniu miejsca odbioru z partnerem oraz „Kontakt i numer alarmowy Rent a Car Zone: +90 533 885 55 33” (gdy API nie podaje
numeru lokalizacji; nigdy jako numer osobnego biura). Klucze wewnętrzne i dopasowanie lokalizacji bez zmian.

Kierowcy (API 1.0 z 8.12.2026, PR #239): Ride24 **nie zbiera i nie wysyła dat urodzenia**. Do partnera idzie zapisany wiek
(`profiles.age` / `drivers.age`, liczba całkowita 16–100, min. 25 – bez „podnoszenia” wieku na dzień odbioru): `driver.driverAge` i
`additionalDriver{firstName,lastName,driverAge}`; nigdy `dateOfBirth` (API liczy datę urodzenia przed wiekiem). Wiek z wyszukiwania nie
przechodzi do rezerwacji – `prepareRcz` bierze go z rezerwacji Ride24 (`main_driver_age`, `add_driver_age`) i porównuje z zaakceptowaną wyceną.
Dodatkowy kierowca (bezpłatny) – wyłącznie z zapisanych kierowców klienta (`additional_driver_id`, własność sprawdzana na serwerze); wpisane pola
`rentacarzone_additional_driver` → `RCZ_ADDITIONAL_DRIVER_SAVED_REQUIRED`. Data prawa jazdy z `license_since` zapisywana w rezerwacji.
Odpowiedź partnera musi zawierać to samo `additionalDriverName`, inaczej przegląd ręczny. Brak logowania danych osobowych.
Test API TEST: `RENTACARZONE_API_TEST_KEY=rcz_test_… node tests/rentacarzone-driverage-test.mjs` (tylko TEST, anuluje wszystkie rezerwacje).

Potwierdzenie: voucher tylko po `confirmed`. Gdy partner zwraca `pending`, rezerwacja czeka; opcjonalny termin (tylko RCZ):
`RENTACARZONE_PENDING_DEADLINE_HOURS` (1–72, brak = wyłączony), `RENTACARZONE_PENDING_PICKUP_MARGIN_HOURS` (domyślnie 2), poza lokalnym/testowym
wdrożeniem dodatkowo `RENTACARZONE_PENDING_DEADLINE_APPROVED=true`. Po terminie: odczyt statusu → jedno anulowanie u partnera → zwrot dopiero
po odczycie `cancelled`; potwierdzenie w trakcie wygrywa; brak odpowiedzi → przegląd ręczny (nigdy „anulowana” bez potwierdzenia partnera).

Tekst ubezpieczenia (tylko gdy partner potwierdzi CDW w API):
- PL: „CDW w cenie – udział własny maks. 200 EUR dla szkód objętych ochroną.”
- EN: „CDW included – maximum excess EUR 200 for covered damage.”

## Sekrety (Supabase Edge Functions → Secrets; wartości nigdy w repo/logach)

| Nazwa | Znaczenie |
|---|---|
| `RENTACARZONE_ENABLED` | `true` = partner włączony; brak/inna wartość = **natychmiastowe wyłączenie tylko RCZ** |
| `RENTACARZONE_API_TEST_KEY` | klucz TEST (`rcz_test_…`) |
| `RENTACARZONE_API_LIVE_KEY` | klucz LIVE (`rcz_live_…`) – dopiero przy starcie produkcji |
| `RENTACARZONE_WEBHOOK_SECRET` | sekret webhooka (`whsec_…`) od partnera |
| `RENTACARZONE_TEST_CHECKOUT_ENABLED` | płatny przepływ TEST; działa tylko gdy **wszystkie** warunki: partner RCZ, środowisko `test` + klucz `rcz_test_`, `RENTACARZONE_ENABLED=true`, Stripe `sk_test_`, wycena TEST, oraz lokalne środowisko (`127.0.0.1`/`localhost`) lub osobny projekt testowy z `RIDE24_DEPLOYMENT_ENVIRONMENT=test`. Na projekcie produkcyjnym (`zwyerdeuvyzgkgwglowr`) zawsze zablokowany. Domyślnie wyłączony. |
| `RENTACARZONE_LIVE_FULFILLMENT_APPROVED` | zgoda na rezerwacje LIVE (wymaga Stripe `sk_live_`) |
| `RENTACARZONE_LIVE_PUBLIC_SALES` | `true` dopiero przy publikacji: rezerwacje LIVE dla wszystkich; bez niego LIVE tylko dla konta trybu kontrolowanego |
| `RENTACARZONE_CONTROLLED_ACCESS_ENABLED` | tryb kontrolowany (domyślnie wyłączony): przy `api_enabled=false` oferty, wycena, rezerwacja i płatność **tylko** dla konta z `RENTACARZONE_CONTROLLED_USER_ID` (rola admin), tylko LIVE, tylko gdy `api_settings.rentacarzone_controlled_live=true` |
| `RENTACARZONE_CONTROLLED_USER_ID` | identyfikator (UUID) konta właściciela do kontrolowanej rezerwacji LIVE |
| `RENTACARZONE_TEST_ALLOW_UNCONFIRMED_TERMS` | tylko TEST: pozwala przejść ścieżkę, gdy API zwraca `deposit/insurance = null`; nigdy nie działa dla LIVE i nie pokazuje CDW/„bez kaucji” |

Środowisko wybiera `partners.api_settings.rentacarzone_environment` (`test` domyślnie / `live`).

Webhook: `https://zwyerdeuvyzgkgwglowr.supabase.co/functions/v1/rentacarzone-webhook`

## Testy

- Jednostkowe/kontraktowe (w CI): `cd tests/backend-hardening && node --experimental-strip-types --test ../rentacarzone.test.mjs`
  (fikstury `tests/fixtures/rentacarzone/*-v1117.json` = prawdziwe odpowiedzi API TEST z 7.12.2026, offerId zastąpione)
- Na żywo (ręcznie, TEST API, tworzy i anuluje rezerwacje `T-…`, kierowca `@example.invalid`):
  `RENTACARZONE_API_TEST_KEY=… node tests/rentacarzone-live-test.mjs [wygasły-offerId]` – 36 kontroli (1–21 dotychczasowe, 22–36 punkty
  zgłoszone przez partnera jako poprawione: CDW, udział 200, kaucja 0, podatki, 24 h, `confirmed`, dodatkowy kierowca, FULL_INSURANCE, foteliki,
  lokalizacje, bagaże, sumy). FAIL oznacza, że API jeszcze nie zwraca uzgodnionej wartości – test nie jest łagodzony.

### Lokalne środowisko testowe (bezpłatne, bez chmury)

Narzędzia (darmowe): Docker Desktop, Supabase CLI (`scoop bucket add supabase https://github.com/supabase/scoop-bucket.git` + `scoop install supabase`, lub `npx supabase`), Deno, Node 24.
Opcjonalnie do prawdziwego Stripe TEST: `winget install Stripe.StripeCLI` + `stripe login`.

1. Schemat: `supabase db dump --linked -f schema.sql` (tylko schemat, bez danych), w osobnym katalogu `supabase init`,
   schemat jako pierwsza migracja + `supabase/migrations/20261207120000_rentacarzone_webhook_inbox.sql`, `supabase start`
   (adresy produkcyjne w zrzucie zamienić na lokalne).
2. Dane lokalne: `docker exec -i supabase_db_<projekt> psql -U postgres < tests/rentacarzone-local/seed-local.sql`
   (użytkownicy `@example.invalid`, partner RCZ `api_enabled=true` **tylko lokalnie**, inny partner, lotnisko ECN).
3. Host funkcji (prawdziwy kod funkcji, Stripe = symulator, ruch wychodzący tylko do API TEST RCZ i NBP):
   zmienne `SUPABASE_URL=http://127.0.0.1:54399`, `RIDE24_LOCAL_UPSTREAM=http://127.0.0.1:54321`, klucze lokalnego stosu,
   `RENTACARZONE_ENABLED=true`, `RENTACARZONE_TEST_CHECKOUT_ENABLED=true`, `RENTACARZONE_API_TEST_KEY`,
   `RENTACARZONE_WEBHOOK_SECRET=whsec_local_…`, `STRIPE_SECRET_KEY=sk_test_…`, `STRIPE_WEBHOOK_SECRET=…`, `RIDE24_INTERNAL_SECRET=…`, potem
   `deno run -A --no-lock --node-modules-dir=none --import-map tests/rentacarzone-local/import-map.json tests/rentacarzone-local/function-host.ts`.
   Host odmawia startu przy adresie innym niż `127.0.0.1`, referencji produkcyjnej w zmiennych, kluczu Stripe innym niż `sk_test_` lub kluczu LIVE RCZ.
4. Testy:
   - webhook: `node tests/rentacarzone-local/webhook-local.mjs http://127.0.0.1:54399/functions/v1 supabase_db_<projekt> whsec_local_…`
   - płatności: `LOCAL_HOST=http://127.0.0.1:54399 LOCAL_ANON_KEY=… LOCAL_SERVICE_ROLE_KEY=… LOCAL_DB_CONTAINER=… RIDE24_INTERNAL_SECRET=…
     [LOCAL_HOST_FLAG_OFF=http://127.0.0.1:54398] node tests/rentacarzone-local/payment-local.mjs`
     (drugi host z `RENTACARZONE_TEST_CHECKOUT_ENABLED=false` sprawdza bramkę A3). Każda utworzona rezerwacja `T-…` jest na końcu anulowana u partnera.

**SYMULACJA** – wyniki lokalne obejmują: Stripe (symulator z prawdziwą weryfikacją podpisu webhooka) oraz – oznaczone w każdym
scenariuszu – pojedyncze odpowiedzi RCZ: warunki z umowy w ofertach (API TEST zwraca `deposit/insurance = null`), status
`confirmed`, `sold_out`, utracona odpowiedź, zmiana ceny. Kod Ride24, baza, RPC, triggery i API TEST RCZ są prawdziwe.

### Prawdziwy Stripe TEST (lokalnie, bez klucza produkcyjnego)

Konto Stripe właściciela w trybie testowym: bez prawdziwych pieniędzy, produkcyjny klucz `sk_live_` i produkcyjne
webhooki Stripe pozostają nietknięte. Klucz testowy tylko w lokalnym pliku poza repo.

1. `winget install Stripe.StripeCLI`, `stripe login` (tryb testowy).
2. `stripe listen --forward-to http://127.0.0.1:54399/functions/v1/stripe-webhook` – wypisuje lokalny `whsec_…` (ważny tylko dla tej sesji).
3. Host w trybie `RIDE24_LOCAL_STRIPE=real` z `STRIPE_SECRET_KEY=sk_test_…` (konto właściciela), `STRIPE_WEBHOOK_SECRET=<whsec z kroku 2>` i
   `--import-map tests/rentacarzone-local/import-map-real-stripe.json`. Host odmawia startu z kluczem LIVE, z placeholderem symulatora,
   bez `whsec_` lub z niewłaściwą mapą importów; w trybie real ruch wychodzący dopuszcza dodatkowo tylko `api.stripe.com`.
4. Płatność na stronie Stripe kartą testową `4242 4242 4242 4242`. Lokalny wrapper (`tests/rentacarzone-local/stripe-real.ts`, tylko w mapie
   `import-map-real-stripe.json`) zamienia adresy powrotu `https://ride24.pl/klient.html…` na lokalną stronę `/__local/payment-return`
   – płatność TEST nigdy nie wraca na produkcję. Webhook dostarcza Stripe CLI.
5. Zwrot: automatyczny przy odmowie partnera; widoczny w panelu Stripe (tryb testowy).

Skrót (Windows): `powershell -File tests\rentacarzone-local\stripe-test-setup.ps1` (klucz wpisywany ukrycie, akceptuje tylko `sk_test_`,
zapis do `%LOCALAPPDATA%\Ride24-local\stripe-test.env` z prawami tylko dla bieżącego użytkownika), potem host w trybie real, `stripe listen …`
i `node tests/rentacarzone-local/stripe-real-journey.mjs confirm|refund|deadline` (wypisuje link do płatności; `--simulate-payment` = samosprawdzenie
na symulatorze).

## Lista wdrożenia (dopiero po zgodzie właściciela)

Pliki produkcyjne w PR: 15 plików w `supabase/functions/**` (6 nowych modułów RCZ, nowa funkcja `rentacarzone-webhook`, 8 zmienionych wspólnych plików), migracja, `supabase/config.toml`, `assets/helper/bookingExtras.js`,
`klient.html`. Frontend (`bookingExtras.js`, `klient.html`) publikuje Cloudflare Pages **automatycznie po merge do `main`**;
zmiany UI działają tylko dla odpowiedzi z `quote.rentacarzone`.

Funkcje Edge, które zawierają zmienione moduły (każda funkcja ma własną kopię `_shared`):

- **wymagane dla RCZ (11):** `rentacarzone-webhook`, `search-api`, `booking-options`, `create-booking-request`, `create_checkout_session`,
  `stripe-webhook`, `api-booking-dispatch`, `api-booking-status-sync`, `client-cancel-booking`, `generate-voucher`, `api-partner-admin`
  (synchronizacja lokalizacji i klas; `sync-api-locations` jest wycofana i przekierowuje do `api-partner-admin`);
- **niewymagane (10) – nie wdrażać razem z RCZ:** `admin-create-partner`, `arvent-admin-confirm`, `avia-live-quote-audit`,
  `avia-one-time-catalog-sync`, `caravel-admin`, `caravel-booking-request`, `caravel-production-webhook`, `premtimi-sandbox-certification`, `renteon-aggregator-demo`,
  `renteon-demo-booking-acceptance`. Bundlują zmienione moduły, ale nie obsługują RCZ; pozostawienie obecnych wersji zmniejsza ryzyko.

**Aktualna, dokładna kolejność: [deployment-plan.md](deployment-plan.md)** (12 kroków, zgody, kontrola regresji);
kontrolowana rezerwacja LIVE: [live-controlled-booking.md](live-controlled-booking.md); przekazanie prac: [HANDOVER.md](HANDOVER.md).
Skrót historyczny:
1. Etap W (osobna zgoda): webhook i migracja – patrz niżej. Może być wykonany przed merge.
2. Merge PR po review (uruchamia Cloudflare Pages dla frontendu).
3. Sekrety: `RENTACARZONE_API_TEST_KEY` (bez `RENTACARZONE_ENABLED` = partner nadal wyłączony).
4. `supabase functions deploy <11 funkcji z listy wymaganych>` z `main`.
5. Zmiany danych partnera (osobna zgoda, czeka na decyzję): `production-config-proposal.sql`; potem synchronizacja lokalizacji i klas.
6. Kontrolowana rezerwacja LIVE (tylko konto właściciela, `api_enabled=false`), certyfikacja, potem publikacja:
   `RENTACARZONE_LIVE_PUBLIC_SALES=true` + „Aktywuj” w panelu admin – dopiero gdy API potwierdza warunki i wszystkie testy przejdą. Oferty TEST nigdy nie są pokazywane na projekcie produkcyjnym (`rczOffersVisible`).

## Etap W: webhook i migracja (osobna zgoda, niezależny od reszty)

Dokument do akceptacji z dokładnymi krokami, zapytaniami kontrolnymi i wycofaniem: [`stage-w.md`](stage-w.md).

Dotyczy wyłącznie nowych obiektów; żadna istniejąca funkcja, tabela ani partner się nie zmienia.

0. Stan produkcji sprawdzony (7.12.2026, tylko odczyt): brak schematu `rentacarzone` i funkcji `rentacarzone_record_webhook`,
   ostatnia migracja `20261205092640`, partner `api_enabled=false`, 0 klas, 0 rezerwacji.
1. **Migracja – nie używać `supabase db push`.** Historia migracji w repo i na produkcji jest rozbieżna (65 plików repo nie ma w historii
   produkcji, 84 wpisów produkcji nie ma w repo), więc `db push` próbowałby ponownie wykonać stare migracje. Zastosować tylko plik
   `supabase/migrations/20261207120000_rentacarzone_webhook_inbox.sql` w SQL Editor (lub jako pojedynczą migrację o tej nazwie).
   Sprawdzenie: `select has_table_privilege('anon','rentacarzone.delivery','select')` → `false`; schemat i funkcja istnieją.
2. Sekret `RENTACARZONE_WEBHOOK_SECRET` (`whsec_…` od partnera, przekazany bezpiecznym kanałem). Bez sekretu funkcja odpowiada 401 (fail closed).
3. `supabase functions deploy rentacarzone-webhook --no-verify-jwt` (funkcja importuje tylko `_shared/rentacarzone-webhook.mjs`;
   żadna inna funkcja produkcyjna nie jest wdrażana w tym etapie).
4. Test bez partnera: `GET` → 405, `POST` bez podpisu → 401 (nic nie jest zapisywane).
5. Partner rejestruje adres `https://zwyerdeuvyzgkgwglowr.supabase.co/functions/v1/rentacarzone-webhook` i wysyła `ping`;
   sprawdzenie: `select disposition from rentacarzone.delivery order by received_at desc limit 1` → `ping`.
6. Do czasu publikacji webhook tylko zapisuje zdarzenia; budzi przepływ płatności wyłącznie dla istniejących rezerwacji Ride24 tego partnera (obecnie 0).

Bezpieczeństwo etapu W:
- Uprawnienia: schemat `rentacarzone` i obie tabele z RLS; `revoke all` dla `public/anon/authenticated`; tylko `service_role` (usage, select/insert/update,
  execute funkcji). Funkcja `security invoker`, `search_path=''`. Brak surowego payloadu, danych kierowcy i sekretów w bazie.
- HMAC-SHA256 z `whsec_` po `"{X-Rcz-Timestamp}.{surowe body}"`, porównanie stałoczasowe (`crypto.subtle.verify`) **przed** parsowaniem JSON i przed
  zapisem; brak sekretu → 503/401 (fail closed).
- Replay: znacznik czasu ±5 min; `X-Rcz-Delivery` = `id` zdarzenia, klucz główny `delivery` (`on conflict do nothing` → `duplicate`);
  starsze zdarzenia nie nadpisują nowszego stanu; sprzeczne stany końcowe → `verify` (odczyt `GET /bookings`).
- Limity: body ≤ 64 KB (413), brakujące nagłówki → 401 bez dostępu do bazy; niepodpisane żądania nie zapisują nic. Osobnego licznika
  w bazie nie dodano (każde żądanie zapisywałoby wiersz – większe obciążenie planu Free niż sam odrzut przed bazą). Budzenie przepływu płatności
  tylko dla istniejących rezerwacji RCZ (`wake`/`verify`), dispatcher jest idempotentny.
- Izolacja: akceptowane wyłącznie referencje `R24-RCZ[T]-<uuid>` i rezerwacje partnera `7fe075ea-…`; inne → 200 bez zmian (koniec ponowień).

Wycofanie etapu W: `supabase functions delete rentacarzone-webhook`, usunięcie sekretu, w razie potrzeby
`drop function public.rentacarzone_record_webhook(text,text,text,text,text,text,text,timestamptz); drop schema rentacarzone cascade;`.

## Wycofanie

- Natychmiast (tylko RCZ): usuń sekret `RENTACARZONE_ENABLED` **lub** `update partners set api_enabled=false where id='7fe075ea-60b1-44af-8f83-a18cd269e445'`.
- Kod: redeploy funkcji z `main`. Migracja jest addytywna (osobny schemat); w razie potrzeby
  `drop function public.rentacarzone_record_webhook(...); drop schema rentacarzone cascade;`.
