# Rent a Car Zone – kolejność końcowego wdrożenia

Status (8.12.2026): **krok 1 (etap W) zakończony pomyślnie; klucz LIVE zapisany jako sekret (krok 8, właściciel);
krok 2 (SQL część A) wykonany 8.12.2026 (HANDOVER 7e); krok 3 (merge PR #231) wykonany 8.12.2026, frontend zweryfikowany (HANDOVER 7f). Następny: kroki 4–5 – czekają na zgodę.** Każdy krok oznaczony **[ZGODA]** wymaga osobnej, wyraźnej zgody właściciela.
Partner pozostaje publicznie wyłączony (`partners.api_enabled=false`) aż do kroku 12.

Stałe zasady (każdy krok):
- **nigdy `supabase db push`** (historia migracji repo/produkcja rozbieżna: 65 / 84 wpisów); SQL tylko w SQL Editor, jako jedna transakcja;
- **nigdy `supabase functions deploy` bez nazwy funkcji** (wdrożyłoby wszystkie funkcje projektu, także innych partnerów);
- sekrety tylko w Dashboard → Edge Functions → Secrets (nie `supabase secrets set NAZWA=wartość` – historia poleceń, lista procesów);
- plan Supabase Free: brak nowych płatnych usług, brak cronów, brak branchy Supabase;
- po każdym kroku produkcyjnym: kontrola innych partnerów (patrz „Kontrola regresji” na końcu).

## Mapa kroków

| # | Krok | Zależy od | Zgoda | Wpływ na klientów |
|---|---|---|---|---|
| 1 | Etap W – migracja webhooka + funkcja `rentacarzone-webhook` ([stage-w.md](stage-w.md)) – **wykonany 8.12.2026, ping partnera PASS** | sekret `whsec_` od Cristiana | **[ZGODA]** | brak (nowe obiekty) |
| 2 | SQL część A ([production-config-proposal.sql](production-config-proposal.sql)): prowizja 0 %, `rentacarzone_environment=test`, wiersz `partner_api_credentials` – **wykonany 8.12.2026, weryfikacja PASS** | – | **[ZGODA]** | brak (partner niepublikowany) |
| 3 | Merge PR #231 do `main` – **wykonany 8.12.2026: merge `1a1631a7`, Cloudflare Pages OK, brak regresji (HANDOVER 7f)** | review, CI zielone | **[ZGODA]** | **Cloudflare Pages publikuje frontend automatycznie** – patrz niżej |
| 4 | Sekret `RENTACARZONE_API_TEST_KEY` (bez `RENTACARZONE_ENABLED`) | 3 | **[ZGODA]** | brak |
| 5 | Wdrożenie 10 pozostałych funkcji RCZ, po jednej – **wykonany 8.12.2026: 10/10 PASS, brak regresji (HANDOVER 7i)** | 3 | **[ZGODA]** | ścieżki innych partnerów bez zmian (testy) |
| 6 | Partner usuwa niezgodności (CDW/udział 200, 24 h, `confirmed`, FULL_INSURANCE, lokalizacje, bagaże) – **wykonane, potwierdzone 8.12.2026 na API TEST** (HANDOVER 7b) | Cristian | – | – |
| 7 | Jedno ręczne sprawdzenie API TEST (`tests/rentacarzone-live-test.mjs`) – **wykonane 8.12.2026: 35/36 PASS na rzeczywistym API (11 był nieaktualny – zaktualizowany, sprawdzony lokalnie), [live-test-20261208.json](live-test-20261208.json)** | 6 + zgoda na zapytania API | **[ZGODA]** | brak |
| 8 | Klucz LIVE: sekret `RENTACARZONE_API_LIVE_KEY` (`rcz_live_…`) od partnera – **zapisany przez właściciela 8.12.2026** (potwierdzenie ręczne w Dashboard) | 6 | **[ZGODA]** | brak |
| 9 | SQL część B (LIVE + `rentacarzone_controlled_live=true`) + sekrety trybu kontrolowanego + `RENTACARZONE_ENABLED=true` + `RENTACARZONE_LIVE_FULFILLMENT_APPROVED=true`; w panelu admin „Test połączenia” + „Synchronizuj” – **przygotowany do akceptacji: [stage-b.md](stage-b.md)** | 5, 8 | **[ZGODA]** | widzi tylko konto właściciela |
| 10 | Jedna kontrolowana rezerwacja LIVE ([live-controlled-booking.md](live-controlled-booking.md)) | 9 + uzgodnienie z partnerem | **[ZGODA]** | tylko konto właściciela, prawdziwa płatność |
| 11 | SQL część C – znacznik certyfikacji (zamyka tryb kontrolowany) | 10 zaliczone | **[ZGODA]** | brak |
| 12 | Publikacja: sekret `RENTACARZONE_LIVE_PUBLIC_SALES=true`, panel admin „Aktywuj” | 11 | **[ZGODA]** | **oferty publiczne** |

Kroki 1 i 2 są niezależne od siebie i od merge; mogą być wykonane wcześniej.

> **Stan 8.12.2026: RCZ aktywny publicznie (etap P, P0–P7 zaliczone); rezerwacja właściciela i certyfikacja – oczekują.**
>
> **Zmiana decyzji właściciela 8.12.2026:** kroki 9–12 zastępuje etap P – [stage-p.md](stage-p.md): publikacja po teście LIVE,
> synchronizacji i weryfikacji ofert, a rzeczywista rezerwacja właściciela jako zwykłego klienta **po** publikacji. Wymaga minimalnej poprawki
> `api-partner-admin` (zachowanie `api_settings` RCZ + zapisana zgoda właściciela jako alternatywa certyfikacji). Certyfikacja (SQL C) dopiero po zaliczonej rezerwacji.

## Szczegóły

### 1. Etap W
Wyłącznie według [stage-w.md](stage-w.md) (sprawdzenie stanu, migracja w SQL Editor w `begin…commit`, weryfikacja uprawnień, sekret,
`supabase functions deploy rentacarzone-webhook --no-verify-jwt --project-ref zwyerdeuvyzgkgwglowr`, test 405/401, ping partnera).
Funkcję można wdrożyć z checkoutu gałęzi przed merge – importuje tylko `_shared/rentacarzone-webhook.mjs`.

### 2. SQL część A
Blok A z [production-config-proposal.sql](production-config-proposal.sql) w SQL Editor. Warunki wstępne w bloku `DO` przerywają
transakcję, jeśli stan jest inny niż odczytany 7.12.2026. Oczekiwany wynik weryfikacji:
`0 | 0 | false | draft | test | https://api.rentacarzone.com/partner/v1 | bearer | {} | 9000 | true`.
Opłata rezerwacyjna Ride24 (globalna marża 2 % od najmu, minus rabat lojalnościowy, płatna online w PLN) **nie zmienia się** –
`partners.commission` nie jest czytane przez żaden kod cenowy (sprawdzone).

**Ponowny odczyt produkcji 8.12.2026 (przed zgodą):** stan identyczny jak 7.12 – `commission=15`, `discount_percent=0`, `api_enabled=false`,
`api_status=draft`, `api_settings={"status":"draft","configured":false}`; `partner_api_credentials`: 1 wiersz, `api_url=null`,
`auth_type=custom_headers`, szablonowe `endpoints`, `timeout_ms=10000`, brak sekretów w bazie; 0 klas, 0 lokalizacji, 0 rezerwacji;
globalna marża 2 %. Wyzwalacze na `partners` (`guard_direct_partner_agreement_mutation` – tylko role anon/authenticated,
`trg_preserve_arvent_api_settings` – tylko Arvent) nie dotyczą tej zmiany; ograniczenia: `api_url` https, `timeout_ms` 1000–30000 – spełnione.
W bazie słowo `commission` występuje tylko jako zmienna lokalna `calculate_booking_price` (marża globalna) i w widoku admin
`v_inactive_partners` (wyświetlanie); w kodzie: `pricing.commission` z wyniku tej funkcji – nie pole partnera.

### 3. Merge do `main` – automatyczne wdrożenie frontendu
- Cloudflare Pages publikuje `main` automatycznie: `assets/helper/bookingExtras.js` i `klient.html` (`?v=20261207-rentacarzone-2`).
- Zmiany UI uruchamiają się wyłącznie dla odpowiedzi z `quote.rentacarzone` (tekst CDW, „bez kaucji”, data urodzenia, bezpłatny
  dodatkowy kierowca, akceptacja zmiany ceny). Do kroku 9 żadna odpowiedź tego nie zawiera, więc frontend jest dla klientów bez zmian.
- Merge **nie** wdraża funkcji Edge ani migracji (w repo nie ma workflow wdrażającego Supabase – sprawdzone 7.12.2026; `partner-local-e2e.yml` uruchamia tylko lokalny stos w CI dla PR;
  workflow w repo to wyłącznie testy).
- Przed merge: `git fetch && git log origin/main..feature/rentacarzone-integration` i `git merge-tree` – gałąź musi łączyć się bez konfliktów
  (7.12.2026: 0 commitów za `main`). Po merge: sprawdzić stronę główną, wyszukiwarkę, panel klienta (ctrl+F5).
- Wycofanie: `git revert -m 1 <merge>` na `main` (Cloudflare publikuje poprzednią wersję).
- **Wykonano 8.12.2026:** `main` przed merge `e818edd45c1c44fc4c1ae96336094537ccdcbc0f`, merge `1a1631a7e2d590b83c734d9f1b016a490fdc97c7`;
  faktycznie opublikowane pliki: `results.html`, `klient.html`, `assets/helper/bookingExtras.js`, `assets/helper/rentacarzoneLocations.js`, CSS panelu klienta.
  Wycofanie: `git revert -m 1 1a1631a7e2d590b83c734d9f1b016a490fdc97c7`. Wyniki weryfikacji: HANDOVER 7f.

### 4. Sekret TEST
`RENTACARZONE_API_TEST_KEY` w Dashboard. **Nie** ustawiać `RENTACARZONE_ENABLED` – bez niego wszystkie ścieżki RCZ zwracają pusto/odmawiają.

### 5. Funkcje Edge (z `main`, po jednej, z nazwą)
Wymagane (10, poza webhookiem z kroku 1), w tej kolejności (najpierw te, które klient nie wywołuje):
```
supabase functions deploy api-partner-admin        --project-ref zwyerdeuvyzgkgwglowr
supabase functions deploy generate-voucher         --project-ref zwyerdeuvyzgkgwglowr
supabase functions deploy api-booking-status-sync  --project-ref zwyerdeuvyzgkgwglowr
supabase functions deploy api-booking-dispatch     --project-ref zwyerdeuvyzgkgwglowr
supabase functions deploy client-cancel-booking    --project-ref zwyerdeuvyzgkgwglowr
supabase functions deploy stripe-webhook           --project-ref zwyerdeuvyzgkgwglowr
supabase functions deploy create_checkout_session  --project-ref zwyerdeuvyzgkgwglowr
supabase functions deploy create-booking-request   --project-ref zwyerdeuvyzgkgwglowr
supabase functions deploy booking-options          --project-ref zwyerdeuvyzgkgwglowr
supabase functions deploy search-api               --project-ref zwyerdeuvyzgkgwglowr
```
Ustawienia `verify_jwt` bierze CLI z `supabase/config.toml` (sprawdzić przed wdrożeniem, że wpisy tych funkcji nie zmieniły się względem
produkcji: Dashboard → funkcja → Details). `stripe-webhook` i `rentacarzone-webhook` muszą mieć `verify_jwt=false`.

**Nie wdrażać** (bundlują zmienione moduły, ale nie obsługują RCZ – 10): `admin-create-partner`, `arvent-admin-confirm`,
`avia-live-quote-audit`, `avia-one-time-catalog-sync`, `caravel-admin`, `caravel-booking-request`, `caravel-production-webhook`,
`premtimi-sandbox-certification`, `renteon-aggregator-demo`, `renteon-demo-booking-acceptance`.


**Gotowość (sprawdzone 8.12.2026, tylko odczyt – HANDOVER 7g):**
- Kod produkcyjny każdej z 10 funkcji (pobrany przez MCP) = `main` sprzed merge (`e818edd4`), plik po pliku. Jedyny wyjątek:
  w 7 funkcjach (`api-booking-status-sync`, `api-booking-dispatch`, `client-cancel-booking`, `stripe-webhook`, `create_checkout_session`,
  `create-booking-request`, `booking-options`) działa starsza wersja `_shared/premtimi-catalog.mjs` (commit `61f01e68`, 1.12.2026).
  `main` ma wersję z 5.12.2026 (`e39f0ad3`, `bc3cc659`: klasy modeli i nazwy lokalizacji Premtimi), której `search-api` używa już na produkcji.
  Wdrożenie z `main` wyrówna więc ścieżkę rezerwacji Premtimi do wyszukiwarki – to zmiana spoza RCZ; po tych 7 funkcjach sprawdzić Premtimi.
- **`verify_jwt` – CLI NIE może brać wartości z `config.toml` dla 5 funkcji** (brak wpisu = domyślnie `true`). Wartości produkcyjne:

| Funkcja | verify_jwt (produkcja) | wpis w config.toml | flaga przy wdrożeniu |
|---|---|---|---|
| api-partner-admin | true | brak | – (domyślnie true) |
| generate-voucher | false | false | `--no-verify-jwt` |
| api-booking-status-sync | **false** (cron co 5 min) | **brak** | **`--no-verify-jwt` (obowiązkowo)** |
| api-booking-dispatch | **false** | **brak** | **`--no-verify-jwt` (obowiązkowo)** |
| client-cancel-booking | true | brak | – |
| stripe-webhook | false | false | `--no-verify-jwt` |
| create_checkout_session | false | false | `--no-verify-jwt` |
| create-booking-request | true | brak | – |
| booking-options | true | true | – |
| search-api | false | false | `--no-verify-jwt` |

- Bez sekretu `RENTACARZONE_ENABLED` nowy kod RCZ w tych funkcjach jest nieaktywny (puste wyniki / odmowa dla RCZ).
- Wdrażać z czystej kopii `main` (`git worktree add C:24-deploy-main 1a1631a7e2d590b83c734d9f1b016a490fdc97c7`), przez CLI zalogowane
  w terminalu właściciela, z `--use-api` (bez Dockera), np.:
  `supabase functions deploy api-booking-status-sync --project-ref zwyerdeuvyzgkgwglowr --no-verify-jwt --use-api`.
  MCP nie nadaje się do tych funkcji (30–42 pliki, do 600 KB na funkcję).

**Rozwiązanie Premtimi i rollback (8.12.2026, HANDOVER 7h) – obowiązuje zamiast wdrażania „z czystego `main`”:**
- wdrażane drzewo = `main` po merge + każdy plik niezmieniony przez merge nadpisany bajtami z produkcji tej funkcji – katalog Premtimi zostaje dokładnie taki jak dziś
  (7 funkcji: wersja 1.12; `search-api`, `api-partner-admin`, `generate-voucher`: wersja 5.12); zmieniają się wyłącznie pliki RCZ z PR #231;
- kopie produkcji (kod + verify_jwt + import_map + SHA-256 plików) i drzewa wycofania leżą poza repozytorium:
  `DesktopRide24-RCZ-deploy` (RUNBOOK.md); wycofanie przywraca faktyczny kod produkcji, nie commit;
- polecenie: `supabase functions deploy <f> --project-ref zwyerdeuvyzgkgwglowr --workdir <stage><f> --use-api [--no-verify-jwt]`;
- po każdej funkcji `node verify-deployed.cjs <f> stage` (pobranie z produkcji przez CLI i porównanie plik po pliku).

**Kontrola po każdej funkcji (zanim wdroży się następną):**
1. lista funkcji (MCP): wersja +1, `ACTIVE`, `verify_jwt` jak w tabeli;
2. `OPTIONS` z `Origin: https://ride24.pl` – kod jak w stanie bazowym (wszystkie 200, `stripe-webhook` 400);
3. logi funkcji (Dashboard / MCP `get_logs`) – brak nowych 5xx i błędów startu (boot error);
4. dodatkowo wg funkcji:
   - `api-booking-status-sync`: następne uruchomienie crona `ride24-api-booking-status-sync` – `succeeded`, odpowiedź HTTP 200 (stan bazowy: 24/24, 104× 200 w 2 h);
   - `booking-options`, `create-booking-request`, `create_checkout_session`: na ride24.pl wybór oferty Arvent i Premtimi aż do strony płatności, **bez płacenia**;
   - `search-api`: wyszukiwanie dla 6 lokalizacji z HANDOVER 7f (Antalya 20, Prisztina 14, Heraklion 8, Larnaka 18, Pula 20, Pafos/Kutaisi) – liczby ofert bez spadku, brak RCZ;
   - `stripe-webhook`, `client-cancel-booking`, `api-booking-dispatch`, `generate-voucher`, `api-partner-admin`: tylko punkty 1–3 (bez prawdziwych zdarzeń);
5. RCZ: `partners.api_enabled=false`, brak ofert RCZ.
W razie regresji: zatrzymać, ponownie wdrożyć tę funkcję z `e818edd4` (osobna kopia robocza), z tą samą flagą `verify_jwt`.

Wycofanie funkcji: ponowne wdrożenie tej samej funkcji z commitu `main` sprzed merge (`git checkout <commit> -- supabase/functions` w osobnym
katalogu roboczym) – wersje poprzednie są też widoczne w Dashboard.

### 6–7. Partner i jedno sprawdzenie API
Po potwierdzeniu Cristiana: jedno uruchomienie `tests/rentacarzone-live-test.mjs` (tworzy i anuluje rezerwacje `T-…`). Wszystkie kontrole
22–36 muszą przejść; testy nie są łagodzone. Do tego czasu **zakaz zapytań do API RCZ**.

### 8–9. LIVE w trybie kontrolowanym
Sekrety (Dashboard): `RENTACARZONE_API_LIVE_KEY`, `RENTACARZONE_ENABLED=true`, `RENTACARZONE_LIVE_FULFILLMENT_APPROVED=true`,
`RENTACARZONE_CONTROLLED_ACCESS_ENABLED=true`, `RENTACARZONE_CONTROLLED_USER_ID=<id konta właściciela, rola admin>`.
**Nie** ustawiać `RENTACARZONE_LIVE_PUBLIC_SALES`. Stripe produkcyjny (`sk_live_`) już istnieje – bez zmian.
Potem SQL część B, panel admin → Rent a Car Zone → „Test połączenia” → „Synchronizuj” (lokalizacje i klasy LIVE; synchronizacja odrzuca
klasy bez potwierdzonego CDW / udziału maks. 200 EUR).
Kontrola: zalogowany jako inny użytkownik i anonimowo – brak ofert RCZ; jako właściciel – oferty RCZ widoczne.

### 10. Kontrolowana rezerwacja – [live-controlled-booking.md](live-controlled-booking.md)

### 11–12. Certyfikacja i publikacja
SQL część C (ustawia `rentacarzone_certified=true` i zamyka tryb kontrolowany). Następnie sekret `RENTACARZONE_LIVE_PUBLIC_SALES=true`,
usunięcie `RENTACARZONE_CONTROLLED_ACCESS_ENABLED`/`RENTACARZONE_CONTROLLED_USER_ID`, panel admin → „Aktywuj”. Bramka aktywacji odmawia,
jeśli brakuje: środowiska LIVE, certyfikacji, `RENTACARZONE_ENABLED`, `RENTACARZONE_LIVE_FULFILLMENT_APPROVED`,
`RENTACARZONE_LIVE_PUBLIC_SALES` lub Stripe `sk_live_`.

## Wyłączniki (natychmiast, tylko RCZ)
- usunięcie sekretu `RENTACARZONE_ENABLED` → brak wyszukiwania, wycen, rezerwacji i płatności RCZ (odczyt/anulowanie trwających rezerwacji nadal działa);
- `update partners set api_enabled=false where id='7fe075ea-60b1-44af-8f83-a18cd269e445'` → koniec sprzedaży publicznej;
- `api_settings.rentacarzone_controlled_live=false` lub usunięcie `RENTACARZONE_CONTROLLED_ACCESS_ENABLED` → koniec trybu kontrolowanego.

## Kontrola regresji po każdym kroku produkcyjnym
- wyszukiwanie publiczne na ride24.pl dla lokalizacji innych partnerów (Premtimi/Prisztina, Arvent, KayFleet, Caravel, Renteon, partnerzy lokalni) – oferty jak przed krokiem;
- `booking-options` dla jednej oferty innego partnera API (bez rezerwacji);
- Dashboard → Edge Functions → Logs: brak nowych błędów 5xx;
- `select count(*) from bookings where created_at > now() - interval '1 hour'` – ruch rezerwacji bez spadku;
- CI na `main` zielone.
