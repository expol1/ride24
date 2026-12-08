# Etap W – webhook Rent a Car Zone (do osobnej akceptacji właściciela)

Status: **ZAKOŃCZONY POMYŚLNIE 8.12.2026 (zatwierdzone przez właściciela).** Krok 6: rzeczywisty ping partnera odebrany i zapisany
(`delivery_id 26e7f31ebdd24b3da9fb5bc13bb87261`, `disposition=ping`, 10:22:38 UTC; HANDOVER 7d).
Przebieg: krok 1 (migracja) i 3 (sekret, wprowadzony przez właściciela) wykonane 8.12.2026, weryfikacja kroku 2 PASS (HANDOVER 7c);
krok 4 (wdrożenie funkcji) wykonany 8.12.2026 za zgodą; krok 5 PASS po poprawieniu sekretu: GET 405, POST bez podpisu /
błędny podpis / nieaktualny timestamp / zły format → 401, brak zapisów (HANDOVER 7d); krok 6 PASS. Wcześniej: przygotowany do akceptacji (8.12.2026: API TEST partnera spełnia warunki – HANDOVER 7b; krok 0 sprawdzony odczytem
na produkcji: `true, true, false`). Wymaga: (1) sekretu `whsec_…` od Rent a Car Zone przekazanego bezpiecznym kanałem,
(2) osobnej, wyraźnej zgody właściciela na każdy krok oznaczony **[PRODUKCJA]**.

## Gotowość (sprawdzone 8.12.2026, bez zmian na produkcji)

| Warunek | Stan |
|---|---|
| Krok 0 na produkcji (odczyt) | `true, true, false` – schemat i funkcja nie istnieją, partner wyłączony |
| Plik migracji | blob `76fe7b62af08378eff48015a43b77b58e19ba391` – zgodny z opisem poniżej |
| Funkcja `rentacarzone-webhook` | `deno check` bez błędów; importuje tylko `supabase-js` i `_shared/rentacarzone-webhook.mjs` |
| Testy webhooka | w `tests/rentacarzone.test.mjs` (CI) – PASS; lokalnie 15/15 (7.12.2026) |
| API TEST partnera | warunki spełnione (HANDOVER 7b) |
| Sekret `whsec_` | **brak – jedyny brakujący element** |

Po otrzymaniu sekretu: kroki 0–6 poniżej, w tej kolejności, każdy krok **[PRODUKCJA]** po osobnej zgodzie właściciela.
Sekret wprowadza właściciel w Dashboard (krok 3) – nie trafia do czatu, repozytorium ani logów.

## Zakres – wyłącznie

| Element | Co | Czego NIE obejmuje |
|---|---|---|
| Migracja | jeden plik `supabase/migrations/20261207120000_rentacarzone_webhook_inbox.sql` (blob Git `76fe7b62af08378eff48015a43b77b58e19ba391`): schemat `rentacarzone`, tabele `delivery` i `booking_state`, funkcja `public.rentacarzone_record_webhook` | żadna inna migracja; **zakaz `supabase db push`** (rozbieżna historia: 65/84 wpisów) |
| Funkcja | `rentacarzone-webhook` (importuje tylko `supabase-js` i `_shared/rentacarzone-webhook.mjs`) | żadna inna funkcja Edge; pozostałe 10 funkcji RCZ czekają na osobną decyzję |
| Sekret | `RENTACARZONE_WEBHOOK_SECRET` | `RENTACARZONE_ENABLED`, klucze API, Stripe – bez zmian |

Bez wpływu na: innych partnerów, produkcyjny Stripe, frontend (bez merge), dane partnera (`api_enabled=false`, prowizja i warunki bez zmian),
plan Supabase Free (kilka wywołań dziennie; tabela przyjmuje tylko podpisane zdarzenia).

## Bezpieczeństwo (zweryfikowane testami)

- **HMAC przed czymkolwiek:** body czytane jako surowe bajty (≤ 64 KB, limit sprawdzany w trakcie odczytu), podpis
  `sha256=hex(HMAC-SHA256(whsec, "{X-Rcz-Timestamp}.{surowe body}"))` weryfikowany stałoczasowo (`crypto.subtle.verify`) **zanim**
  JSON zostanie sparsowany i zanim powstanie klient bazy. Test: `webhook: HMAC on the raw body is verified before any JSON parsing…`
  (`tests/rentacarzone.test.mjs`) liczy wywołania `JSON.parse` i sprawdza kolejność w kodzie funkcji.
- **Fail closed:** brak/nieprawidłowy sekret → 503; brak nagłówków / zły podpis / znacznik czasu poza ±5 min → 401; nic nie jest zapisywane.
- **Replay:** okno ±5 min + `X-Rcz-Delivery` = `id` zdarzenia = klucz główny `rentacarzone.delivery` (powtórka → `duplicate`, bez skutków).
  Starsze zdarzenie nie nadpisuje nowszego; sprzeczny stan końcowy → `verify` (dispatcher czyta `GET /bookings/{nr}`).
- **Uprawnienia:** RLS na obu tabelach; `revoke all` dla `public/anon/authenticated`; tylko `service_role`. Funkcja `security invoker`,
  `search_path=''`. Bez surowego payloadu, danych kierowcy i sekretów w bazie; logi tylko kody błędów.
- **Izolacja partnera:** tylko referencje `R24-RCZ[T]-<uuid>` i rezerwacje partnera `7fe075ea-60b1-44af-8f83-a18cd269e445`; obce → 200 bez zmian.
- **Limity / koszty:** odrzucenie niepodpisanych żądań przed bazą (brak licznika w bazie – każdy wiersz licznika obciążałby plan Free
  bardziej niż odrzucenie). Wywołanie przepływu płatności tylko dla istniejących rezerwacji RCZ (dziś 0).

## Kroki

0. **Sprawdzenie stanu (tylko odczyt, SQL Editor):**
   ```sql
   select to_regnamespace('rentacarzone') is null as no_schema,
          to_regprocedure('public.rentacarzone_record_webhook(text,text,text,text,text,text,text,timestamptz)') is null as no_function,
          (select api_enabled from public.partners where id='7fe075ea-60b1-44af-8f83-a18cd269e445') as rcz_api_enabled;
   ```
   Oczekiwane: `true, true, false`. Inny wynik = stop.

1. **[PRODUKCJA] Migracja – Supabase Dashboard → SQL Editor** (nie CLI). Wkleić w jednym wykonaniu:
   `begin;` + pełna treść pliku z gałęzi `feature/rentacarzone-integration` + `commit;`. Błąd = automatyczny rollback całości.
   Opcjonalnie, w tej samej transakcji przed `commit;`, wpis do historii (tylko ta jedna wersja):
   `insert into supabase_migrations.schema_migrations(version, name) values ('20261207120000','rentacarzone_webhook_inbox') on conflict do nothing;`

2. **Weryfikacja (tylko odczyt):**
   ```sql
   select has_table_privilege('anon','rentacarzone.delivery','select') as anon_read,          -- false
          has_table_privilege('authenticated','rentacarzone.delivery','insert') as auth_ins, -- false
          has_function_privilege('anon','public.rentacarzone_record_webhook(text,text,text,text,text,text,text,timestamptz)','execute') as anon_exec, -- false
          (select relrowsecurity from pg_class where oid='rentacarzone.delivery'::regclass) as rls_delivery,         -- true
          (select relrowsecurity from pg_class where oid='rentacarzone.booking_state'::regclass) as rls_state;      -- true
   ```

3. **[PRODUKCJA] Sekret – Dashboard → Edge Functions → Secrets** → `RENTACARZONE_WEBHOOK_SECRET` = `whsec_…` od partnera.
   Nie przez `supabase secrets set NAZWA=wartość` (wartość trafiłaby do historii poleceń i listy procesów).

4. **[PRODUKCJA] Wdrożenie jednej funkcji** z checkoutu gałęzi:
   `supabase functions deploy rentacarzone-webhook --no-verify-jwt --project-ref zwyerdeuvyzgkgwglowr`
   (zawsze z nazwą funkcji – `functions deploy` bez nazwy wdrożyłby wszystkie funkcje).

5. **Test bez partnera** (nic nie zapisuje):
   `GET …/functions/v1/rentacarzone-webhook` → 405; `POST` bez nagłówków → 401; `POST` z nagłówkami i złym podpisem → 401;
   `select count(*) from rentacarzone.delivery` → 0.

6. **Partner:** rejestruje `https://zwyerdeuvyzgkgwglowr.supabase.co/functions/v1/rentacarzone-webhook` i wysyła `ping`.
   `select delivery_id, disposition, received_at from rentacarzone.delivery order by received_at desc limit 5;` → `ping`.

## Wycofanie (każdy krok niezależnie)

- Funkcja: `supabase functions delete rentacarzone-webhook --project-ref zwyerdeuvyzgkgwglowr` (partner dostaje 404, nic się nie zapisuje).
- Sekret: usunięcie w Dashboard → Edge Functions → Secrets (funkcja odpowiada 503).
- Baza (SQL Editor):
  ```sql
  begin;
  drop function if exists public.rentacarzone_record_webhook(text,text,text,text,text,text,text,timestamptz);
  drop schema if exists rentacarzone cascade;
  delete from supabase_migrations.schema_migrations where version = '20261207120000';
  commit;
  ```
