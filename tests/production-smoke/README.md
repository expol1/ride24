# Ride24 — testy regresji WWW przed i po zmianie

Pakiet sprawdza **produkcyjną** stronę Ride24 i publiczny Data API, wyłącznie żądaniami GET. Nie tworzy rezerwacji, płatności, kont, powiadomień ani zapytań do zewnętrznych dostawców. Nie używa klucza service_role, a do uruchomienia wystarczy Python 3.10+ (bez instalowania bibliotek).

## Uruchomienie lokalnie (Windows PowerShell lub terminal)

Z katalogu głównego repozytorium:

```powershell
python tests/production-smoke/test_run.py
python tests/production-smoke/run.py --phase before --report tests/production-smoke/reports/before.json
# Po zmianie:
python tests/production-smoke/run.py --phase after --baseline tests/production-smoke/reports/before.json --report tests/production-smoke/reports/after.json
```

Skrypt korzysta z publicznego klucza `anon`/publishable z istniejącego `assets/helper/supabaseConfig.js`. Opcjonalnie można ustawić `RIDE24_PUBLIC_KEY` w środowisku. Klucz administracyjny jest odrzucany. Raport nie zawiera rzeczywistych danych osobowych, tokenów, pełnych odpowiedzi API ani identyfikatorów użytkowników.

## GitHub Actions

Po włączeniu workflow w `main`: Actions → **Ride24 WWW production smoke** → Run workflow → `before`. Po zmianie uruchom `after` i wprowadź numer wcześniejszego uruchomienia (`baseline_run_id`, z adresu `/actions/runs/...`). Artefakt `ride24-qa-report` jest dostępny przez 7 dni. Kontrole na pull requestach są wyłącznie testami lokalnej logiki skryptu; produkcja nie jest automatycznie odpytywana przez PR ani harmonogram.

## Konta do testów po zalogowaniu (opcjonalne)

Użyj oddzielnych, przeznaczonych do testów kont. W lokalnym środowisku ustaw krótkotrwałe access tokeny `RIDE24_TEST_CLIENT_TOKEN`, `RIDE24_TEST_PARTNER_TOKEN` i `RIDE24_TEST_ADMIN_TOKEN`. Nie zapisuj ich w plikach, GitHubie, raportach ani w wiadomościach. Bez tokenów testy tych ról są oznaczone SKIP. `--require-auth` zmienia brak tokenu na błąd odbioru. Testy tokenów są tylko odczytowe; nie testują hasła, OTP ani całego przebiegu logowania w przeglądarce.

`--require-private` jest przeznaczone do końcowego odbioru izolacji danych partnerów; obecny etap przejściowy może jeszcze zgłaszać WARN dla starszego dostępu zalogowanych użytkowników. Nie wolno uznać WARN za pełne zamknięcie luki.

## Decyzja o wdrożeniu

- FAIL (również regresja testu, który wcześniej miał PASS): zatrzymać kolejne zmiany, sprawdzić przyczynę, przywrócić konkretną zmianę, jeśli to ona spowodowała regresję. Skrypt nie wykonuje automatycznego rollbacku ani żadnych zapisów.
- WARN: zweryfikować np. przyrost ofert, zmianę liczby lokalizacji albo niezakończony etap izolacji danych. Nie jest to automatyczny dowód awarii.
- SKIP: test niewykonany. Bez odrębnego testu przeglądarki i APK nie jest to pełny odbiór aplikacji.
- PASS: tylko w zakresie wykonanych kontroli. Kod wyjścia 1 oznacza co najmniej jeden FAIL.

## Szersza regresja (istniejące testy w repo)

Uruchamiaj istniejące testy `tests/backend-hardening` według odpowiadających workflow, w szczególności `Ride24 API Compatibility QA`, `Partner local E2E`, testy umów, rezerwacji, płatności i voucherów. Są odrębnymi testami na izolowanych danych lub sandboxie zgodnie z ich konfiguracją. Nie uruchamiaj plików oznaczonych `live` bez osobnego przeglądu i zgody. Rzeczywiste logowanie OTP i pełne testy UI wymagają kont testowych i testu przeglądarkowego. Test APK jest osobnym etapem, a żadnych transakcji Stripe live nie wykonuje ten pakiet.
