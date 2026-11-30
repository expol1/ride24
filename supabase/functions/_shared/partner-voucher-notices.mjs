// Partner-specific voucher notices, keyed strictly by partners.id (never by country).
// A partner without an entry gets exactly the voucher it had before.
import { wrapVoucherText } from "./voucher-booking-items.mjs";

// GoRide Oman (Ayoun Salalah Commercial Business SPC), info@gorideoman.com,
// Muscat + Salalah, standard Partner Account without API.
export const GORIDE_OMAN_PARTNER_ID = "a2a18fc8-7d80-434c-893e-fb16c3e111f6";

const NOTICES = Object.freeze({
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
    const lines = wrapVoucherText(body, font, 11, 470);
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
