# Rent a Car Zone – jedna kontrolowana rezerwacja LIVE (scenariusz)

Status: **przygotowany, NIE wykonany.** Wykonanie wymaga: (1) wyraźnej zgody właściciela, (2) uzgodnienia z partnerem
(Cristian, Rent a Car Zone) daty, auta i tego, że rezerwacja zostanie anulowana, (3) ukończenia kroków 1–9 z
[deployment-plan.md](deployment-plan.md). Rezerwację składa wyłącznie konto właściciela; partner pozostaje publicznie wyłączony.

## Cel
Jeden przebieg na produkcji, prawdziwymi pieniędzmi i prawdziwym API LIVE partnera, który potwierdza: płatność Stripe opłaty Ride24 →
rezerwację u partnera → potwierdzenie → voucher → anulowanie (Ride24 i partner) → zwrot opłaty. Wynik decyduje o certyfikacji (SQL część C).

## Warunki wstępne (wszystkie, sprawdzane tuż przed startem)
| # | Warunek | Jak sprawdzić |
|---|---|---|
| P1 | Partner potwierdził usunięcie niezgodności; kontrola API TEST 1–36 zaliczona | raport `tests/rentacarzone-live-test.mjs` |
| P2 | Uzgodnienie z partnerem: data, lokalizacja (np. ECN), klasa, „rezerwacja testowa Ride24 – zostanie anulowana”, kontakt w dniu testu | e-mail od Cristiana |
| P3 | Etap W wdrożony, `ping` odebrany | `select disposition from rentacarzone.delivery order by received_at desc limit 1` |
| P4 | 11 funkcji RCZ wdrożonych z `main` | Dashboard → Edge Functions (data wdrożenia) |
| P5 | Sekrety: `RENTACARZONE_ENABLED=true`, `RENTACARZONE_API_LIVE_KEY`, `RENTACARZONE_LIVE_FULFILLMENT_APPROVED=true`, `RENTACARZONE_CONTROLLED_ACCESS_ENABLED=true`, `RENTACARZONE_CONTROLLED_USER_ID=<właściciel>`; **brak** `RENTACARZONE_LIVE_PUBLIC_SALES`; brak `RENTACARZONE_PENDING_DEADLINE_*` (chyba że osobna zgoda) | Dashboard → Secrets (tylko nazwy) |
| P6 | SQL część B: `api_enabled=false`, `rentacarzone_environment=live`, `rentacarzone_controlled_live=true`; synchronizacja LIVE wykonana | zapytanie z części B; `select count(*) from car_classes where partner_id='7fe075ea-…' and active` > 0 |
| P7 | Konto właściciela ma `profiles.role='admin'`, kompletny profil kierowcy, wiek ≥ 25 | panel klienta |
| P8 | Izolacja: anonimowo i z innego konta brak ofert RCZ | wyszukiwanie na ride24.pl |

## Parametry rezerwacji
- odbiór **≥ 60 dni** od dnia testu (reguła Ride24 przy anulowaniu opłaconej rezerwacji, odczyt produkcji 7.12.2026:
  ≥ 60 dni → zwrot 90 % opłaty Ride24, 30–59 dni → 50 %, < 30 dni → 0 %); to także spełnia darmowe anulowanie u partnera (24 h);
- najem **3 dni** (minimum partnera), najtańsza klasa uzgodniona z partnerem, ta sama lokalizacja odbioru i zwrotu;
- kierowca: właściciel (≥ 25 lat); opcjonalnie bezpłatny dodatkowy kierowca (sprawdza przepływ `additionalDriver`);
- płatność online = wyłącznie opłata rezerwacyjna Ride24 (2 % najmu, PLN, Stripe LIVE); najem nie jest pobierany (płatny przy odbiorze).

## Przebieg
| Krok | Działanie (konto właściciela) | Oczekiwany wynik | Dowód |
|---|---|---|---|
| L1 | Wyszukiwanie: lokalizacja i daty jak wyżej | oferty RCZ widoczne; tekst „CDW w cenie – udział własny maks. 200 EUR dla szkód objętych ochroną.”, bez kaucji, bez karty kredytowej; brak tekstu o zerowym udziale | zrzut ekranu |
| L2 | Wybór oferty → podsumowanie (`booking-options`) | świeża wycena partnera (ważna 30 min); cena = cena z wyszukiwania lub komunikat o zmianie ceny do akceptacji; dodatkowy kierowca 0 EUR | zrzut ekranu |
| L3 | Data urodzenia, (opcjonalnie) dodatkowy kierowca, akceptacja regulaminów → „Rezerwuj” | rezerwacja Ride24 w stanie oczekującym na płatność | `bookings.id` |
| L4 | Płatność Stripe (prawdziwa karta właściciela) | Stripe Checkout LIVE; kwota = opłata Ride24 w PLN | `payment_intent` w Stripe Dashboard (LIVE) |
| L5 | Po płatności (automatycznie: `stripe-webhook` → `api-booking-dispatch`) | ponowna wycena = ta sama cena; `POST /bookings` z `partnerReference` `R24-RCZ-<bookings.id>` | `api_booking_workflows.state`, logi funkcji (tylko kody) |
| L6 | Potwierdzenie partnera | `confirmed` od razu lub `pending` → webhook `booking.confirmed`; status Ride24 „potwierdzona”, numer partnera zapisany | `bookings.api_booking_reference`, `rentacarzone.delivery` |
| L7 | Voucher (panel klienta → voucher) | numer partnera, warunki PL/EN, tekst CDW jak w L1, „Additional driver / Dodatkowy kierowca” jeśli podany, płatność najmu przy odbiorze | PDF |
| L8 | Partner potwierdza u siebie rezerwację (telefon/e-mail z Cristianem) | ta sama osoba, daty, auto, cena, dodatkowy kierowca | potwierdzenie partnera |
| L9 | Anulowanie w panelu klienta (≥ 60 dni przed odbiorem), numer rachunku do zwrotu | Ride24: `cancelled`, `refund_status=pending`, 90 %; partner: `POST /bookings/{nr}/cancel` → `cancelled`, webhook `booking.cancelled` | `bookings`, `rentacarzone.delivery`, odczyt partnera w panelu admin |
| L10 | Zwrot (istniejący proces Ride24) | administrator wykonuje zwrot 90 % opłaty zgodnie z obecną procedurą ręczną (`refund_pending`); automatyczny zwrot Stripe w tej ścieżce nie istnieje i nie jest dodawany | potwierdzenie zwrotu, wpis w panelu admin |
| L11 | Partner potwierdza anulowanie, brak opłat dla Ride24/klienta | e-mail partnera | – |

Uwaga: automatyczny pełny zwrot Stripe działa w przepływie API tylko przy **odmowie partnera** (sold out, zmiana ceny, odrzucenie, termin
pending). Ta ścieżka była sprawdzona lokalnie (SYMULACJA Stripe + API TEST) i nie jest wywoływana celowo na LIVE. Jeśli właściciel chce ją
sprawdzić na LIVE, wymaga to drugiej rezerwacji i uzgodnienia z partnerem, że ją odrzuci – osobna zgoda.

## Kryteria zaliczenia (wszystkie)
- jedna płatność, jedna rezerwacja u partnera (brak duplikatów po ponowieniach), referencja `R24-RCZ-…`;
- cena najmu na voucherze = cena zaakceptowana = cena u partnera; brak naliczenia CDW, podatków ani dodatków drugi raz;
- tekst ubezpieczenia dokładnie jak w umowie; brak „pełnego ubezpieczenia” i zerowego udziału;
- potwierdzenie i anulowanie zgodne w Ride24, u partnera i w webhooku; zwrot zgodny z regułą Ride24;
- brak błędów 5xx innych partnerów w czasie testu; brak danych osobowych i kluczy w logach.

Po zaliczeniu: SQL część C (certyfikacja; zamyka tryb kontrolowany), raport do właściciela, decyzja o publikacji (krok 12).

## Przerwanie (w dowolnym momencie)
- przed płatnością: nie płacić; rezerwacja oczekująca wygasa / anulowanie w panelu;
- po płatności, przed potwierdzeniem: nie anulować ręcznie w bazie; poczekać na status lub skontaktować się z partnerem;
  przepływ nigdy nie oznacza „anulowana” bez potwierdzenia partnera (przegląd ręczny);
- wyłączniki: `rentacarzone_controlled_live=false` lub usunięcie `RENTACARZONE_ENABLED` (trwająca rezerwacja nadal może być odczytana i anulowana);
- powrót do TEST: SQL część B – wycofanie.
