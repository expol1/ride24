# HANDOVER – integracja Rent a Car Zone (Ride24.pl)

Dokument przekazania prac (stan na 8.12.2026: **etap W, etap A (SQL część A) i merge PR #231 (krok 3) wykonane pomyślnie**; krok 5 (10 funkcji Edge) wykonany – 10/10 PASS (7i); decyzja właściciela: publikacja przed rezerwacją kontrolną – etap P [stage-p.md](stage-p.md), **RCZ AKTYWNY PUBLICZNIE od 8.12.2026** (P0–P7 zaliczone; wiek zamiast daty urodzenia – PR #239, 7m, czeka na test TEST; frontend PR #234–#236 i poprawka wyszukiwania „na dzisiaj” wdrożone – 7k; zapisani kierowcy z datą urodzenia i dodatkowy kierowca RCZ – PR #237, 7l; rezerwacja właściciela P8 oczekuje, certyfikacja nieustawiona) – 7j) dla kolejnego asystenta (ChatGPT Work) i właściciela Ride24.
Wszystko poniżej jest w repozytorium; **żadne sekrety nie są w repozytorium** i nie wolno ich tu dopisywać.

---

## 1. Stan w jednym akapicie

Kod integracji jest gotowy i przetestowany, ale **niewdrożony**: gałąź `feature/rentacarzone-integration`, **Draft PR #231**
(`expol1/ride24`), bez merge. Na produkcji partner istnieje tylko jako szkic (`api_enabled=false`, 0 klas, 0 lokalizacji,
0 rezerwacji). **Etap W, krok 1 wykonany 8.12.2026:** migracja `20261207120000_rentacarzone_webhook_inbox` jest na produkcji
(sekcja 7c); funkcja `rentacarzone-webhook` **wdrożona** (sekcja 7d); testy bezpieczeństwa PASS, **rzeczywisty ping partnera odebrany i zapisany – etap W
zakończony pomyślnie (8.12.2026)**. **Etap A (SQL część A) wykonany 8.12.2026** (sekcja 7e): prowizja 0 %,
środowisko TEST, poświadczenia wyrównane; partner nadal `api_enabled=false`, `draft`. Sekrety `RENTACARZONE_API_LIVE_KEY`
i `RENTACARZONE_WEBHOOK_SECRET` zapisane przez właściciela. **API TEST partnera spełnia już uzgodnione warunki**
(sekcja 7b, 8.12.2026): FULL_INSURANCE usunięte, CDW z udziałem maks. 200 EUR, anulowanie 24 h, natychmiast `confirmed`,
opłaty za miejsca 0, adapter w trybie ścisłym publikuje 5/5 ofert. Czekamy na: sekret webhooka `whsec_` (etap W), klucz LIVE
i zgody właściciela na kolejne kroki wdrożenia.

## 2. Partner i warunki umowy (nie zmieniać)

- SERMED TRADING LTD. („Rent a Car Zone”), Cypr Północny; partner Ride24 `7fe075ea-60b1-44af-8f83-a18cd269e445`; waluta EUR.
- API: `https://api.rentacarzone.com/partner/v1`, Bearer; dokumentacja partnera v1.117.0. Kontakt techniczny: Cristian.
- Warunki: CDW w cenie, udział własny **maks. 200 EUR**; bez kaucji, bez blokady, bez karty kredytowej; bez limitu km; płatność przy
  odbiorze; dodatki bezpłatne; paliwo „tak jak przy odbiorze”; **Ride24 zachowuje opłatę rezerwacyjną, prowizja od partnera 0 %**;
  kierowca 25+; min. 3 dni; darmowe anulowanie do 24 h przed odbiorem; zakaz wjazdu na południe; VAT wliczony; **bezpłatny dodatkowy kierowca**.
- Wymagany tekst ubezpieczenia (dokładnie):
  - PL: „CDW w cenie – udział własny maks. 200 EUR dla szkód objętych ochroną.”
  - EN: „CDW included – maximum excess EUR 200 for covered damage.”
  - Nigdy: „zero udziału”, „pełne ubezpieczenie”.

## 3. Ograniczenia właściciela (obowiązują nadal – dosłownie)

- „Nie wolno zakłócić działania żadnego dotychczasowego partnera Ride24.”
- „Nie wdrażaj zmian na produkcję bez mojej zgody.” / „Nie wykonuj merge ani wdrożenia produkcyjnego bez mojej zgody.”
- „Nie umieszczaj klucza w kodzie, logach, GitHub, frontendzie ani aplikacji Android.” / „Nie ujawniaj klucza API w repozytorium ani logach.”
- „BEZWZGLĘDNY ZAKAZ używania supabase db push.”
- „Nie obchodź zabezpieczeń blokujących publikację ofert z niepotwierdzoną kaucją i ubezpieczeniem. Nie nadpisuj sztucznie danych API.”
- „Nie wyłączaj testów, nie osłabiaj asercji i nie zmieniaj testów tylko po to, aby uzyskać wynik PASS.”
- Symulacje oznaczać jako **SYMULACJA**.
- „Nie wykonuj kolejnych zapytań API do Rent a Car Zone, dopóki Cristian nie potwierdzi usunięcia pozostałych niezgodności.”
- Etap W: „Czekamy na sekret od Cristiana. Nie wdrażaj jeszcze bez mojej zgody.”
- Kontrolowana rezerwacja LIVE: „Nie wykonuj jej bez mojej zgody oraz uzgodnienia z partnerem.”
- „Zachowaj darmowy plan Supabase, brak dodatkowych kosztów i bezpieczeństwo wszystkich pozostałych partnerów Ride24.”
- „Rent a Car Zone pozostaje publicznie wyłączony.”
- Test Stripe TEST **odłożony** do etapu kontrolowanej rezerwacji LIVE – nie wracać do konfiguracji Stripe TEST.
- Merge do `main` = automatyczna publikacja frontendu przez Cloudflare Pages – tylko za zgodą.
- Brak kluczy LIVE w testach; zapytania tylko-do-odczytu do produkcji są dozwolone do weryfikacji, zapisy wymagają zgody.

## 4. Repozytorium

- Lokalnie: `C:\Users\Sowa Krzysztof\Desktop\Ride24-RentACarZone` (klon `expol1/ride24`).
- Gałąź `feature/rentacarzone-integration`, ponad `main` (0 commitów za `main` na 7.12.2026), łączy się bez konfliktów.
- Commity: `0ee11f97` (adapter, domyślnie wyłączony) → `cf924029` (bramkowany checkout TEST, lokalne środowisko) → `628113c0` (poprawki audytu,
  oferty TEST nigdy na produkcji) → `35333bd2` (API v1.117.0, dodatkowy kierowca, termin pending, narzędzia Stripe) → `20659766`
  (utwardzenie Stripe TEST, etap W) → `56c393fa` → `e60cdff9` (tryb kontrolowany LIVE, bramka aktywacji) → kolejne (dokumentacja).
- Projekt Supabase produkcji: `zwyerdeuvyzgkgwglowr` (plan Free). Frontend: Cloudflare Pages z `main`.

## 5. Architektura (pliki)

Wszystkie gałęzie we wspólnym kodzie są strzeżone `partner_id === '7fe075ea-…'` – inni partnerzy idą dotychczasową ścieżką.

| Plik | Rola |
|---|---|
| `supabase/functions/_shared/rentacarzone-environment.mjs` | TEST/LIVE (`api_settings.rentacarzone_environment`), klucze z sekretów (`rcz_test_` / `rcz_live_`, ten sam klucz w obu = błąd), bramki: `rczEnabled`, `rczSalesOpen`, `rczOffersVisible` (TEST nigdy na produkcji), `rczTestCheckoutAllowed`, `rczFulfillmentAllowed` (LIVE: zgoda + `sk_live_` + sprzedaż publiczna albo właściciel), `rczControlledPayer`, referencje `R24-RCZT-<uuid>` / `R24-RCZ-<uuid>` |
| `_shared/rentacarzone-controlled-access.mjs` | tryb kontrolowany (OFF domyślnie): `rczControlledModeConfigured`, `rczControlledAccess`, `rczEntryAllowed` |
| `_shared/rentacarzone-client.mjs` | HTTP, limity, 429/Retry-After, klucz nigdy w błędach |
| `_shared/rentacarzone-catalog.mjs` | mapowanie ofert/lokalizacji/klas, kontrola zgodności z umową (`CDW_NOT_CONFIRMED`, `EXCESS_NOT_CONFIRMED`, `EXCESS_ABOVE_AGREED`, `INSURANCE_CLAIMS_ZERO_EXCESS`, `TAXES_NOT_*`, …), `RCZ_NEVER_SOLD` (FULL_INSURANCE, CDW, SCDW, TP), dodatkowy kierowca, `rczReceipt` |
| `_shared/rentacarzone-options.mjs` | `booking-options`: świeże `/offers` + `/quote`, wycena 30 min, zmiana ceny do akceptacji, `additional_driver` (0 EUR, 25+) |
| `_shared/rentacarzone-fulfillment.mjs` | po płatności: re-quote (inna cena = stop), `POST /bookings`, ponowienia z tą samą referencją, odczyt, anulowanie |
| `_shared/rentacarzone-deadline.mjs` | opcjonalny termin dla `pending` (wyłączony; na produkcji wymaga dodatkowo `RENTACARZONE_PENDING_DEADLINE_APPROVED=true` – osobna zgoda) |
| `_shared/rentacarzone-webhook.mjs`, `rentacarzone-webhook/index.ts` | webhook: HMAC na surowym body **przed** JSON i przed bazą, ±5 min, deduplikacja, ≤ 64 KB |
| `supabase/migrations/20261207120000_rentacarzone_webhook_inbox.sql` | jedyna migracja (niezastosowana): schemat `rentacarzone`, tabele `delivery`, `booking_state`, RPC `rentacarzone_record_webhook`, tylko `service_role` |
| `_shared/partner-api.ts` | poświadczenia RCZ: host przypięty, Bearer, timeout 9 s; tokeny z wiersza DB ignorowane |
| `_shared/provider-adapters.ts`, `api-provider-fulfillment.ts`, `api-payment-runtime.ts`, `api-payment-flow.mjs` | wpięcia w wyszukiwanie, status, anulowanie, płatny workflow (stany, CAS, idempotentne zwroty) |
| `search-api`, `booking-options`, `create-booking-request`, `create_checkout_session`, `generate-voucher`, `client-cancel-booking`, `api-partner-admin` | wpięcia funkcji (dodatkowy kierowca, data urodzenia, voucher PL/EN, bramka aktywacji) |
| `assets/helper/bookingExtras.js`, `klient.html` | UI tylko dla `quote.rentacarzone` (CDW, bez kaucji, data urodzenia, dodatkowy kierowca, zmiana ceny) |

Ceny: opłata Ride24 = najem × globalna marża (`ride24_pricing_settings.global_margin_percent` = 2) minus rabat lojalnościowy, płatna online
w PLN; najem płatny partnerowi przy odbiorze. `partners.commission` to pole historyczne, nieużywane w cenach.

## 6. Sekrety (nazwy; wartości tylko w Dashboard → Edge Functions → Secrets)

| Nazwa | Stan produkcji | Uwagi |
|---|---|---|
| `RENTACARZONE_ENABLED` | brak (= wyłączone) | wyłącznik główny RCZ |
| `RENTACARZONE_API_TEST_KEY` | brak | klucz TEST jest u właściciela; lokalnie tylko w pliku poza repo |
| `RENTACARZONE_API_LIVE_KEY` | brak | od partnera po usunięciu niezgodności |
| `RENTACARZONE_WEBHOOK_SECRET` | brak | `whsec_…` – czekamy na Cristiana |
| `RENTACARZONE_LIVE_FULFILLMENT_APPROVED` | brak | zgoda na LIVE |
| `RENTACARZONE_LIVE_PUBLIC_SALES` | brak | tylko przy publikacji |
| `RENTACARZONE_CONTROLLED_ACCESS_ENABLED`, `RENTACARZONE_CONTROLLED_USER_ID` | brak | tylko na czas kontrolowanej rezerwacji |
| `RENTACARZONE_TEST_CHECKOUT_ENABLED`, `RENTACARZONE_TEST_ALLOW_UNCONFIRMED_TERMS` | brak | tylko lokalnie/projekt testowy; na produkcji zablokowane w kodzie |
| `RENTACARZONE_PENDING_DEADLINE_HOURS`, `_PICKUP_MARGIN_HOURS`, `_APPROVED` | brak | osobna zgoda |
| `STRIPE_SECRET_KEY` (produkcja `sk_live_`) | istnieje | **nie zmieniać** |

## 7k. Po publikacji: frontend PR #234–#236 i poprawka wyszukiwania „na dzisiaj” (8.12.2026, za zgodą właściciela)

| Element | Wynik |
|---|---|
| PR #234 `fix/rcz-terms-notice` (merge `a953ee9e`) | slogan „Ubezpieczenie w cenie – jasne warunki wynajmu”; Cypr Północny (CY-NORTH) na mapie osobno od Cypru; CDW / 24 h / zakaz wjazdu na południe w podsumowaniu rezerwacji przed płatnością (PL/EN) |
| PR #235 `fix/rcz-public-labels` (merge `82a49631`, CI 13/13) | karty wyników RCZ = standardowa karta Ride24 (bez bloku dostawy, bez 3 punktów warunków, bez nazwy wypożyczalni, telefonu i kontaktu); etykieta Alsancak „biuro lokalnego partnera” / “local partner office” (klucz lokalizacji bez zmian); flaga `assets/flags/cy-north.svg`; lista miejsc na mapie – nazwy przetłumaczone, sortowanie w języku interfejsu; przewodnik `cyprpln` bez nazwy partnera; komunikat „brak aut” w PL/EN |
| Wymagane informacje przed umową | CDW (dokładny tekst), anulowanie 24 h, zakaz wjazdu na południe – podsumowanie rezerwacji (`bookingExtras.js`) i regulamin partnera (`rental_terms_url`); dane partnera (nazwa, kontakt, numer alarmowy) – panel klienta (`rentacarzoneLocations.js`), voucher PDF i potwierdzenie – po rezerwacji |
| PR #236 `fix/rcz-lead-time` (merge `7c5c76a6`, CI 6/6) | strefa „North Cyprus” → `Asia/Famagusta` (EET/EEST) we wspólnej regule wyprzedzenia (wyszukiwanie, rezerwacja, płatność) + lustro WWW; `search-api` – komunikat minimum 3 dni dla RCZ jak dla Fast; wyniki – propozycja najbliższego prawidłowego terminu (PL/EN), zmiana wyłącznie przyciskiem „Ustaw ten termin i wyszukaj” |
| Wdrożenie funkcji (pojedynczo, `verify_jwt` zachowane, katalog Premtimi bez zmian – stage = kopia produkcji + tylko pliki PR #236) | `create_checkout_session` v141→**v142** (false), `create-booking-request` v77→**v78** (true), `search-api` v131→**v132** (false) – każda PASS (`verify-lead.cjs`: kod = stage, ACTIVE, OPTIONS 200) |
| Konfiguracja | `partners.min_booking_lead_hours` RCZ: `NULL` → **3** (`min_rental_days` = 3 bez zmian) |
| Regresja `search-api` (6 partnerów, +10 dni, 4 doby) | przed / po wdrożeniu / po zmianie bazy identycznie: Caravel 8 (43,59), Fast 9 (56,10), RCZ 5 (35,42), Arvent 37 (28,82), Renteon 23 (87,99), Premtimi 13 (38,75); 0 błędów; logi funkcji – tylko HTTP 200 |
| RCZ – 5 lokalizacji (Alsancak, Ercan, Kyrenia, Nikozja, Famagusta) | odbiór za < 3 h → 0 ofert + komunikat `min_lead_time` (PL/EN); dziś za > 3 h, 3 doby → 5 ofert; 1 doba → komunikat `min_rental_days` (3) |

**Uwaga (korekta pomiaru):** wcześniejszy pomiar „API RCZ wymaga ~2 h” był błędny – Git Bash nie zna strefy `Asia/Famagusta` i pokazywał UTC. Po korekcie: API RCZ przyjmuje odbiory krótko przed terminem; puste wyniki wynikały z (1) odbioru o godzinie, która w czasie Cypru (UTC+2) już minęła (strona sprawdza czas przeglądarki), (2) wynajmu < 3 dni bez komunikatu. Wyprzedzenie 3 h jest buforem operacyjnym zatwierdzonym przez właściciela (podstawienie auta, płatność), nie wymogiem API.

**Rollback (dysk: `Desktop\Ride24-RCZ-deploy`):** kopie produkcji `backup-prod-lead-20261208\<funkcja>-v<wersja>` (MANIFEST, SHA-256), wdrożony zestaw `stage-lead-20261208`, kontrola `node verify-lead.cjs <funkcja> stage|rollback`, regresja `node reg-search.cjs <plik>`. Wycofanie funkcji: `supabase functions deploy <funkcja> --project-ref zwyerdeuvyzgkgwglowr --workdir "…\backup-prod-lead-20261208\<funkcja>-v<wersja>" --use-api` (+ `--no-verify-jwt` dla `search-api` i `create_checkout_session`). Wycofanie konfiguracji: `update partners set min_booking_lead_hours = null where id = '7fe075ea-60b1-44af-8f83-a18cd269e445';`

**Zmiany w `locations_dictionary` (SQL, poza repozytorium) – wartości do rollbacku:**

| Wiersz | Stara wartość | Nowa wartość |
|---|---|---|
| country North Cyprus `name_pl` | Cypr północny | Cypr Północny |
| location Alsancak `name_pl` | Alsancak Biuro (później „Alsancak – biuro Rent a Car Zone”) | Alsancak – biuro lokalnego partnera |
| location Ercan `name_pl` | Ercan Lotnisko (ECN) | Lotnisko Ercan (ECN) |
| location/region Kyrenia `name_pl` | Kirenia ( Girne ) / Kirenia | Kirenia (Girne) |
| location/region Nicosia `name_pl` | Nikozja ( Lefkozja ) | Nikozja (Lefkoşa) |
| Famagusta (region, city, location) | brak | dodane (parent North Cyprus) |

`name_en` Alsancak = zapisany klucz „Alsancak – Rent a Car Zone office” – **nie zmieniać** (dopasowanie lokalizacji); publiczna etykieta pochodzi z `assets/js/location-names.js`.

**P8 – po rezerwacji testowej właściciela (lista kontrolna):** płatność Stripe; przekazanie do API RCZ; **bezpłatne dodatki (drugi kierowca, foteliki) przekazane do API i widoczne na potwierdzeniu i voucherze**; potwierdzenie; webhook i synchronizacja statusu; voucher PDF z danymi partnera; e-mail i push; anulowanie; zwrot opłaty rezerwacyjnej; po zaliczeniu – SQL część C (`rentacarzone_certified`). Ceny dodatków i aplikacja Android – bez zmian (Android zweryfikowany wizualnie przez właściciela).

## 7n. Certyfikacja produkcyjna RCZ – ZAKOŃCZONA (9.12.2026), integracja zamknięta

- **Rezerwacja LIVE R24-51284A / RCZ 9PVW2B** (właściciel): Stripe LIVE 9,23 PLN `paid`; API `confirmed`; do RCZ przekazane: kierowca 30 l.,
  dodatkowy kierowca 50 l. (bez daty urodzenia), BABY_SEAT×1 + CHILD_SEAT×2 po 0 EUR; e-mail potwierdzenia `sent`; voucher 2 strony.
- **Anulowanie** (właściciel, potwierdzone przez RCZ): `cancelled` / `api_status=cancelled`; webhook `rentacarzone-webhook` 200;
  zwrot 8,31 PLN (90%) zatwierdzony ręcznie w panelu → `completed` (mechanizm zwrotów bez zmian); e-mail anulowania `sent`.
- **Poprawki w trakcie certyfikacji:** PR #242 (rozliczenie: foteliki i dodatkowy kierowca 0,00 EUR, `booking-options`),
  PR #243 (podsumowanie WWW bez dodatkowego bloku RCZ), PR #244 (voucher: etykieta kierowcy, kierowca 0,00 EUR na str. 2, bez strony warunków),
  PR #245 (anulowanie po potwierdzeniu: `advanceApiPayment` nie finalizuje ponownie rezerwacji z `fulfilled_at` – wcześniej
  `api_finalize_confirmed` ustawiał `unknown`/`CANCELLED_DURING_DISPATCH` i `api_status=cancel_pending`, przez co e-mail i PUSH
  uznawały anulowanie za niepotwierdzone; dotyczyło wszystkich partnerów API). Wdrożone: booking-options v60, generate-voucher v173,
  api-booking-dispatch v83, stripe-webhook v137, api-booking-status-sync v75 (verify_jwt bez zmian).
- Dane R24-51284A po poprawce: workflow `confirmed` (bez błędu), e-mail anulowania wysłany raz. PUSH tej rezerwacji pozostaje `skipped`
  (rekord deduplikacji); kolejne anulowania przejdą normalnie. PUSH potwierdzeń dla partnerów produkcyjnych zależy od
  `CLIENT_CONFIRMED_SCOPE` (decyzja właściciela).

## 7m. Wiek kierowców zamiast daty urodzenia (API 1.0 z 8.12.2026, PR #239) – WDROŻONE 9.12.2026

**Wykonane 9.12.2026 (Claude Desktop):**
- Test API TEST: **12/12 PASS** (`/ping` mode=test przed rezerwacjami; T-QWQKFW, T-RFPXPU, T-MTT2FN – `test=true`, wszystkie anulowane).
  Uruchomiony w tymczasowej funkcji `rcz-driverage-test-20261209` (verify_jwt + tylko `service_role`, wyłącznie sekret
  `RENTACARZONE_API_TEST_KEY`, bez bazy/Stripe/e-maili); funkcja usunięta po teście.
- Funkcje (kopia produkcji + wyłącznie pliki PR, `stage-age-20261208`; każda PASS plik po pliku, verify_jwt bez zmian):
  stripe-webhook 134→136, api-booking-dispatch 80→82, api-booking-status-sync 72→74, create_checkout_session 142→144 (verify_jwt=false);
  create-booking-request 79→81, booking-options 57→59 (verify_jwt=true). Kopie: `backup-prod-age-20261208`.
  Uwaga: różnica produkcja/`main` dotyczyła wyłącznie CRLF (wcześniejsze wdrożenia z Windows) – `stage-age.cjs` porównuje bez CRLF.
- Regresja wyszukiwania (Caravel, Fast, RCZ, Arvent, Renteon, Premtimi): przed = po (6/6, 0 błędów); cron status-sync HTTP 200; brak 5xx.
- PR #239 scalony (squash `8cb943a1`); Cloudflare: `klient.html`, `bookingExtras.js` = `main`, `driver-birth-date.js` usunięty.
- Baza: `profiles.birth_date`, `drivers.birth_date` – 0 wartości, jedyne zależności to CHECK-i z 20261208150000; usunięte `apply_migration`
  (wersja `20261209071409`, plik w repo przemianowany na tę wersję; bez `db push`).
- Do wykonania przez właściciela: testy WWW/APK, rzeczywista rezerwacja, płatność i anulowanie (P8).


**Stan (8.12.2026 wieczorem):** PR #239 `fix/rcz-driver-age-no-dob` (draft), CI 7/7 zielone. **Nic nie wdrożono, nic nie scalono, baza bez zmian.**
Powód: test API TEST nie mógł być wykonany z sesji asystenta (brak dostępu sieciowego do `api.rentacarzone.com`, klucz TEST tylko u właściciela).

- **Zmiana partnera:** `driver.driverAge`, `additionalDriver.driverAge` (całe lata w dniu odbioru, 16–100); gdy wysłane razem z `dateOfBirth`,
  liczy się data urodzenia → Ride24 nigdy jej nie wysyła. Wiek z wyszukiwania nie przechodzi do rezerwacji.
- **Backend:** `rczDriverAge`, `rczAdditionalDriver({first_name,last_name,age})`, `rczBookingRequest(driver.age)`; `prepareRcz` – wiek z
  `bookings.main_driver_age`/`add_driver_age` + kontrola zgodności z wyceną (`ACCEPTED_QUOTE_MISMATCH`); `create-booking-request` – bez
  `birth_date`, drugi kierowca tylko zapisany (`RCZ_ADDITIONAL_DRIVER_SAVED_REQUIRED` dla wpisanych pól), `license_since` zapisywane dla RCZ;
  `booking-options` – `birth_date_required:false`. Usunięte kody: `RCZ_BIRTH_DATE_REQUIRED`, `RCZ_ADDITIONAL_DRIVER_BIRTH_DATE_REQUIRED`,
  `RCZ_ADDITIONAL_DRIVER_AMBIGUOUS`. Inni partnerzy bez zmian (Premtimi zachowuje własne pole daty urodzenia w oknie rezerwacji).
- **WWW:** usunięte pola daty urodzenia (profil, zapisani kierowcy), `assets/js/driver-birth-date.js` usunięty, standardowy wiek; okno RCZ:
  główny i dodatkowy kierowca z zapisanych (dodatkowy pod głównym), foteliki w oknie dodatków, brak wieku / < 25 → „Przejdź do profilu”.
- **Android:** APK nie wysyła daty urodzenia RCZ (nie zna pól `rentacarzone_*`); dotąd rezerwacja RCZ z APK była niemożliwa (serwer v79 wymagał
  daty urodzenia). Po wdrożeniu serwer używa zapisanego wieku – bez nowej wersji APK. **Niezweryfikowane w APK:** czy aplikacja obsługuje
  ścieżkę `booking-options` + `api_quote_id` dla partnera API (wymaga testu na telefonie).
- **Testy lokalne:** `rentacarzone.test.mjs` 54/54 (test usuniętego helpera daty usunięty), zestaw CI `api-compatibility` 738/0, pozostałe
  workflow PASS; różnicowo wszystkie `tests/*.test.mjs` + `backend-hardening/test-*.mjs`: lista PASS/FAIL identyczna z `main` (96/168, błędy
  wcześniejsze – brak zależności lokalnych).

**Kolejność (każdy krok dopiero po poprzednim):**
1. Właściciel: `RENTACARZONE_API_TEST_KEY=rcz_test_… node tests/rentacarzone-driverage-test.mjs` (gałąź PR #239) → wynik 12/12 (ping test,
   30 lat bez daty, +dodatkowy 30, granica 25/25, odmowa 24 głównego i dodatkowego, foteliki 0, total = expectedTotal, price_changed, wiek wymagany,
   anulowanie wszystkich T-…). Wynik JSON do asystenta.
2. Kopie produkcji (CLI, z `Desktop\Ride24-RCZ-deploy`): `supabase functions download <fn> --project-ref zwyerdeuvyzgkgwglowr` do
   `backup-prod-age-20261208\<fn>-v<wersja>` dla: `stripe-webhook` v134, `api-booking-dispatch` v80, `api-booking-status-sync` v72,
   `create_checkout_session` v142, `create-booking-request` v79, `booking-options` v57.
3. Stage: `node tools/rcz-deploy/stage-age.cjs <kopia> <stage>` (kopia produkcji + tylko pliki PR; STOP gdy produkcja różni się od `main`).
4. Wdrożenie pojedynczo w tej kolejności (najpierw odbiorcy płatności, potem wejście): `stripe-webhook`, `api-booking-dispatch`,
   `api-booking-status-sync`, `create_checkout_session` (wszystkie `--no-verify-jwt`), `create-booking-request`, `booking-options` (z JWT);
   po każdej: wersja +1, ACTIVE, OPTIONS 200, logi bez 5xx; regresja `reg-search.cjs` (6 partnerów).
   Rollback: deploy z kopii (`--workdir …\backup-prod-age-20261208\<fn>-v<wersja> --use-api`, te same flagi JWT).
5. Merge PR #239 (Cloudflare: WWW bez daty urodzenia).
6. Baza: kontrola pustych kolumn, potem `apply_migration` `drop column birth_date` w `profiles` i `drivers` (nigdy `db push`).
7. P8 – rezerwacja właściciela.

## 7l. Zapisani kierowcy z datą urodzenia, bezpłatny dodatkowy kierowca RCZ, korekta terminów, PL/EN (PR #237, 8.12.2026, za zgodą właściciela)

**Stan: WDROŻONE.** PR #237 (`fix/rcz-booking-drivers`, commity `228f0e07`, `916f2594`, `6d2759b7`) scalony do `main` → `254591bc`; CI 9/9 zielone.

- **Baza (bez nowej tabeli):** migracja `20261208150000_profiles_drivers_birth_date.sql` zastosowana przez `apply_migration` (nigdy `db push`):
  `profiles.birth_date date null`, `drivers.birth_date date null`, CHECK `>= 1900-01-01`. RLS bez zmian (tylko właściciel; `profiles` także `is_admin()`),
  uprawnienia tabelowe obejmują kolumnę, brak widoków/funkcji zwracających te wiersze. Pole `age` zostaje (APK). **Przy wycofaniu kodu NIE usuwać kolumn.**
- **Edge `create-booking-request` v78 → v79** (`verify_jwt=true`, katalog Premtimi = produkcyjny; stage = kopia produkcji + wyłącznie `index.ts`):
  data urodzenia czytana z profilu / wybranego kierowcy (tylko serwer, nie trafia do odpowiedzi ani logów); dodatkowa kontrola wieku na dzień odbioru
  (zapisane `age` nadal wiązane w odcisku wyceny – wyceny innych partnerów bez zmian); RCZ przyjmuje zapisanego dodatkowego kierowcę
  (`additional_driver_id`, bezpłatnie, min. 25 lat, imię i nazwisko z profilu); pola `rentacarzone_birth_date` / `rentacarzone_additional_driver`
  nadal przyjmowane (APK bez zmian; zapisana data ma pierwszeństwo); oba naraz → `RCZ_ADDITIONAL_DRIVER_AMBIGUOUS`; nowe kody:
  `RCZ_BIRTH_DATE_REQUIRED`, `RCZ_ADDITIONAL_DRIVER_BIRTH_DATE_REQUIRED`. Kod `RCZ_ADDITIONAL_DRIVER_DETAILS_REQUIRED` usunięty.
- **WWW (Cloudflare):** `klient.html` – „Data urodzenia” (opcjonalna) w profilu i u zapisanych kierowców, wiek liczony z daty (jeden zapis tylko przy rozbieżności);
  okno rezerwacji RCZ: dodatkowy kierowca z listy zapisanych pod głównym („Bezpłatnie…”), brak danych → komunikat + „Przejdź do profilu”, płatność zablokowana;
  `assets/helper/bookingExtras.js` – okno dodatków RCZ tylko z fotelikami (bez daty urodzenia i formularza kierowcy); `assets/js/driver-birth-date.js` (nowy);
  `index.html` + `assets/js/pickup-lead-adjust.js` – wyszukiwanie Cypr Północny przesuwa odbiór na lokalne +3 h i min. 3 dni z widocznym komunikatem;
  `results.html` – nagłówek, „Zmień daty”, zgoda regulaminu w PL/EN.
- **Kopie i wycofanie** (`Desktop\Ride24-RCZ-deploy`): `backup-prod-drivers-20261208\create-booking-request-v78` (MANIFEST + SHA-256), stage `stage-drivers-20261208`,
  skrypty `backup-drivers.cjs`, `stage-drivers.cjs`, `verify-drivers.cjs` (PASS v79). Wycofanie funkcji: deploy z kopii v78 (bez `--no-verify-jwt`), potem
  `node verify-drivers.cjs create-booking-request rollback`; frontend: revert PR #237. Kolumny zostają.
- **Kontrole:** testy RCZ 55/55; OPTIONS 200, POST bez logowania 401, brak 5xx; regresja wyszukiwania 6 partnerów identyczna przed/po
  (`reg-before-drivers.json` = `reg-after-drivers.json`: Caravel 8, Fast 9, RCZ 5, Arvent 37, Renteon 23, Premtimi 13).
- **Frontend Cloudflare potwierdzony:** `klient`, `results`, `index`, `bookingExtras.js`, `driver-birth-date.js`, `pickup-lead-adjust.js` – SHA-256 = `main` (6/6).
  Ścieżka zalogowanego klienta w przeglądarce NIE była klikana (zakaz przeglądarki/Cloudflare) – weryfikacja: testy statyczne + kontrola serwera.
- **Stan prac / kontynuacja (gdyby sesja się skończyła):** nic nie jest w toku; brak otwartych PR poza dokumentacją. Następny krok to wyłącznie P8
  (rezerwacja właściciela), potem kontrola: API partnera (driver.dateOfBirth, additionalDriver, extras), potwierdzenie, voucher, webhook/status,
  e-mail/push, anulowanie i zwrot opłaty; dopiero wtedy SQL część C (`rentacarzone_certified`). Przypomnienia: usunąć sekrety
  `RENTACARZONE_CONTROLLED_ACCESS_ENABLED`, `RENTACARZONE_CONTROLLED_USER_ID`; PDF warunków ma nagłówek „Draft for supplier approval”.
- **Do sprawdzenia przez właściciela przy P8:** zapis daty urodzenia w profilu/u kierowcy, wybór dodatkowego kierowcy, okno dodatków (foteliki), przejście do Stripe;
  bezpłatne dodatki w API partnera, potwierdzeniu i voucherze.

## 7j. Zmiana decyzji: publikacja przed rezerwacją kontrolną (8.12.2026) – P0–P7 ZALICZONE, RCZ AKTYWNY PUBLICZNIE; P8 (rezerwacja właściciela) oczekuje

### Wykonanie (za zgodą właściciela na zakres P0–P7)

| Krok | Wynik |
|---|---|
| P0 kopia | v62 = zestaw `stage-20261208` (zgodność pobranej produkcji PASS), kopia: `Desktop/Ride24-RCZ-deploy/rollback-v62` |
| P0 PR #233 | CI 3/3 success; merge do `main` `8bd9211c` |
| P0 wdrożenie | tylko `api-partner-admin` 62 → 63, `verify_jwt=true`; kod produkcji = poprawka (44/44 plików); OPTIONS 200, POST bez JWT 401; panel admin `get` Premtimi/KayFleet/Caravel/RCZ – 200 |
| P1/P5 regresja | ustawienia, status, liczba lokalizacji i klas Premtimi, KayFleet, Caravel, Avia, Arvent – identyczne przed i po (skróty md5); wyszukiwanie anonimowe: Prisztina 14, Agia Napa 9, Heraklion 8 – jak wcześniej; brak 5xx i ostrzeżeń w logach od 14:05 UTC |
| P2 baza | `rentacarzone_environment=live`, `rentacarzone_controlled_live=true` (tymczasowy podgląd), `rentacarzone_publication_consent` {scope `publish_before_controlled_booking`, decided_by `owner`, decided_at 2026-12-08T14:15Z, controlled_booking `pending`}; `rentacarzone_certified` – **brak**; `api_enabled=false` |
| P3 sekrety | dodane przez właściciela: `RENTACARZONE_ENABLED`, `RENTACARZONE_LIVE_FULFILLMENT_APPROVED`, `RENTACARZONE_CONTROLLED_ACCESS_ENABLED`, `RENTACARZONE_CONTROLLED_USER_ID` |
| P4 test LIVE | PASS (`last_test_ok=true`); po teście środowisko nadal LIVE, zgoda zachowana (poprawka działa) |
| P4 synchronizacja | 5 lokalizacji (Alsancak – biuro, Ercan ECN, Famagusta, Kyrenia, Nicosia; bez dopłat), 5 klas: Nissan March, Mazda Demio 2, Toyota Passo (A), Nissan Note, Nissan AD (B); każda: CDW, udział maks. 200 EUR, kaucja 0, bez blokady karty, płatność przy odbiorze, bez limitu km, 25+, opłata rezerwacyjna Ride24 2 % (płacona przez klienta online; to nie prowizja od partnera – prowizja partnera 0 %), rabat 0 % |
| P5 oferty LIVE (właściciel, 10–14.02.2027) | 5/5 lokalizacji × 5 ofert; cena/dzień 34,67–39,45 EUR (+2 % opłaty rezerwacyjnej Ride24); anonimowo 0 ofert RCZ (izolacja); 2 dni → 0 ofert (min. 3 dni) |
| P5 `booking-options` | Nissan March ECN 4 dni: 138,68 EUR partner + 2,77 EUR opłaty rezerwacyjnej Ride24 = 141,45 EUR, online (opłata rezerwacyjna) 12,29 PLN, przy odbiorze 138,68 EUR; Nissan AD Kyrenia z fotelikiem dziecięcym i niemowlęcym: foteliki 0 EUR, suma 160,96 EUR; dodatkowy kierowca dozwolony, 0 EUR, 25+; tekst ubezpieczenia PL/EN dokładnie zgodny; kaucja 0 |
| P6 aktywacja | sekret `RENTACARZONE_LIVE_PUBLIC_SALES` dodany przez właściciela; panel „Aktywuj” – 200 (bramka: LIVE + zgoda właściciela; certyfikacja **nieustawiona**); `api_enabled=true`, `api_status=active`, środowisko LIVE zachowane; podgląd administracyjny wyłączony (`rentacarzone_controlled_live=false`) |
| P7 dostępność | `search-api` dla 5/5 lokalizacji (10–15.03.2027): anonimowo i zalogowany – po 5 ofert RCZ, ceny 35,36–40,24 EUR/dzień z opłatą; strona wyników PL i EN (anonimowo, Ercan): 5 ofert, 5 dni = 177–201 EUR, tłumaczenia, miejsce podstawienia i telefon partnera poprawne |
| P7 regresja | pozostali partnerzy API: ustawienia, statusy, lokalizacje, klasy identyczne (md5); logi od 14:05 UTC: brak 5xx, jedyne błędy 3× 401 `api-partner-admin` (zapytania bez JWT, w tym moja próba); cron status-sync 200; 0 rezerwacji w 24 h (nie tworzono rezerwacji ani płatności) |
| Uwagi do rozwiązania | 1) podsumowanie rezerwacji nie wymienia wprost anulowania 24 h i zakazu wjazdu na południe (są w regulaminie partnera PDF) – poprawka frontendu gotowa: gałąź `fix/rcz-terms-notice` (`947a0138`), **czeka na zgodę**; 2) regulamin partnera PDF ma nagłówek „Draft for supplier approval” – potrzebna wersja zatwierdzona przez partnera; 3) mapa świata na stronie głównej działa na poziomie krajów – „North Cyprus” nie ma kodu na mapie, lokalizacje RCZ dostępne przez wyszukiwarkę (autouzupełnianie „Ercan Lotnisko (ECN)” działa); 4) ogólny slogan strony „Pełne ubezpieczenie w cenie” nie dotyczy RCZ (CDW z udziałem maks. 200 EUR) |
| Sekrety | do usunięcia: `RENTACARZONE_CONTROLLED_ACCESS_ENABLED`, `RENTACARZONE_CONTROLLED_USER_ID` (podgląd zakończony); pozostają: `RENTACARZONE_ENABLED`, `RENTACARZONE_LIVE_FULFILLMENT_APPROVED`, `RENTACARZONE_LIVE_PUBLIC_SALES`, `RENTACARZONE_API_LIVE_KEY`, `RENTACARZONE_WEBHOOK_SECRET`, `RENTACARZONE_API_TEST_KEY` (nieużywany na produkcji przy LIVE – może zostać usunięty po zaliczeniu P8) |
| P8 – do sprawdzenia po rezerwacji właściciela | płatność Stripe, przekazanie do API RCZ, potwierdzenie, webhook i synchronizacja statusu, voucher PDF, e-mail i push, anulowanie, zwrot opłaty rezerwacyjnej; po zaliczeniu SQL część C (`rentacarzone_certified`) |
| Anulowanie / wjazd na południe | 24 h i zakaz wjazdu na południe – warunki umowy i regulaminu partnera (PDF w `rental_terms_url` dostępny, HTTP 200); nie są osobnymi polami API – do potwierdzenia w rezerwacji właściciela (P8) |


- **Zgoda właściciela (odrębna):** publikacja RCZ po teście LIVE, synchronizacji i weryfikacji ofert; rzeczywistą rezerwację, płatność,
  voucher, anulowanie i zwrot właściciel wykona sam jako zwykły klient po aktywacji. Tryb kontrolowany (stage-b.md) zastąpiony.
  Rezerwacja kontrolna **nie** jest oznaczana jako zaliczona – `rentacarzone_certified` dopiero po jej wykonaniu.
- **Blokada:** `api-partner-admin` (prod v62) przy teście/synchronizacji/aktywacji/wyłączeniu nadpisuje `api_settings` RCZ
  (kasuje `rentacarzone_environment=live` → TEST), a bramka aktywacji wymaga certyfikacji. Bez poprawki kodu etapu LIVE nie da się wykonać
  bez obchodzenia bramki – nie obchodzono.
- **Minimalna poprawka przygotowana (niewdrożona):** gałąź `fix/rcz-admin-settings-publication` (`363d8721`), szczegóły i plan P0–P8 w [stage-p.md](stage-p.md).
- **Stan produkcji bez zmian:** RCZ `api_enabled=false`, środowisko TEST, brak sekretów aktywacyjnych; jedyne konto admin nie ma daty prawa jazdy (do uzupełnienia przed rezerwacją).

## 7i. Krok 5 – wdrażanie funkcji Edge (8.12.2026, za zgodą właściciela) – WYKONANY: 10/10 PASS

- **Warunek wstępny:** obecność `RENTACARZONE_API_TEST_KEY`, `RENTACARZONE_API_LIVE_KEY`, `RENTACARZONE_WEBHOOK_SECRET` potwierdzona ręcznie przez właściciela (Dashboard).
- **Lokalne testy zgodności (różnicowe, cały zestaw `tests/backend-hardening/test-*.mjs` + `tests/*.test.mjs`):**
  zestaw B (main + katalog Premtimi 1.12) vs produkcja B0 (`e818edd4` + katalog 1.12): 1409 / 1344 testów, nieudane 46 = 46 (identyczna lista),
  0 testów przechodzących na produkcji, a nie w zestawie; zestaw A (katalog 5.12) vs A0: nieudane 45 = 45 (identyczna lista), 0 regresji; +65 nowych testów RCZ – PASS.
  Nieudane testy występują identycznie w wersji produkcyjnej (środowisko lokalne). `test-push-e2e-isolated.mjs` – **niewykonany** (zawiesza się lokalnie we wszystkich 4 wersjach; pominięty za zgodą właściciela).
- **Wdrożone (CLI `--use-api`, `--workdir stage-20261208/<f>`), kontrola po każdej (`check-after.sh`: kod = zestaw, pliki niezmienione przez merge = produkcja; status; verify_jwt; OPTIONS; logi):**

| # | Funkcja | wersja | verify_jwt | wynik | kontrole dodatkowe |
|---|---|---|---|---|---|
| 1 | api-partner-admin | 61 → 62 | true | PASS | – |
| 2 | generate-voucher | 164 → 165 | false | PASS | – |
| 3 | api-booking-status-sync | 66 → 67 | false | PASS | cron 13:05 UTC `succeeded`, HTTP 200, brak błędów |
| 4 | api-booking-dispatch | 74 → 75 | false | PASS | – |
| 5 | client-cancel-booking | 59 → 60 | true | PASS | – |
| 6 | stripe-webhook | 128 → 129 | false | PASS | POST bez podpisu / zły podpis → 400 (jak dotąd) |
| 7 | create_checkout_session | 135 → 136 | false | PASS | próby negatywne identyczne przed/po (nieznana rezerwacja → 404 `BOOKING_NOT_FOUND`, brak → 400 `INVALID_BOOKING`); CLI dołącza nieużywany `deno.json` |
| 8 | create-booking-request | 71 → 72 | true | PASS | nieprawidłowe `car_class_id` → 400 „Nieprawidłowe dane rezerwacji” (identycznie przed/po) |
| 9 | booking-options | 51 → 52 | true | PASS | Premtimi i Arvent (sesja właściciela): odpowiedź identyczna z bazową poza `api_quote_id`/`expires_at` (nowe przy każdym wywołaniu – zachowanie bazowe); katalog Premtimi bez zmian |
| 10 | search-api | 125 → 126 | false | PASS | Antalya 20, Prisztina 14, Heraklion 8, Larnaka 18, Pula 20, Pafos 18, Kutaisi 20 – jak przed wdrożeniem; brak ofert RCZ; CLI dołącza nieużywany `deno.json` |

- Bundle zawierają wyłącznie pliki produkcji + pliki RCZ (`rentacarzone-*`); katalog Premtimi bez zmian. RCZ `api_enabled=false`; brak 5xx i nowych błędów w logach.
- **Kontrole funkcjonalne 7–10** wykonane po zalogowaniu właściciela, bez rzeczywistych rezerwacji i płatności (próby negatywne + `booking-options` wywołane w kontekście strony; profil właściciela nie ma daty prawa jazdy, więc formularz rezerwacji w UI jest zablokowany – danych osobowych nie uzupełniano).
- **Końcowa kontrola produkcji (8.12.2026, po 10/10):** brak 5xx od 12:57 UTC; jedyne błędy = 7× „NO SIGNATURE” z moich prób `stripe-webhook`;
  cron status-sync 8/8 `succeeded`, 40 odpowiedzi HTTP 200; 0 rezerwacji utworzonych dziś (żadna przez wdrożenie); partnerzy API włączeni bez zmian:
  Fast Rent a Car (KayFleet), Arvent, Avia, Caravel, Premtimi. RCZ: `active=true`, `api_enabled=false`, `rentacarzone_environment=test`, 0 lokalizacji;
  `RENTACARZONE_ENABLED` nieustawiony; Stripe i baza bez zmian; Supabase Free, 0 dodatkowych kosztów.
- **Rollback (gotowy, nieużyty):** `supabase functions deploy <f> --project-ref zwyerdeuvyzgkgwglowr --workdir ".../Ride24-RCZ-deploy/rollback-20261208/<f>" --use-api [--no-verify-jwt]`, potem `node verify-deployed.cjs <f> rollback` (RUNBOOK.md).
- Kopie produkcji i zestawy rollback: `Desktop/Ride24-RCZ-deploy` (zachować do końca integracji).

## 7h. Krok 5 – rozwiązanie Premtimi, kopie produkcji, rollback, CLI (8.12.2026, bez wdrożeń)

- **CLI:** token z `supabase login` (Menedżer poświadczeń Windows) działa w środowisku asystenta dla poleceń funkcji (`functions list`,
  `functions download`), ale `secrets list` i `branches list` w CLI 2.102 zwracają „Access token not provided” (usterka wersji). Sekrety RCZ potwierdza właściciel (Dashboard).
- **Kopie produkcji:** 10 funkcji (kod, verify_jwt, import_map, ezbr_sha256, SHA-256 plików) w `Desktop/Ride24-RCZ-deploy/backup-prod-20261208`;
  skan wzorców kluczy: 0 trafień; `booking-options` potwierdzone drugim źródłem (CLI download = MCP, 29/29).
- **Premtimi:** drzewa `stage-20261208` zachowują bajtowo każdy plik produkcji niezmieniony przez merge (w tym `premtimi-catalog.mjs` w wersji
  danej funkcji). Graf modułów (`deno info`) każdej funkcji: pliki = produkcja + pliki zmienione przez PR #231 + `rentacarzone-*`; moduły nowo dołączane
  (Caravel, `provider-adapters.ts`) identyczne z działającymi w innych funkcjach. `deno check`: brak nowych błędów (istniejące błędy typów identyczne jak w produkcji).
- **Rollback:** `rollback-20261208` = `e818edd4` + pliki produkcji; graf modułów = dokładnie pliki produkcji (+ tylko importy typów, pomijane przy budowaniu).
  `verify-deployed.cjs`: obecna produkcja vs kopia – PASS (search-api 41/41, api-booking-status-sync 38/38, booking-options 29/29); kontrola negatywna – FAIL zgodnie z oczekiwaniem.
- **Ograniczenie:** ścieżka rezerwacji wymaga zalogowania – kontrola `booking-options`/`create-booking-request`/`create_checkout_session` w przeglądarce po zalogowaniu właściciela.

## 7g. Przygotowanie kroku 5 – 10 funkcji Edge (8.12.2026, tylko odczyt, bez wdrożeń)

- **CLI:** właściciel zalogował się w swoim terminalu (token w Menedżerze poświadczeń Windows). `supabase projects list` działa, ale
  `supabase secrets list` zwraca „Access token not provided” – zarówno w środowisku asystenta, jak i w terminalu aplikacji. Obecność trzech sekretów
  RCZ (`RENTACARZONE_API_TEST_KEY`, `RENTACARZONE_API_LIVE_KEY`, `RENTACARZONE_WEBHOOK_SECRET`) do potwierdzenia przez właściciela (Dashboard lub skrypt pokazujący tylko nazwy).
- **Porównanie kodu:** patrz deployment-plan.md, krok 5 – „Gotowość”. Produkcja = `main` sprzed merge, poza starszym `premtimi-catalog.mjs` w 7 funkcjach.
- **verify_jwt:** `api-booking-status-sync` i `api-booking-dispatch` muszą być wdrożone z `--no-verify-jwt` (brak wpisu w `config.toml`).
- **Stan bazowy:** OPTIONS wszystkich 10 funkcji = 200 (`stripe-webhook` 400); cron status-sync 24/24 `succeeded` w 2 h, 104 odpowiedzi HTTP 200;
  rezerwacje: 0 w 24 h, 11 w 7 dni; RCZ `api_enabled=false`.
- Nic nie wdrożono; `RENTACARZONE_ENABLED` nieustawiony; bez zmian w bazie, Stripe i sekretach.

## 7f. Krok 3 – merge PR #231 do `main` i weryfikacja frontendu (8.12.2026, za zgodą właściciela)

- **Przed merge:** CI PR dla commita `32283cc9` – 10/10 PASS; brak konfliktów (gałąź 0 commitów za `main`).
- **Commit produkcyjny `main` przed merge (do wycofania):** `e818edd45c1c44fc4c1ae96336094537ccdcbc0f`.
- **Merge:** `1a1631a7e2d590b83c734d9f1b016a490fdc97c7` (`merge_method: merge`). CI na `main`: 4/4 success, w tym „Cloudflare Pages” (wdrożenie zakończone).
- **Frontend na produkcji = `main`:** `klient.html`, `results.html` i `assets/helper/rentacarzoneLocations.js` (`?v=20261208-rcz-places-1`)
  pobrane z ride24.pl są identyczne z `origin/main`; skrypty inline bez błędów składni; w `klient.html` 6 wywołań `rczPlaceName` z zabezpieczeniem `typeof`.
- **Weryfikacja działania (przeglądarka, bez logowania, bez rezerwacji):**

| Sprawdzenie | Wynik |
|---|---|
| Strona główna (formularz, autouzupełnianie, kontrola min. czasu do odbioru) | OK, brak błędów JS |
| Wyszukiwarka – Arvent (API), Lotnisko Antalya | OK, 20 ofert |
| Premtimi (API), Prisztina | OK, 14 ofert |
| Caravel (API), Heraklion | OK, 8 ofert |
| KayFleet / Fast Rent a Car (API), Larnaka | OK, 18 ofert (odpowiedź po ok. 20 s – jak dotąd) |
| Renteon / Avia (API), Pula | OK, 20 ofert |
| LOCAL: Pafos (m.in. Laima's), Kutaisi (m.in. Car Rent Deme) | OK, 18 i 20 ofert |
| Panel klienta `klient.html` | bez sesji przekierowuje na stronę główną (zachowanie dotychczasowe); kod sprawdzony statycznie (wyżej) |
| Szczegóły rezerwacji Arvent | produkcyjne `rczPlaceName` + helper dla ostatnich rezerwacji Arvent zwracają niezmienione nazwy miejsc (PL i EN) |
| Rent a Car Zone publicznie | niewidoczny: `api_enabled=false`, 0 lokalizacji, brak ofert/nazwy w wynikach |
| Konsola JS (strona główna, wyniki, panel) | brak błędów |

- **Nie wykonano:** funkcji Edge, sekretów, Stripe, zmian w bazie, `supabase db push`, przełączenia na LIVE, aktywacji ofert. Bazę tylko odczytywano.
- **Wycofanie (gdyby było potrzebne):** `git revert -m 1 1a1631a7e2d590b83c734d9f1b016a490fdc97c7` na `main` → Cloudflare publikuje stan `e818edd4`.
- **Następny krok:** 4 (sekret `RENTACARZONE_API_TEST_KEY`, bez `RENTACARZONE_ENABLED`) i 5 (10 funkcji RCZ, po jednej) – każdy wymaga osobnej zgody.

## 7e. Etap A – SQL część A na produkcji (8.12.2026, za zgodą właściciela)

- **Wykonanie:** jedno wywołanie SQL przez Supabase MCP – dokładnie część A z `production-config-proposal.sql` (`begin;` + blok `DO` z warunkami
  wstępnymi + A1 + A2 + `commit;`), bez błędów. Bez `db push`, bez innych zmian.
- **Zmienione (wyłącznie Rent a Car Zone `7fe075ea-…`):**

| Pole | Przed | Po |
|---|---|---|
| `partners.commission` | 15 | **0** |
| `partners.api_settings` | `{"status":"draft","configured":false}` | `{"status":"draft","configured":false,"rentacarzone_environment":"test"}` |
| `partner_api_credentials.api_url` | null | `https://api.rentacarzone.com/partner/v1` |
| `auth_type` | `custom_headers` | `bearer` |
| `endpoints` | szablon (9 pozycji) | `{}` |
| `timeout_ms` | 10000 | 9000 |
| `last_error` | null | null |

- **Weryfikacja:** `0 | 0 | false | draft | test | https://api.rentacarzone.com/partner/v1 | bearer | {} | 9000 | true` – zgodne z oczekiwanym;
  brak sekretów w bazie; 0 klas, 0 lokalizacji (bez synchronizacji katalogu).
- **Bez zmian (sumy kontrolne przed = po):** pozostałych 40 partnerów (`252bf4ac…`), ich 5 wierszy `partner_api_credentials` (`19799758…`),
  ustawienia opłaty rezerwacyjnej Ride24 `ride24_pricing_settings` (`912d23ab…`, marża globalna 2,00 %). `discount_percent` = 0,
  `api_enabled` = false, `api_status` = draft. Zero zapytań do API partnera, koszt zero.
- Wycofanie: `production-config-proposal.sql`, „Rollback of Part A”.

## 7d. Etap W – wdrożenie funkcji `rentacarzone-webhook` (8.12.2026, za zgodą właściciela)

- **Wdrożenie:** wyłącznie `rentacarzone-webhook`, przez Supabase MCP (`deploy_edge_function`; Supabase CLI bez tokenu na tym komputerze),
  pliki z `6b95ad16`: `rentacarzone-webhook/index.ts` + `_shared/rentacarzone-webhook.mjs`; `verify_jwt=false` (podpis HMAC w funkcji).
  Wynik: id `19778b15-2bea-4027-a0a0-bd829ba842fc`, wersja 1, ACTIVE, `ezbr_sha256 c699255789e6…`.
- **Testy bezpieczeństwa** (`https://zwyerdeuvyzgkgwglowr.supabase.co/functions/v1/rentacarzone-webhook`):

| Test | Oczekiwane | Wynik |
|---|---|---|
| GET | 405 | **405 PASS** |
| POST bez nagłówków podpisu | 401 | **401 PASS** |
| POST, błędny podpis, aktualny timestamp | 401 | **503 – FAIL** |
| POST, błędny podpis, stary timestamp | 401 | **503 – FAIL** |
| POST, podpis w złym formacie | 401 | **503 – FAIL** |

  503 oznacza w kodzie `WEBHOOK_SECRET_UNAVAILABLE`: funkcja nie widzi wartości `RENTACARZONE_WEBHOOK_SECRET` w formacie `whsec_…`
  (brak sekretu pod tą dokładną nazwą, wartość bez prefiksu `whsec_` albo ze spacją/znakiem nowej linii w środku). Funkcja działa
  „fail-closed”: odrzuca każde żądanie, nic nie zapisuje. Wartości sekretu nie odczytywano. **Kodu nie zmieniano.**
- **Brak zapisów:** `rentacarzone.delivery` = 0, `booking_state` = 0.
- **Pozostali partnerzy:** wszystkie inne funkcje Edge bez zmian (te same wersje i `ezbr_sha256`, m.in. `search-api` 124, `stripe-webhook` 127,
  `create_checkout_session` 134, `generate-voucher` 163, `api-booking-dispatch` 73); tabela `partners` (41 wierszy) – suma kontrolna bez zmian;
  historia migracji 108 (bez nowych). **Rent a Car Zone nadal `api_enabled=false`.** Stripe bez zmian. Koszt: zero.
- **Do zrobienia przed pingiem:** właściciel ponownie zapisuje w Dashboard → Edge Functions → Secrets `RENTACARZONE_WEBHOOK_SECRET`
  z dokładną wartością od partnera (zaczyna się od `whsec_`, bez spacji i cudzysłowów). Zmiana sekretu nie wymaga ponownego wdrożenia.
  Potem powtórzenie 3 testów błędnego podpisu (oczekiwane 401). Jeśli sekret partnera ma inny format niż `whsec_…` – stop, decyzja właściciela.
- **Powtórka po poprawieniu sekretu przez właściciela (8.12.2026, bez ponownego wdrożenia):**

| Test | Oczekiwane | Wynik |
|---|---|---|
| GET | 405 | **405 PASS** |
| POST bez podpisu | 401 | **401 PASS** |
| POST, błędny podpis (aktualny timestamp) | 401 | **401 PASS** |
| POST, nieaktualny timestamp | 401 | **401 PASS** |
| POST, nieprawidłowy format podpisu | 401 | **401 PASS** |

  Odpowiedź 401 (a nie 503) potwierdza, że funkcja widzi sekret w poprawnym formacie. Po testach: `delivery` = 0, `booking_state` = 0,
  `partners` bez zmian, **Rent a Car Zone `api_enabled=false`**. Wartości sekretu nie odczytywano.
- **Rzeczywisty ping od Rent a Car Zone (krok 6) – PASS.** Odczyt `rentacarzone.delivery`: jeden wiersz – `delivery_id`
  `26e7f31ebdd24b3da9fb5bc13bb87261`, `event_type=ping`, `disposition=ping`, utworzony u partnera 2026-12-08 10:22:38.115 UTC, odebrany
  10:22:38.443 UTC. Wiersz powstaje dopiero po weryfikacji podpisu HMAC, okna czasu i nagłówków, więc podpis partnera jest poprawny
  (odpowiedź 200). Żądania testowe Ride24 nie zapisały niczego. `booking_state` = 0.
- **Etap W zakończony pomyślnie (8.12.2026)** – zatwierdzone przez właściciela.
- Wycofanie: `stage-w.md`, sekcja „Wycofanie” (`functions delete rentacarzone-webhook`).

## 7c. Etap W – migracja na produkcji (8.12.2026, za zgodą właściciela)

- **Sekrety:** `RENTACARZONE_API_LIVE_KEY` i `RENTACARZONE_WEBHOOK_SECRET` zapisane przez właściciela w Dashboard → Edge Functions → Secrets.
  Obecność potwierdził właściciel ręcznie w Dashboard (Supabase CLI na tym komputerze nie było zalogowane; właściciel zaakceptował
  ręczną weryfikację). Wartości nie były odczytywane ani wyświetlane.
- **Przed migracją (odczyt):** brak schematu, funkcji i wpisu w historii; `api_enabled=false`; 0 rezerwacji RCZ; funkcja Edge
  `rentacarzone-webhook` niewdrożona; nazwa indeksu wolna. Plik: blob `76fe7b62af08378eff48015a43b77b58e19ba391` (HEAD `dba29981` = dysk = dokumentacja).
- **Wykonanie:** jedno wywołanie SQL przez Supabase MCP (`execute_sql`, równoważne SQL Editor): `begin;` + pełna treść pliku +
  `insert into supabase_migrations.schema_migrations (20261207120000,rentacarzone_webhook_inbox)` + `commit;` – bez błędów.
  **Bez `supabase db push`**, bez innych migracji.
- **Weryfikacja (odczyt):**

| Kontrola | Wynik |
|---|---|
| Obiekty w schemacie `rentacarzone` | tabele `delivery`, `booking_state`; indeksy `delivery_pkey`, `booking_state_pkey`, `booking_state_partner_reference_key`, `rentacarzone_delivery_ref_idx` (btree `partner_reference, event_created_at desc`) |
| RLS | `delivery` = true, `booking_state` = true; 0 polityk (dostęp tylko `service_role`, które omija RLS) |
| Schemat | `anon`/`authenticated` bez `usage`; `service_role` z `usage` |
| Tabele | `anon`/`authenticated`: brak select/insert/update/delete; `service_role`: select, insert, update (bez delete) |
| Funkcja `public.rentacarzone_record_webhook` | `anon`/`authenticated` bez `execute`; `service_role` z `execute`; `security invoker`; `search_path=""`; treść identyczna z plikiem (MD5 `a12e4b94188d97d6b1e0cd58f0244697`) |
| Dane | `delivery` 0 wierszy, `booking_state` 0 wierszy |
| Historia migracji | wpis `20261207120000 rentacarzone_webhook_inbox`; liczba wpisów 107 → 108 |

- **Brak zmian poza nowym schematem** (sumy kontrolne przed i po – identyczne): relacje i ich uprawnienia/RLS (569, `580aaf2e…`),
  kolumny (`36d469f8…`), funkcje `public` poza nową (`a59dfaaf…`; liczba 343 → 344 = +1 nowa), polityki RLS (110, `92dde32a…`),
  wyzwalacze (53), tabela `partners` – wszystkie wiersze (41, `efc7bd79…`). **Rent a Car Zone nadal `api_enabled=false`.**
- Koszt: zero (dwie puste tabele, plan Free). Wycofanie: `stage-w.md`, sekcja „Wycofanie”.
- **Dalej (każde za osobną zgodą):** krok 4 – wdrożenie wyłącznie `rentacarzone-webhook`; krok 5 – testy 405/401/401 i brak zapisów;
  krok 6 – ping od partnera.

## 7b. Test „One more test” 8.12.2026 (API TEST) – warunki spełnione

Kontrole wstępne (8 zapytań odczytu, bez rezerwacji, adapter ścisły – bez `RENTACARZONE_TEST_ALLOW_UNCONFIRMED_TERMS`):

| Punkt | Wynik | Dane z API |
|---|---|---|
| FULL_INSURANCE / „Full Insurance” usunięte | **PASS** | brak w `includedExtras` ofert, w `/terms` i w `/extras`; `/quote` z FULL_INSURANCE → `400 unknown_extra` |
| CDW, udział maks. 200 EUR | **PASS** | `insurance` = "CDW included, maximum excess EUR 200"; `includedExtras` = `[{code:"CDW", name:"CDW, maximum excess EUR 200"}]` (oferty i `/terms`); brak „zero excess” |
| Opłaty za dostawę/odbiór | **PASS** | `pickupFee=0`, `returnFee=0` we wszystkich 5 miejscach (wcześniej `null`); `price.locationFees=null`, `total = rental` (np. ECN/KYRENIA/ALSANCAK/FAMAGUSTA→NICOSIA 7 dni economy 242.69 EUR); brak podwójnego naliczania |
| Adapter przepuszcza zgodne oferty | **PASS** | ECN, KYRENIA, ALSANCAK, FAMAGUSTA→NICOSIA: po 5 ofert, **5 publikowalnych**, 0 wstrzymanych, 0 problemów zgodności; `rczLocationGaps` = `[]` |

Pełny zestaw 36 kontroli (`tests/rentacarzone-live-test.mjs`, wynik: [`live-test-20261208.json`](live-test-20261208.json)):
**35/36 PASS**.
- 1–10, 12–18, 20–36 PASS – m.in. CDW/200 (22, 23), kaucja 0 (24), `taxesIncluded` (25), anulowanie 24 h i `cancelUntil` = odbiór − 24 h (26, 27),
  `confirmed` od razu (27), bezpłatny dodatkowy kierowca (28), kierowca < 25 odrzucony (29), brak podwójnego CDW (30), FULL_INSURANCE usunięte (31),
  foteliki 0 EUR (32), lokalizacje (33), bagażnik 1/2 (34), sumy (35).
- 19 (wygasła oferta → `409 offer_expired`) PASS w osobnym pojedynczym wywołaniu z `offerId` z 7.12.2026 (pełny przebieg uruchomiono bez tego argumentu).
- **11 FAIL w przebiegu rzeczywistym – test był nieaktualny:** sprawdzał stary stan („FULL_INSURANCE sprzedawane przez dostawcę”); API odpowiedziało
  `400 unknown_extra`, czyli wymaganym stanem (potwierdzonym w rzeczywistym teście 31).
- **Test 11 zaktualizowany (za zgodą właściciela, 8.12.2026)** do ostatecznych warunków: oferta przechodzi ścisłą kontrolę zgodności
  (`terms_confirmed`, `cdw_included`, udział maks. 200 EUR), `insurance`/`includedExtras` podają CDW i 200 EUR, bez „full insurance”/„zero excess”,
  `includedExtras` tylko CDW, brak ubezpieczenia w katalogu dodatków i w pozycjach wyceny, cena wyceny = cena oferty (CDW w cenie),
  zamówienie FULL_INSURANCE → `4xx unknown_extra`. Pozostałe asercje (w tym 22, 23, 30, 31) i adapter bez zmian.
  **Nie uruchamiano go ponownie na rzeczywistym API** (polecenie właściciela; odmowę potwierdził rzeczywisty test 31). Sprawdzono go tylko lokalnie,
  **SYMULACJA** (atrapa `fetch`, dane z odpowiedzi API z 8.12): scenariusz zgodny → PASS; FULL_INSURANCE sprzedawane, FULL_INSURANCE w
  `includedExtras`, udział 500 EUR, brak CDW → FAIL (test nie przepuszcza niezgodności). Testy jednostkowe RCZ 65/65 PASS.
- Uwaga (nie blokuje): test 4 raportuje `vat=null` w `/terms`; VAT potwierdzony przez `taxesIncluded=true`.
- Rezerwacje testowe: **T-AKDBPV** i **T-EVVD5S** (`test=true`) – anulowane, odczyt potwierdza `status=cancelled`. Test 29 nie tworzy rezerwacji.
- Łącznie kilkadziesiąt zapytań do API TEST (8 kontrolnych + pełny zestaw + 1 + 2 odczyty statusu), bez 403. Bez Stripe (płatność sprawdzimy przy kontrolowanej rezerwacji LIVE), bez bazy, bez e-maili.

Kod nie wymagał zmian. Etap W gotowy do akceptacji ([`stage-w.md`](stage-w.md)); krok 0 sprawdzony odczytem 8.12.2026: `true, true, false`.

## 7a. Ponowna weryfikacja 8.12.2026 (po informacji Cristiana z 06:15) – ograniczone zapytania kontrolne

13 zapytań do API TEST (ping, terms, extras, locations, offers ×3, quote, jedna rezerwacja testowa, odczyt, anulowanie).
Pełnego zestawu 36 kontroli **nie uruchomiono** – zgodnie z poleceniem właściciela tylko przy poprawnych danych.

| Punkt | Wynik | Dane z API |
|---|---|---|
| CDW, udział maks. 200 EUR | **FAIL (blokada adaptera)** | `insurance` = "CDW included, maximum excess EUR 200" (poprawne), ale `includedExtras` = `[{code:"FULL_INSURANCE", name:"Full Insurance"}]` w ofertach i w `/terms` → `INSURANCE_CLAIMS_ZERO_EXCESS`, `INCLUDED_EXTRA_UNKNOWN`; wszystkie 5 ofert wstrzymane |
| Płatny FULL_INSURANCE usunięty | PASS | `/extras` zwraca tylko BABY_SEAT i CHILD_SEAT (0 EUR) |
| Anulowanie 24 h | PASS | `terms.cancellation.freeUntilHoursBeforePickup=24`; rezerwacja: `cancelUntil` = odbiór − 24 h |
| Natychmiast `confirmed` | PASS | `POST /bookings` → `confirmed` (T-VPXYEX, `test=true`, anulowana od razu, odczyt `cancelled`) |
| Lokalizacje | **FAIL (częściowo)** | godziny: `open24Hours=true` wszędzie (PASS); NICOSIA i FAMAGUSTA (oraz KYRENIA) mają adres i miasto biura w Kyrenii ("Karaoğlanoğlu Cad. 173/C", city "Kyrenia"); ECN `city=null`; `phone`, współrzędne = null; `pickupFee/returnFee=null` (nie 0) |
| Bagażnik | PASS | `car.bags` 1 (economy) / 2 (family); `terms.classes[].bags` |
| Kaucja 0, podatki, dodatkowy kierowca, foteliki | PASS | `deposit=0` (oferta, wycena, rezerwacja, terms); `taxesIncluded=true`; `additionalDriverName="Jan Testowy"`, cena bez zmian; foteliki 0 EUR |

Aktualizacja tego samego dnia: Cristian potwierdził **jedno fizyczne biuro (ALSANCAK)**, pozostałe punkty to dostawa/odbiór auta.
Lokalizacje znormalizowane wyłącznie dla RCZ (nazwy PL/EN, bez adresu biura w punktach dostawy, bez wymyślonych adresów i współrzędnych,
opłaty z API bez zmian) – opis w README, test na prawdziwej odpowiedzi `tests/fixtures/rentacarzone/locations-20261208.json`.
Po normalizacji jedyny brak w lokalizacjach: **telefon biura ALSANCAK**. Nadal blokuje: `includedExtras` „FULL_INSURANCE / Full Insurance”.

**Wyświetlanie miejsc (zatwierdzone 8.12.2026, tylko RCZ):** jedno źródło danych `_shared/rentacarzone-locations.mjs` (lustro w przeglądarce:
`assets/helper/rentacarzoneLocations.js`, test pilnuje identyczności). Wewnętrzne klucze `location_name`, `external_id` i dopasowanie wyszukiwarki bez zmian.
- Wyniki wyszukiwania (`search-api` dodaje `rentacarzone_location` tylko do kart RCZ; `results.html`): etykieta PL/EN, znacznik
  „Biuro wypożyczalni” / „Dostawa samochodu”, informacja o uzgodnieniu miejsca odbioru z partnerem (dostawa), numer kontaktowy z linkiem `tel:`.
  Ogólny komunikat kontaktowy innych partnerów bez zmian.
- Szczegóły rezerwacji (`klient.html`): etykiety PL/EN odbioru/zwrotu w liście, oknie szczegółów i karcie; w oknie szczegółów blok
  „biuro / dostawa + uzgodnienie miejsca + numer”. Rezerwacje innych partnerów pokazują zapisany tekst jak dotąd.
- Voucher: strona 1 – angielska etykieta miejsca (bez nowych wierszy, układ bez zmian), telefon i tel. alarmowy = `+90 533 885 55 33`, gdy
  partner nie ma zapisanego numeru; strona „Ważne informacje” RCZ – pełny opis PL i EN (miejsce odbioru/zwrotu, biuro/dostawa, uzgodnienie miejsca,
  „Kontakt i numer alarmowy Rent a Car Zone”). Numer nigdy nie jest przedstawiany jako numer osobnego biura; numer lokalizacji z API, jeśli się pojawi, ma pierwszeństwo.
- Telefon biura w raporcie braków pokrywa zatwierdzony numer partnera (wartość z API pozostaje `null`) → **brak braków w lokalizacjach**.
- Testy: `tests/backend-hardening/test-rentacarzone-place-display.mjs` (PL/EN, biuro/dostawa, numer, lustro przeglądarki, render PDF strony
  vouchera w granicach strony, izolacja innych partnerów) – w CI `api-compatibility`.
- Regresja (8.12.2026): pierwsza wersja (`f4b29088`) złamała 3 joby CI – funkcje szczegółów rezerwacji wycinane przez testy Arvent nie miały
  pomocnika `rczPlaceName` (ReferenceError). Poprawka `b2cfc06f`: wywołania w `klient.html` z bezpiecznym zapasem (zapisana nazwa).
  Lokalnie pełna lista testów ze wszystkich workflow CI (85 plików + testy RCZ): 736/743 PASS; 7 błędów występuje identycznie na `origin/main`
  (Caravel, SEO, e2e – środowisko lokalne), 0 nowych. Uwaga: lokalnie testy trzeba uruchamiać poza katalogiem domowym
  (`C:\Users\…\package.json` ma `"type": "commonjs"`, co psuje import modułów ES).

Ceny bez zmian (np. ECN 7 dni economy 242.69 EUR). Etap W pozostaje przygotowany (`stage-w.md`), nadal brak sekretu `whsec_`.

## 7. Stan API partnera (pomiar 7.12.2026, API TEST, `tests/rentacarzone-live-test.mjs`)

- PASS: 1–21 (kontrakt, limity, rezerwacje `T-…` tworzone i anulowane – wszystkie 71 rezerwacji testowych potwierdzone jako anulowane),
  24, 25, 28, 29, 30, 32, 35, 36 – m.in. kaucja 0, `taxesIncluded`, bezpłatne foteliki, dodatkowy kierowca działa.
- FAIL (dane partnera, test nie jest łagodzony): 22, 23 (CDW / udział 200 EUR brak w `insurance`/`includedExtras`), 26 (anulowanie 0 h zamiast 24 h),
  27 (`POST /bookings` → `pending`, nie `confirmed`), 31 (FULL_INSURANCE nadal sprzedawane), 33 (puste adres/godziny/telefon lokalizacji),
  34 (`bags=null`).
- Ceny bez zmian. Po ~70 odczytach API zwróciło 403 (ochrona partnera) – testy wykonywać rzadko.
- **Teraz zakaz zapytań do API RCZ** do potwierdzenia Cristiana.

## 8. Testy i wyniki (7.12.2026)

| Test | Polecenie | Wynik |
|---|---|---|
| Jednostkowe RCZ (CI) | `cd tests/backend-hardening && node --experimental-strip-types --test ../rentacarzone.test.mjs ../rentacarzone-controlled-access.test.mjs` | 46 + 7 = 53/53 PASS |
| Zestaw CI „api-compatibility” | jak w `.github/workflows/api-compatibility.yml` | 99 PASS, 1 pominięty (Premtimi, oczekuje na partnera), 0 FAIL |
| Pełny `node --test tests/*.test.mjs` lokalnie | – | 39 FAIL **identycznie jak na `main`/HEAD bez zmian** (Caravel itd. wymagają środowiska CI Node 22 + jsdom); 0 nowych błędów; +8 nowych testów PASS |
| `deno check` zmienionych funkcji | `deno check <funkcja>/index.ts` | liczba błędów identyczna jak na HEAD (istniejące błędy typów w repo; 0 nowych) |
| CI GitHub na PR | – | zielone na poprzednich commitach (9/9); sprawdzić na ostatnim |
| Lokalne płatności (SYMULACJA Stripe + prawdziwe API TEST) | `tests/rentacarzone-local/payment-local.mjs` | ostatnio 20/20 PASS; **nie uruchamiane ponownie** (wymaga zapytań do API RCZ – zakaz) |
| Lokalny webhook | `tests/rentacarzone-local/webhook-local.mjs` | PASS (wcześniej) |

## 9. Środowisko lokalne (opcjonalne, darmowe)

Opis w `README.md` („Lokalne środowisko testowe”): Docker + Supabase CLI (`supabase start`), schemat z `supabase db dump --linked`
(tylko schemat), `tests/rentacarzone-local/seed-local.sql`, host funkcji `tests/rentacarzone-local/function-host.ts` (odmawia startu z adresem
produkcji, kluczem LIVE, kluczem Stripe innym niż `sk_test_`; maskuje sekrety w logach). Pliki z kluczami trzymać poza repo
(`%LOCALAPPDATA%\Ride24-local\…`). Skrypt `tests/rentacarzone-local/stripe-test-setup.ps1` istnieje, ale test Stripe TEST jest odłożony.

## 10. Dokumenty do wykonania (każdy krok produkcyjny = zgoda właściciela)

- [`deployment-plan.md`](deployment-plan.md) – **kolejność końcowego wdrożenia** (12 kroków, merge/Cloudflare, funkcje po jednej, wyłączniki, kontrola regresji).
- [`stage-w.md`](stage-w.md) – etap W: webhook + jedna migracja (gotowy; czeka na `whsec_` i zgodę). Migracja sprawdzona na tymczasowej lokalnej bazie
  (zastosowanie, uprawnienia `f|f|f|t|t`, wycofanie).
- [`production-config-proposal.sql`](production-config-proposal.sql) – część A (prowizja 0 %, środowisko TEST, wiersz poświadczeń bez sekretów;
  sprawdzona lokalnie w transakcji z wycofaniem: zmienia tylko RCZ), część B (LIVE + tryb kontrolowany), część C (certyfikacja).
  Lokalizacje i klasy **nie** przez SQL – panel admin „Test połączenia” → „Synchronizuj” (odrzuci klasy bez CDW/200 EUR).
- [`live-controlled-booking.md`](live-controlled-booking.md) – scenariusz jednej kontrolowanej rezerwacji LIVE (płatność, potwierdzenie, voucher,
  anulowanie, zwrot; kryteria zaliczenia; przerwanie).
- [`README.md`](README.md) – opis techniczny, sekrety, testy, lokalne środowisko.

## 11. Rzeczywiste blokady (do zakończenia integracji)

1. **Partner (Cristian):** CDW + udział maks. 200 EUR w API (`insurance`/`includedExtras`); darmowe anulowanie 24 h; status `confirmed`;
   wycofanie FULL_INSURANCE z oferty dla Ride24; adres/godziny/telefon lokalizacji; `bags`. Bez CDW synchronizacja klas nic nie zapisze.
2. **Sekret webhooka** `whsec_…` od partnera (etap W).
3. **Klucz LIVE** `rcz_live_…` od partnera.
4. **Zgody właściciela:** etap W; SQL część A; merge (Cloudflare); sekrety i wdrożenie 11 funkcji; klucz LIVE + część B; kontrolowana rezerwacja
   (plus uzgodnienie z partnerem); część C; publikacja.
5. Test prawdziwego Stripe – odłożony do kontrolowanej rezerwacji LIVE (decyzja właściciela).

## 12. Czego NIE robić

- `supabase db push`; `supabase functions deploy` bez nazwy; wdrażanie 10 funkcji „niewymaganych” (lista w `deployment-plan.md`).
- Zmiany danych innych partnerów, produkcyjnego Stripe, planu Supabase.
- Wpisywanie kluczy do repo, logów, czatu, frontendu, aplikacji Android; `supabase secrets set NAZWA=wartość` w terminalu.
- Łagodzenie kontroli zgodności (np. traktowanie `deposit:null` jako 0, wyświetlanie CDW bez potwierdzenia API) lub testów.
- Zapytania do API RCZ przed potwierdzeniem Cristiana; masowe testy API.
- Merge PR #231 / publikacja bez zgody.

## 13. Szybki start dla kolejnego asystenta

```powershell
cd "C:\Users\Sowa Krzysztof\Desktop\Ride24-RentACarZone"
git fetch origin
git switch feature/rentacarzone-integration
git status
```
```powershell
cd tests/backend-hardening; node --experimental-strip-types --test ../rentacarzone.test.mjs ../rentacarzone-controlled-access.test.mjs
```
Następnie: przeczytać `deployment-plan.md`, sprawdzić odpowiedź Cristiana, i dopiero po jego potwierdzeniu i zgodzie właściciela
wykonać jedno uruchomienie `tests/rentacarzone-live-test.mjs` (klucz TEST jako zmienna środowiskowa tylko w tej sesji, nigdy w pliku repo).
