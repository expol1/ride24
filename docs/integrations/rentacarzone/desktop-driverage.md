# RCZ driverAge – test TEST i wdrożenie z Claude Desktop (PR #239)

**WYKONANE 9.12.2026 – patrz HANDOVER 7m.** Plik migracji: `20261209071409_drop_profiles_drivers_birth_date.sql`.

Stan wyjściowy: PR #239 `fix/rcz-driver-age-no-dob` (draft, CI 7/7). Produkcja bez zmian. Szczegóły: HANDOVER 7m.

## 1. Test API TEST (ręcznie, PowerShell, w klonie repozytorium)

```powershell
git fetch origin; git checkout fix/rcz-driver-age-no-dob; git pull
$env:RENTACARZONE_API_TEST_KEY = (Get-Content "<plik z kluczem TEST poza repo>").Trim()
node tests/rentacarzone-driverage-test.mjs
Remove-Item Env:RENTACARZONE_API_TEST_KEY
```

Wynik musi kończyć się `12/12 PASS`. Skrypt sam sprawdza `GET /ping` (mode=test), tworzy wyłącznie rezerwacje `T-…` z `test=true`
i anuluje wszystkie. Klucz nie jest wypisywany. Przy FAIL – stop, bez wdrożeń.

## 2. Polecenie dla Claude Desktop (wkleić po zaliczonym teście, razem z wynikiem JSON)

> Kontynuuj integrację RCZ według `docs/integrations/rentacarzone/desktop-driverage.md` i HANDOVER 7m. Test driverAge: 12/12 PASS (wynik poniżej).
> Wykonaj kroki 3–7. Tylko 6 funkcji, pojedynczo, rollback przy regresji. Nie twórz rezerwacji, płatności ani anulowań LIVE.
> Supabase Free Tier, zero kosztów, `verify_jwt` bez zmian, katalog Premtimi z produkcji, zakaz `supabase db push`, sekretów nie wypisuj.

## 3. Kopie produkcji (w `Desktop\Ride24-RCZ-deploy`)

Przed kopią sprawdzić aktualne wersje (`supabase functions list --project-ref zwyerdeuvyzgkgwglowr`); jeśli inne niż poniżej – użyć aktualnych.

| Funkcja | Wersja | verify_jwt |
|---|---|---|
| stripe-webhook | 134 | false |
| api-booking-dispatch | 80 | false |
| api-booking-status-sync | 72 | false |
| create_checkout_session | 142 | false |
| create-booking-request | 79 | true |
| booking-options | 57 | true |

```powershell
$P="zwyerdeuvyzgkgwglowr"; $B="backup-prod-age-20261208"
supabase functions download <fn> --project-ref $P --workdir "$B\<fn>-v<wersja>"
```

## 4. Stage (z katalogu repozytorium, gałąź PR #239)

```powershell
node tools/rcz-deploy/stage-age.cjs "<Deploy>\$B\<fn>-v<wersja>" "<Deploy>\stage-age-20261208\<fn>"
```

Kopia produkcji + wyłącznie pliki z PR; `MANIFEST.sha256`. Gdy skrypt zgłasza STOP (produkcja różni się od `main`) – nie wdrażać tej funkcji.

## 5. Wdrożenie pojedynczo, w tej kolejności

```powershell
supabase functions deploy <fn> --project-ref $P --workdir "<Deploy>\stage-age-20261208\<fn>" --use-api --no-verify-jwt   # 4 pierwsze
supabase functions deploy <fn> --project-ref $P --workdir "<Deploy>\stage-age-20261208\<fn>" --use-api                   # create-booking-request, booking-options
```

Po każdej: wersja +1, ACTIVE, `verify_jwt` jak w tabeli, OPTIONS 200 (dla funkcji z JWT: POST bez logowania 401), logi bez 5xx.
Po wszystkich: regresja wyszukiwania `node reg-search.cjs` (Caravel, Fast, RCZ, Arvent, Renteon, Premtimi – liczby ofert jak przed
wdrożeniem, 0 błędów). Regresja lub błąd → rollback tej funkcji z kopii (te same flagi JWT) i stop.

## 6. Frontend

Oznaczyć PR #239 jako gotowy i scalić (Cloudflare Pages publikuje `klient.html`, `bookingExtras.js`, usuwa `driver-birth-date.js`).
Sprawdzić, że opublikowane pliki = `main` (SHA-256) i że profil oraz kierowcy nie mają pola daty urodzenia.

## 7. Baza – dopiero po kroku 6

1. `select count(*) from profiles where birth_date is not null` oraz to samo dla `drivers` – oba **0**, inaczej STOP i informacja dla właściciela.
2. Brak zależności: `select * from pg_depend`/widoki/funkcje odwołujące się do kolumn (oczekiwane: tylko CHECK z migracji 20261208150000).
3. `apply_migration` z treścią pliku `supabase/migrations/20261209071409_drop_profiles_drivers_birth_date.sql` (nigdy `db push`).
4. Kontrola: kolumn brak; `create-booking-request`/`booking-options` OPTIONS 200, logi bez 5xx.

Potem: HANDOVER 7m (wersje funkcji, wynik testu, stan bazy), RUNBOOK. P8 wykonuje właściciel.
