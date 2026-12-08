// Partner-specific voucher notices, keyed strictly by partners.id (never by country).
// A partner without an entry gets exactly the voucher it had before.
import { wrapVoucherText } from "./voucher-booking-items.mjs";
import { rczLocationInfo, RCZ_KIND_TEXT } from "./rentacarzone-locations.mjs";

// GoRide Oman (Ayoun Salalah Commercial Business SPC), info@gorideoman.com,
// Muscat + Salalah, standard Partner Account without API.
export const GORIDE_OMAN_PARTNER_ID = "a2a18fc8-7d80-434c-893e-fb16c3e111f6";

const NOTICES = Object.freeze({
  "510e5ce5-60e7-4c51-82d5-0308bcf9b446": Object.freeze({
    en: Object.freeze({
      title: "PREMTIMI RENTAL TERMS",
      body: "Pay at pick-up in cash or by debit or credit card. No deposit, bank guarantee or credit card is required. Mileage is unlimited. Kasko is included with zero excess for covered exterior damage. Tyres and interior damage are excluded. Cancellation is free before pick-up. Drivers must be aged 18–67 at pick-up and have held a licence for at least 12 months. Pick-up and return in Pristina city and at Prishtina Bus Station are free. For rentals of 1–4 days, Prishtina Airport pick-up costs EUR 10 and airport return EUR 10 (EUR 20 for both); from 5 days the airport is free. Any airport fee is already included in the rental price shown.",
    }),
    pl: Object.freeze({
      title: "WARUNKI WYNAJMU PREMTIMI",
      body: "Za wynajem zapłacisz przy odbiorze gotówką, kartą debetową lub kredytową. Wypożyczalnia nie wymaga kaucji, gwarancji bankowej ani karty kredytowej. Kilometry są bez limitu. Cena obejmuje Kasko z zerowym udziałem własnym w objętych ochroną szkodach zewnętrznych. Ochrona nie obejmuje opon i wnętrza pojazdu. Anulowanie przed odbiorem jest bezpłatne. W dniu odbioru kierowca musi mieć 18–67 lat i posiadać prawo jazdy od co najmniej 12 miesięcy. Odbiór i zwrot w mieście Prisztina oraz na dworcu autobusowym są bezpłatne. Przy wynajmie na 1–4 dni odbiór na lotnisku w Prisztinie kosztuje 10 EUR, a zwrot na lotnisku 10 EUR (obie czynności 20 EUR); od 5 dni lotnisko jest bezpłatne. Ewentualna opłata lotniskowa jest już wliczona w podaną cenę wynajmu.",
    }),
  }),
  // Rent a Car Zone (SERMED TRADING LTD.), North Cyprus. Terms approved by the partner.
  "7fe075ea-60b1-44af-8f83-a18cd269e445": Object.freeze({
    en: Object.freeze({
      title: "RENT A CAR ZONE RENTAL TERMS",
      body: "The rental is paid to Rent a Car Zone at pick-up, in cash or by card. No deposit, no card hold and no credit card are required. CDW included – maximum excess EUR 200 for covered damage; the exclusions in the partner's rental terms apply. Mileage is unlimited. Fuel policy: same to same. The main driver must be at least 25 years old. Minimum rental 3 days. An additional driver and child seats are free. 24/7 assistance. Free cancellation with the partner up to 24 hours before pick-up. Driving into the southern part of Cyprus is not allowed. VAT and local taxes are included. Show the booking number of Rent a Car Zone, a driving licence and a passport or ID card at pick-up.",
    }),
    pl: Object.freeze({
      title: "WARUNKI WYNAJMU RENT A CAR ZONE",
      body: "Za wynajem płacisz w Rent a Car Zone przy odbiorze, gotówką lub kartą. Nie jest wymagana kaucja, blokada środków na karcie ani karta kredytowa. CDW w cenie – udział własny maks. 200 EUR dla szkód objętych ochroną; obowiązują wyłączenia z regulaminu partnera. Kilometry bez limitu. Polityka paliwowa: tyle samo paliwa przy zwrocie. Główny kierowca musi mieć co najmniej 25 lat. Minimalny okres wynajmu 3 dni. Dodatkowy kierowca i foteliki dziecięce są bezpłatne. Assistance 24/7. Bezpłatne anulowanie u partnera do 24 godzin przed odbiorem. Wjazd do południowej części Cypru jest zabroniony. VAT i lokalne podatki są wliczone w cenę. Przy odbiorze okaż numer rezerwacji Rent a Car Zone, prawo jazdy oraz paszport lub dowód osobisty.",
    }),
  }),
  [GORIDE_OMAN_PARTNER_ID]: Object.freeze({
    en: Object.freeze({
      title: "IMPORTANT – INSURANCE CONDITIONS",
      body: "Zero-excess insurance covers one accident during the entire rental period. In the event of an accident, the renter must obtain and provide a Royal Oman Police (ROP) report. Failure to provide the police report will result in a charge of OMR 200.",
    }),
    pl: Object.freeze({
      title: "WAŻNE – WARUNKI UBEZPIECZENIA",
      body: "Ubezpieczenie z zerowym udziałem własnym obejmuje jeden wypadek w całym okresie wynajmu. W przypadku wypadku najemca jest zobowiązany do uzyskania i dostarczenia raportu Royal Oman Police (ROP). W przypadku braku raportu policyjnego najemca zostanie obciążony kwotą 200 OMR.",
    }),
  }),
});

export function premtimiVoucherBorderDetail(booking,lang) {
  if(booking?.partner_id!=="510e5ce5-60e7-4c51-82d5-0308bcf9b446")return "";
  const coverage={
    none:["Kosovo only","Tylko Kosowo"],
    regional:["Albania, North Macedonia, Montenegro","Albania, Macedonia Północna, Czarnogóra"],
    serbia:["Serbia","Serbia"],
    regional_serbia:["Albania, North Macedonia, Montenegro, Serbia","Albania, Macedonia Północna, Czarnogóra, Serbia"],
    schengen:["Schengen countries, Albania, North Macedonia, Montenegro, Serbia","Kraje strefy Schengen, Albania, Macedonia Północna, Czarnogóra, Serbia"],
  };
  const border=booking.pricing_items_snapshot?.premtimi_border;
  const names=Object.hasOwn(coverage,border)?coverage[border]:["Not specified; confirm with the rental office","Nie określono; potwierdź w wypożyczalni"];
  return lang==="pl"?"Wyjazd za granicę: "+names[1]+".":"Cross-border cover: "+names[0]+".";
}

// Rent a Car Zone only: pick-up/return place (office vs car delivery), how to agree
// the place, and the approved partner contact/emergency number. "" for anyone else.
export function rczVoucherPlaceDetail(booking, lang) {
  if (booking?.partner_id !== "7fe075ea-60b1-44af-8f83-a18cd269e445") return "";
  const l = lang === "pl" ? "pl" : "en";
  const find = (loc, stored) => rczLocationInfo(loc?.location_name) ?? rczLocationInfo(loc?.display_name) ?? rczLocationInfo(stored);
  const pickup = find(booking.pickupLocation, booking.pickup_location);
  const back = find(booking.dropoffLocation, booking.return_location) ?? pickup;
  if (!pickup) return "";
  const kind = i => RCZ_KIND_TEXT[i.delivery ? "delivery" : "office"][l];
  const notes = [pickup, back].map(i => i["note_" + l]);
  return [
    (l === "pl" ? "Miejsce odbioru: " : "Pick-up: ") + pickup[l] + " (" + kind(pickup) + ").",
    (l === "pl" ? "Miejsce zwrotu: " : "Return: ") + back[l] + " (" + kind(back) + ").",
    ...new Set(notes),
    RCZ_KIND_TEXT.phone[l] + ": " + pickup.phone + ".",
  ].join(" ");
}

export function partnerVoucherNotice(partnerId) {
  return typeof partnerId === "string" && Object.hasOwn(NOTICES, partnerId)
    ? NOTICES[partnerId]
    : null;
}

// Page 1 keeps its layout: a compact callout goes in the free slot above the
// footer (left of the QR code) and the full EN + PL text gets its own final page,
// styled like the payment-detail pages. Returns the added page or null.
export function appendPartnerVoucherNotice({ pdfDoc, firstPage, font, bold, rgb, booking, logoImage }) {
  const notice = partnerVoucherNotice(booking?.partner_id);
  if (!notice) return null;

  const blue = rgb(0.06, 0.22, 0.42), gray = rgb(0.35, 0.4, 0.45);
  const amber = rgb(0.85, 0.45, 0.05), tint = rgb(1, 0.96, 0.9);
  const pageNumber = pdfDoc.getPageCount() + 1;

  firstPage.drawRectangle({ x: 45, y: 64, width: 400, height: 40, color: tint });
  firstPage.drawRectangle({ x: 45, y: 64, width: 4, height: 40, color: amber });
  firstPage.drawText(`${notice.en.title} / ${notice.pl.title}`, {
    x: 56, y: 90, size: 8, font: bold, color: blue,
  });
  firstPage.drawText(
    `See page ${pageNumber} of this voucher / Zobacz stronę ${pageNumber} tego vouchera`,
    { x: 56, y: 74, size: 8, font, color: blue },
  );

  const page = pdfDoc.addPage([600, 800]);
  page.drawRectangle({ x: 40, y: 695, width: 520, height: 65, color: rgb(0.96, 0.97, 0.98) });
  if (logoImage) page.drawImage(logoImage, { x: 55, y: 711, width: 80, height: 32 });
  page.drawText("IMPORTANT INFORMATION / WAŻNE INFORMACJE", { x: 150, y: 732, size: 12, font: bold, color: blue });
  page.drawText(String(booking.reservation_code), { x: 150, y: 712, size: 11, font, color: gray });
  page.drawText(`Ride24 | ${booking.reservation_code} | ${pageNumber}`, { x: 50, y: 35, size: 9, font, color: gray });

  let y = 650;
  for (const lang of ["en", "pl"]) {
    const { title, body } = notice[lang];
    const detail=premtimiVoucherBorderDetail(booking,lang)||rczVoucherPlaceDetail(booking,lang);
    const lines = wrapVoucherText(body + (detail ? " " + detail : ""), font, 11, 470);
    const height = 34 + lines.length * 16 + 12;
    page.drawRectangle({ x: 45, y: y - height + 18, width: 510, height, color: tint });
    page.drawRectangle({ x: 45, y: y - height + 18, width: 4, height, color: amber });
    page.drawText(title, { x: 62, y, size: 12, font: bold, color: blue });
    y -= 24;
    for (const line of lines) {
      page.drawText(line, { x: 62, y, size: 11, font, color: rgb(0.2, 0.2, 0.2) });
      y -= 16;
    }
    y -= 40;
  }
  return page;
}
