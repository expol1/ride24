# Etap P – publikacja Rent a Car Zone przed rezerwacją kontrolną (decyzja właściciela 8.12.2026)

> **Stan 8.12.2026: P0–P7 wykonane, RCZ aktywny publicznie; P8 (rezerwacja właściciela) oczekuje. Wyniki: HANDOVER.md 7j.**

## Zgoda właściciela (zapis odrębny)

8.12.2026 właściciel Ride24 zmienił kolejność uruchomienia: **zamiast trybu kontrolowanego tylko dla administratora (etap B / kroki 9–11)
partner zostaje opublikowany produkcyjnie, a rzeczywistą rezerwację (płatność Stripe, potwierdzenie, voucher, anulowanie, zwrot) właściciel
wykona sam jako zwykły klient po publicznej aktywacji.** Zgoda obejmuje: konfigurację LIVE, sekrety aktywacyjne, test połączenia LIVE,
synchronizację wszystkich lokalizacji i klas, weryfikację ofert i warunków, publiczną aktywację po zaliczeniu kontroli, sprawdzenie ofert
bez logowania i jako zwykły klient. Przy problemie z cenami, rezerwacjami, płatnościami lub warunkami – natychmiastowe wyłączenie sprzedaży wyłącznie RCZ.

W bazie zgoda jest zapisywana jako `api_settings.rentacarzone_publication_consent` (`scope=publish_before_controlled_booking`,
`decided_by=owner`, `decided_at`, `controlled_booking=pending`). **Rezerwacja kontrolna NIE jest oznaczona jako zaliczona:**
`rentacarzone_certified` pozostaje nieustawione do czasu wykonania i sprawdzenia rezerwacji właściciela (wtedy SQL część C).

## Blokada wykryta przed wykonaniem (8.12.2026) i minimalna poprawka

`api-partner-admin` (wersja produkcyjna 62 = `main`) przy „Test połączenia”, „Synchronizuj”, błędzie, „Aktywuj” i „Wyłącz” zastępuje
`partners.api_settings` wartością `{configured, status}` dla każdego partnera poza Premtimi. Dla RCZ kasuje to `rentacarzone_environment=live`
(powrót do TEST: synchronizacja pobrałaby katalog TEST, a oferty na produkcji byłyby niewidoczne – stan bezpieczny, ale uniemożliwia LIVE)
oraz każdą zapisaną decyzję właściciela. Bramka aktywacji wymaga `rentacarzone_certified=true`, czyli zaliczonej rezerwacji kontrolnej.

Poprawka (gałąź `fix/rcz-admin-settings-publication`, commit `363d8721`, tylko `api-partner-admin/index.ts` + testy):
1. RCZ zachowuje `api_settings` tak jak Premtimi (5 miejsc; zachowanie Premtimi i pozostałych partnerów bez zmian);
2. bramka aktywacji RCZ: `certified || ownerConsent` – wszystkie pozostałe warunki bez zmian (LIVE, `RENTACARZONE_ENABLED`,
   `RENTACARZONE_LIVE_FULFILLMENT_APPROVED`, `RENTACARZONE_LIVE_PUBLIC_SALES`, Stripe `sk_live_`, udany test, synchronizacja, zgodność cen);
   kod nigdy nie zapisuje `rentacarzone_certified`.
Testy: RCZ 56/56 (+2 nowe), Premtimi 18/18, Caravel 5/5, backend-hardening dotyczące `api-partner-admin` 5/5 (jak na `main`); `deno check` bez nowych błędów.
Wdrożenie: tylko `api-partner-admin` (62 → 63, `verify_jwt=true`) z zestawu `stage-20261208` + poprawiony plik; rollback: `stage-20261208/api-partner-admin` (62).

## Kolejność (po akceptacji poprawki)

| # | Działanie | Kto | Efekt publiczny |
|---|---|---|---|
| P0 | PR poprawki → CI → merge → wdrożenie `api-partner-admin` + kontrola (kod, OPTIONS, logi, panel innych partnerów) | asystent | brak |
| P1 | Pomiar bazowy innych partnerów (wyszukiwanie 7 lokalizacji, `booking-options` Arvent/Premtimi, logi, cron) | asystent | brak |
| P2 | SQL: `rentacarzone_environment=live` + `rentacarzone_publication_consent` (warunek `api_enabled=false`) | asystent (MCP SQL) | brak |
| P3 | Sekrety: `RENTACARZONE_ENABLED=true`, `RENTACARZONE_LIVE_FULFILLMENT_APPROVED=true` | właściciel (Dashboard) | brak (`api_enabled=false`) |
| P4 | Panel admin → RCZ → „Test połączenia” (ping LIVE: partner `ride24`, tryb `live`) → „Synchronizuj” | asystent w panelu właściciela | brak |
| P5 | Weryfikacja przed publikacją: lokalizacje i klasy w bazie, raport odrzuconych klas, oferty i ceny LIVE, CDW/udział 200 EUR, kaucja 0, dodatkowy kierowca, foteliki, anulowanie 24 h (podgląd dla właściciela: tymczasowo `RENTACARZONE_CONTROLLED_ACCESS_ENABLED=true` + `RENTACARZONE_CONTROLLED_USER_ID` + `rentacarzone_controlled_live=true`, usuwane po P6) | asystent | brak |
| P6 | Sekret `RENTACARZONE_LIVE_PUBLIC_SALES=true` → panel admin „Aktywuj” | właściciel / asystent | **oferty publiczne** |
| P7 | Kontrola: anonimowo i jako zwykły klient oferty RCZ widoczne z poprawnymi warunkami; inni partnerzy jak w P1; logi bez 5xx | asystent | – |
| P8 | Rezerwacja właściciela jako zwykłego klienta (płatność, potwierdzenie, voucher, anulowanie, zwrot); po zaliczeniu SQL część C | właściciel | – |

Bez zmian w Stripe, bez ponownych wdrożeń innych funkcji, bez `supabase db push`, bez pollingu (synchronizacja ręczna, webhook partnera,
istniejący cron 5 min). Koszt: 0 (plan Free).

## Wyłącznik sprzedaży wyłącznie RCZ (natychmiast)

1. Panel admin → RCZ → „Wyłącz” lub SQL `update public.partners set api_enabled=false where id='7fe075ea-60b1-44af-8f83-a18cd269e445';`
2. Usunięcie sekretu `RENTACARZONE_ENABLED` (zamyka wyszukiwanie, wyceny, rezerwacje i płatności RCZ; odczyt/anulowanie trwających działa).
3. Pełny powrót: usunięcie `RENTACARZONE_LIVE_PUBLIC_SALES`, `RENTACARZONE_LIVE_FULFILLMENT_APPROVED`; SQL `rentacarzone_environment=test`.
Inni partnerzy nie są dotknięci żadnym z tych kroków.
