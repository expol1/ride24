# Etap B – kontrolowany LIVE Rent a Car Zone (krok 9) – do akceptacji właściciela

> **ZASTĄPIONY 8.12.2026 decyzją właściciela – patrz [stage-p.md](stage-p.md) (publikacja przed rezerwacją kontrolną).** Dokument zachowany jako opis trybu kontrolowanego.

Stan na 8.12.2026: **przygotowany, nic nie wykonano.** Partner nieaktywowany, `RENTACARZONE_ENABLED` nieustawiony,
`api_enabled=false`, `rentacarzone_environment=test`, `rentacarzone_controlled_live` nieustawione, 0 lokalizacji RCZ.

Cel: oferty RCZ z API **LIVE** widzi i może wycenić **wyłącznie konto właściciela** (jedyne konto `role=admin`).
Dla wszystkich innych (anonimowi, klienci, inni partnerzy) nic się nie zmienia. Etap B **nie** obejmuje rezerwacji ani płatności
(to krok 10 – [live-controlled-booking.md](live-controlled-booking.md), osobna zgoda).

## Dlaczego to jest izolowane

Dostęp kontrolowany (`_shared/rentacarzone-controlled-access.mjs`) wymaga jednocześnie: `RENTACARZONE_ENABLED=true`,
`RENTACARZONE_CONTROLLED_ACCESS_ENABLED=true`, `RENTACARZONE_CONTROLLED_USER_ID` = zweryfikowany identyfikator zalogowanego użytkownika,
`profiles.role='admin'`, `api_settings.rentacarzone_controlled_live=true`, partner aktywny z `api_enabled=false` i środowisko **LIVE**.
Brak dowolnego warunku → odmowa. Sprzedaż publiczna wymaga dodatkowo `api_enabled=true`, certyfikacji i `RENTACARZONE_LIVE_PUBLIC_SALES`
– żadnego z nich nie ustawiamy. `search-api` dla zwykłych zapytań filtruje `partners.api_enabled=true`, więc zsynchronizowane lokalizacje
i klasy RCZ pozostają niewidoczne publicznie. Sekrety `RENTACARZONE_*` czytają wyłącznie ścieżki RCZ – kod innych partnerów ich nie używa.

## Warunki wstępne

| # | Warunek | Stan |
|---|---|---|
| B-P1 | Krok 5 (10 funkcji) wdrożony, brak regresji | **spełniony** (HANDOVER 7i) |
| B-P2 | Sekrety `RENTACARZONE_API_LIVE_KEY`, `RENTACARZONE_WEBHOOK_SECRET` | **spełniony** (potwierdzenie ręczne) |
| B-P3 | Cristian wie, że Ride24 wykona z klucza LIVE „Test połączenia” i „Synchronizuj” (tylko odczyt: lokalizacje, klasy, ceny) | do potwierdzenia przez właściciela |
| B-P4 | Identyfikator konta właściciela (Dashboard → Authentication → Users; to samo konto co jedyny `admin`) | do wpisania jako sekret |
| B-P5 | Profil właściciela kompletny (data prawa jazdy, wiek ≥ 25) | **brak daty prawa jazdy** – nie blokuje etapu B, **blokuje krok 10** |

## Kolejność (każdy punkt natychmiast odwracalny; wyłącznik główny włączany na końcu)

| # | Działanie | Kto | Efekt dla klientów |
|---|---|---|---|
| B1 | Pomiar bazowy: wyszukiwanie 7 lokalizacji innych partnerów, `booking-options` Arvent/Premtimi, logi 5xx, cron | asystent | brak |
| B2 | SQL część B z [production-config-proposal.sql](production-config-proposal.sql) (`environment=live`, `controlled_live=true`; warunek `api_enabled=false`) + weryfikacja `select` | asystent (MCP SQL, bez `db push`) | brak – wyłącznik główny jeszcze nieustawiony |
| B3 | Sekrety w Dashboard: `RENTACARZONE_CONTROLLED_ACCESS_ENABLED=true`, `RENTACARZONE_CONTROLLED_USER_ID=<id właściciela>`, `RENTACARZONE_LIVE_FULFILLMENT_APPROVED=true` | właściciel | brak |
| B4 | Sekret `RENTACARZONE_ENABLED=true` (wyłącznik główny) | właściciel | brak publicznie; tryb kontrolowany aktywny |
| B5 | Panel admin → Rent a Car Zone → „Test połączenia”, potem „Synchronizuj” (lokalizacje i klasy LIVE; synchronizacja odrzuca klasy bez CDW / udziału maks. 200 EUR) | właściciel lub asystent w panelu właściciela | brak publicznie |
| B6 | Kontrola izolacji (niżej) + regresja innych partnerów (jak B1) + logi | asystent | – |
| B7 | Aktualizacja HANDOVER.md, raport; **stop przed krokiem 10** | asystent | – |

**Nie ustawiać:** `RENTACARZONE_LIVE_PUBLIC_SALES`, `api_enabled=true`, `rentacarzone_certified`. Bez zmian w Stripe, bez rezerwacji i płatności,
bez ponownego wdrażania funkcji (sekrety działają bez redeploy), zakaz `supabase db push`. Koszt: 0 (sekrety i SQL w planie Free).

## Kontrola izolacji (kryteria zaliczenia)

1. Anonimowo: wyszukiwanie w lokalizacji RCZ (Ercan / Girne / Lefkoşa) – **0 ofert RCZ**; wyszukiwania innych partnerów jak w B1.
2. Właściciel zalogowany: oferty RCZ widoczne; opis ubezpieczenia dokładnie: „CDW w cenie – udział własny maks. 200 EUR dla szkód objętych ochroną.”;
   kaucja 0, płatność przy odbiorze, min. 3 dni, kierowca 25+, bezpłatne anulowanie do 24 h, brak wjazdu na południe.
3. `booking-options` RCZ dla właściciela zwraca wycenę LIVE (zapytanie wyceny, nie rezerwacja); dla innego konta – odmowa
   (inne konto tylko jeśli właściciel je wskaże; asystent nie tworzy kont – w przeciwnym razie potwierdzają to testy jednostkowe trybu kontrolowanego).
4. Logi: brak nowych 5xx; cron status-sync `succeeded`; liczba rezerwacji bez zmian.
5. Baza: `api_enabled=false`, brak `rentacarzone_certified`.

Niespełnienie któregokolwiek kryterium → natychmiast wyłączniki poniżej i raport.

## Wyłączniki i rollback (tylko RCZ, bez redeploy)

1. Usunięcie sekretu `RENTACARZONE_ENABLED` (Dashboard) → natychmiast brak wyszukiwania, wycen, rezerwacji i płatności RCZ.
2. SQL: `update public.partners set api_settings = api_settings || '{"rentacarzone_environment":"test","rentacarzone_controlled_live":false}'::jsonb where id='7fe075ea-60b1-44af-8f83-a18cd269e445';`
3. Usunięcie `RENTACARZONE_CONTROLLED_ACCESS_ENABLED`, `RENTACARZONE_CONTROLLED_USER_ID`, `RENTACARZONE_LIVE_FULFILLMENT_APPROVED`.
4. Zsynchronizowane lokalizacje/klasy RCZ zostają nieaktywne (`api_enabled=false`) – nie trzeba ich usuwać.
5. Funkcje Edge: niezmienione w etapie B; pełny rollback kroku 5 nadal dostępny (`Desktop/Ride24-RCZ-deploy`, RUNBOOK.md).

## Po etapie B (osobne zgody)

Krok 10 – jedna kontrolowana rezerwacja LIVE (warunki P1–P8, w tym uzgodnienie terminu z Cristianem i uzupełniony profil właściciela),
krok 11 – certyfikacja (SQL C), krok 12 – publikacja.
