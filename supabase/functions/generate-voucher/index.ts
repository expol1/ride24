import { appendVoucherPricing, validateVoucherPricing, voucherBookedServices } from "../_shared/voucher-booking-items.mjs";
import { splitPremtimiPrice } from "../_shared/premtimi-price-display.mjs";
import { caravelVoucherPricing } from "../_shared/caravel-voucher-pricing.mjs";
import { appendPartnerVoucherNotice } from "../_shared/partner-voucher-notices.mjs";
import { rczLocationInfo, RCZ_CONTACT_PHONE } from "../_shared/rentacarzone-locations.mjs";
import {isCaravelVoucherBooking,isCaravelVoucherAllowed} from "../_shared/caravel-voucher-confirmation-guard.mjs";
import { voucherSupplierReference, kayfleetVoucherPricing } from "../_shared/voucher-supplier-reference.mjs";
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import {
  corsHeaders,
  isUuid,
  jsonResponse,
  publicErrorMessage,
  requireSecret,
  serviceClient,
} from "../_shared/ride24-security.ts";
import {
  PDFDocument,
  type PDFFont,
  rgb,
} from "https://esm.sh/pdf-lib@1.17.1";
import fontkit from "https://esm.sh/@pdf-lib/fontkit@1.1.1";
import QRCode from "https://esm.sh/qrcode@1.5.4";

type AdminClient = ReturnType<typeof serviceClient>;

type RequestBody = {
  booking_id?: unknown;
  regeneration_token?: unknown;
};

type ClientRelation = {
  name: string;
  email: string;
  phone: string;
};

type PartnerRelation = {
  company_name: string;
  phone: string;
  emergency_phone: string;
  currency: string | null;
};

type CarClassRelation = {
  class_code: string;
};

type PickupLocationRelation = {
  location_name: string;
  display_name: string | null;
};

type BookingRow = {
  id: string;
  client_id: string;
  partner_id: string | null;
  api_quote_id: string | null;
  provider_type: string | null;
  api_provider: string | null;
  api_status: string | null;
  manual_review: boolean;
  cancelled_at: string | null;
  stripe_session_id: string | null;
  stripe_currency: string | null;
  stripe_amount_cents: number | null;
  caravel_stripe_payment_confirmed_at: string | null;
  caravel_supplier_dispatch_claimed_at: string | null;
  caravel_supplier_quote_id: string | null;
  caravel_supplier_id: string | null;
  caravel_terms_document_id: string | null;
  caravel_terms_content_hash: string | null;
  caravel_terms_language: string | null;
  terms_accepted: boolean;
  terms_accepted_at: string | null;
  main_driver_name: string | null;
  add_driver_name: string | null;
  status: string;
  reservation_code: string;
  start_date: string;
  end_date: string;
  pickup_time: string | null;
  return_time: string | null;
  pickup_location: string | null;
  return_location: string | null;
  deposit_snapshot: number;
  mileage_limit_snapshot: number | null;
  driver_included_snapshot: boolean;
  driver_hours_snapshot: string | null;
  pricing_items_snapshot: ReturnType<typeof validateVoucherPricing>;
  pickup_payment_partner_currency: number;
  online_payment_pln: number;
  partner_currency: string;
  api_booking_reference: string | null;
  // Partner booking number shown to the customer (never a technical UUID
  // for FAST/KayFleet). api_booking_reference stays internal.
  supplier_display_reference: string | null;
  client: ClientRelation;
  partner: PartnerRelation;
  carClass: CarClassRelation;
  pickupLocation: PickupLocationRelation | null;
  dropoffLocation: PickupLocationRelation | null;
};

type VoucherRow = {
  id: string;
  status: string;
  reservation_code: string | null;
  pdf_path: string | null;
};

type VoucherClaim =
  | { state: "claimed"; row: VoucherRow }
  | { state: "ready"; row: VoucherRow }
  | { state: "generating"; row: VoucherRow };

const MAX_REQUEST_BYTES = 4_096;
const MAX_ASSET_BYTES = 3_000_000;
const MAX_QR_BYTES = 1_000_000;
const MAX_PDF_BYTES = 5_000_000;
const MAX_TEXT_LENGTH = 250;
const VOUCHERS_BUCKET = "vouchers";
const ASSETS_BUCKET = "assets";
const REGULAR_FONT_PATH = "fonts/Roboto-Regular.ttf";
const BOLD_FONT_PATH = "fonts/Roboto-Medium.ttf";
const LOGO_PATH = "bez.png";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function firstRecord(value: unknown): Record<string, unknown> | null {
  if (Array.isArray(value)) {
    return value.length > 0 && isRecord(value[0]) ? value[0] : null;
  }
  return isRecord(value) ? value : null;
}

function cleanText(
  value: unknown,
  maxLength = MAX_TEXT_LENGTH,
  fallback = "",
): string {
  if (value == null) return fallback;
  if (typeof value !== "string" && typeof value !== "number") {
    return fallback;
  }

  const text = String(value)
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[^\u0020-\u007E\u00A0-\u024F\u1E00-\u1EFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();

  return text ? text.slice(0, maxLength) : fallback;
}

function finiteNonNegative(
  value: unknown,
  maximum = 10_000_000,
): number | null {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > maximum) {
    return null;
  }
  return number;
}

function normalizeCurrency(value: unknown): string | null {
  const currency = cleanText(value, 10).toUpperCase();
  return /^[A-Z]{3}$/.test(currency) ? currency : null;
}

function validIsoDate(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }

  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(timestamp)) return null;
  return new Date(timestamp).toISOString().slice(0, 10) === value
    ? value
    : null;
}

function safeTime(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = value.match(/^([01]\d|2[0-3]):[0-5]\d/);
  return match ? match[0] : null;
}

function safeReservationCode(value: unknown): string | null {
  const code = cleanText(value, 100);
  if (!/^[A-Za-z0-9_-]{4,100}$/.test(code)) return null;
  return code;
}

function safeVoucherPath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const path = value.trim();

  if (
    !path
    || path.length > 500
    || path.startsWith("/")
    || path.includes("\\")
    || path.includes("\u0000")
    || path.split("/").some((segment) => !segment || segment === "." || segment === "..")
    || !/^vouchers\/[A-Za-z0-9_-]+\.pdf$/i.test(path)
  ) {
    return null;
  }

  return path;
}

function normalizeClient(value: unknown): ClientRelation {
  const row = firstRecord(value);
  return {
    name: cleanText(row?.name, 250, "-"),
    email: cleanText(row?.email, 254, "-"),
    phone: cleanText(row?.phone, 50, "-"),
  };
}

function normalizePartner(value: unknown): PartnerRelation {
  const row = firstRecord(value);
  const phone = cleanText(row?.phone, 50, "-");

  return {
    company_name: cleanText(row?.company_name, 250, "-"),
    phone,
    emergency_phone: cleanText(row?.emergency_phone, 50, phone),
    currency: normalizeCurrency(row?.currency),
  };
}

function normalizeCarClass(value: unknown): CarClassRelation {
  const row = firstRecord(value);
  return {
    class_code: cleanText(row?.class_code, 50, "-"),
  };
}

function normalizePickupLocation(
  value: unknown,
): PickupLocationRelation | null {
  const row = firstRecord(value);
  const locationName = cleanText(row?.location_name, 250);
  return locationName ? {
    location_name: locationName,
    display_name: cleanText(row?.display_name, 250) || null,
  } : null;
}

function normalizeBooking(value: unknown): BookingRow | null {
  if (
    !isRecord(value)
    || !isUuid(value.id)
    || !isUuid(value.client_id)
    || typeof value.status !== "string"
  ) {
    return null;
  }

  const reservationCode = safeReservationCode(value.reservation_code);
  const startDate = validIsoDate(value.start_date);
  const endDate = validIsoDate(value.end_date);
  const deposit = finiteNonNegative(value.deposit_snapshot) ?? 0;
  const mileage = value.mileage_limit_snapshot == null
    ? null
    : finiteNonNegative(value.mileage_limit_snapshot, 1_000_000);
  const pickupPayment = finiteNonNegative(
    value.pickup_payment_partner_currency,
  ) ?? 0;
  const partner = normalizePartner(value.partners);
  const partnerCurrency = normalizeCurrency(value.partner_currency)
    || partner.currency
    || "EUR";

  if (!reservationCode || !startDate || !endDate) return null;

  return {
    id: value.id,
    client_id: value.client_id,
    partner_id: isUuid(value.partner_id) ? value.partner_id : null,
    api_quote_id: isUuid(value.api_quote_id) ? value.api_quote_id : null,
    provider_type: cleanText(value.provider_type, 60) || null,
    api_provider: cleanText(firstRecord(value.partners)?.api_provider, 60) || null,
    api_status: cleanText(value.api_status, 100) || null,
    manual_review: value.manual_review===true,
    cancelled_at: typeof value.cancelled_at==="string"?value.cancelled_at:null,
    stripe_session_id: cleanText(value.stripe_session_id, 250) || null,
    stripe_currency: cleanText(value.stripe_currency, 5) || null,
    stripe_amount_cents: Number.isSafeInteger(value.stripe_amount_cents)?
      value.stripe_amount_cents as number:null,
    caravel_stripe_payment_confirmed_at:
      typeof value.caravel_stripe_payment_confirmed_at==="string"?
      value.caravel_stripe_payment_confirmed_at:null,
    caravel_supplier_dispatch_claimed_at:
      typeof value.caravel_supplier_dispatch_claimed_at==="string"?
      value.caravel_supplier_dispatch_claimed_at:null,
    caravel_supplier_quote_id: cleanText(value.caravel_supplier_quote_id, 100) || null,
    caravel_supplier_id: cleanText(value.caravel_supplier_id, 128) || null,
    caravel_terms_document_id: cleanText(value.caravel_terms_document_id, 200) || null,
    caravel_terms_content_hash: cleanText(value.caravel_terms_content_hash, 70) || null,
    caravel_terms_language: cleanText(value.caravel_terms_language, 20) || null,
    terms_accepted: value.terms_accepted===true,
    terms_accepted_at: typeof value.terms_accepted_at==="string"?
      value.terms_accepted_at:null,
    main_driver_name: cleanText(value.main_driver_name, 200) || null,
    add_driver_name: cleanText(value.add_driver_name, 200) || null,
    status: value.status,
    reservation_code: reservationCode,
    start_date: startDate,
    end_date: endDate,
    pickup_time: safeTime(value.pickup_time),
    return_time: safeTime(value.return_time),
    pickup_location: cleanText(value.pickup_location, 250) || null,
    return_location: cleanText(value.return_location, 250) || null,
    deposit_snapshot: deposit,
    mileage_limit_snapshot: mileage,
    driver_included_snapshot: value.driver_included_snapshot === true,
    driver_hours_snapshot:
      cleanText(value.driver_hours_snapshot, 100) || null,
    pricing_items_snapshot: validateVoucherPricing(value.pricing_items_snapshot),
    pickup_payment_partner_currency: pickupPayment,
    online_payment_pln: finiteNonNegative(value.online_payment_pln) ?? 0,
    partner_currency: partnerCurrency,
    api_booking_reference: cleanText(value.api_booking_reference, 120) || null,
    supplier_display_reference: cleanText(value.api_booking_reference, 120) || null,
    client: normalizeClient(value.profiles),
    partner,
    carClass: normalizeCarClass(value.car_classes),
    pickupLocation: normalizePickupLocation(value.pickup_location_join),
    dropoffLocation: normalizePickupLocation(value.dropoff_location_join),
  };
}

function normalizeVoucher(value: unknown): VoucherRow | null {
  if (!isRecord(value) || !isUuid(value.id)) return null;

  return {
    id: value.id,
    status: cleanText(value.status, 50, "error"),
    reservation_code:
      safeReservationCode(value.reservation_code),
    pdf_path: safeVoucherPath(value.pdf_path),
  };
}

async function readJsonObject(req: Request): Promise<Record<string, unknown>> {
  const contentType = (req.headers.get("content-type") || "")
    .split(";", 1)[0]
    .trim()
    .toLowerCase();

  if (contentType !== "application/json") {
    throw new Error("Wymagane dane w formacie JSON");
  }

  const declaredLength = Number(req.headers.get("content-length") || "0");
  if (
    Number.isFinite(declaredLength)
    && declaredLength > MAX_REQUEST_BYTES
  ) {
    throw new Error("Nieprawidłowy rozmiar danych wejściowych");
  }

  const reader = req.body?.getReader();
  if (!reader) throw new Error("Wymagane dane vouchera");

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value?.length) continue;

      totalBytes += value.length;
      if (totalBytes > MAX_REQUEST_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new Error("Nieprawidłowy rozmiar danych wejściowych");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error("Nieprawidłowy format JSON");
  }

  if (!isRecord(parsed)) throw new Error("Nieprawidłowe dane wejściowe");
  return parsed;
}

async function downloadAsset(
  admin: AdminClient,
  path: string,
): Promise<Uint8Array> {
  const { data, error } = await admin.storage
    .from(ASSETS_BUCKET)
    .download(path);

  if (error || !data || data.size <= 0 || data.size > MAX_ASSET_BYTES) {
    throw new Error("VOUCHER_ASSET_UNAVAILABLE");
  }

  return new Uint8Array(await data.arrayBuffer());
}

function fitText(
  font: PDFFont,
  text: string,
  size: number,
  maxWidth: number,
): string {
  if (font.widthOfTextAtSize(text, size) <= maxWidth) return text;

  const ellipsis = "...";
  let output = text;
  while (
    output.length > 1
    && font.widthOfTextAtSize(`${output}${ellipsis}`, size) > maxWidth
  ) {
    output = output.slice(0, -1);
  }

  return `${output}${ellipsis}`;
}

function drawValue(
  page: ReturnType<PDFDocument["addPage"]>,
  font: PDFFont,
  bold: PDFFont,
  label: string,
  value: string,
  y: number,
  valueColor = rgb(0.2, 0.2, 0.2),
): void {
  page.drawText(label, {
    x: 50,
    y,
    size: 12,
    font,
    color: rgb(0.4, 0.4, 0.4),
  });
  page.drawText(fitText(bold, value, 12, 300), {
    x: 250,
    y,
    size: 12,
    font: bold,
    color: valueColor,
  });
}

async function createQrPng(verifyUrl: string): Promise<Uint8Array> {
  const dataUrl = await QRCode.toDataURL(verifyUrl, {
    width: 200,
    margin: 1,
    color: { dark: "#10386B", light: "#FFFFFF" },
    errorCorrectionLevel: "M",
  });

  const encoded = dataUrl.split(",", 2)[1];
  if (!encoded) throw new Error("VOUCHER_QR_FAILED");

  const bytes = Uint8Array.from(
    atob(encoded),
    (character) => character.charCodeAt(0),
  );

  if (bytes.length <= 0 || bytes.length > MAX_QR_BYTES) {
    throw new Error("VOUCHER_QR_FAILED");
  }

  return bytes;
}

async function createVoucherPdf(
  admin: AdminClient,
  booking: BookingRow,
): Promise<Uint8Array> {
  const verifyUrl =
    `https://ride24.pl/verify.html?code=${encodeURIComponent(booking.reservation_code)}`;

  const [regularBytes, boldBytes, logoBytes, qrBytes] = await Promise.all([
    downloadAsset(admin, REGULAR_FONT_PATH),
    downloadAsset(admin, BOLD_FONT_PATH),
    downloadAsset(admin, LOGO_PATH),
    createQrPng(verifyUrl),
  ]);

  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit);

  const font = await pdfDoc.embedFont(regularBytes, { subset: true });
  const bold = await pdfDoc.embedFont(boldBytes, { subset: true });
  const logoImage = await pdfDoc.embedPng(logoBytes);
  const qrImage = await pdfDoc.embedPng(qrBytes);
  const page = pdfDoc.addPage([600, 800]);

  const brandBlue = rgb(0.06, 0.22, 0.42);
  const brandGreen = rgb(0.45, 0.85, 0.25);
  const textDark = rgb(0.2, 0.2, 0.2);
  const textGray = rgb(0.4, 0.4, 0.4);
  const lightGray = rgb(0.9, 0.9, 0.9);

  page.drawRectangle({
    x: 0,
    y: 700,
    width: 600,
    height: 100,
    color: brandBlue,
  });
  page.drawRectangle({
    x: 0,
    y: 695,
    width: 600,
    height: 5,
    color: brandGreen,
  });
  page.drawImage(logoImage, {
    x: 50,
    y: 725,
    width: 130,
    height: 45,
  });
  page.drawText("RENTAL VOUCHER / VOUCHER", {
    x: 300,
    y: 755,
    size: 14,
    font: bold,
    color: rgb(1, 1, 1),
  });
  page.drawText(
    fitText(font, `Res / Nr: ${booking.reservation_code}`, 12, 250),
    {
      x: 300,
      y: 735,
      size: 12,
      font,
      color: rgb(0.8, 0.8, 0.9),
    },
  );

  const supplierDisplayRef = booking.supplier_display_reference;
  if (supplierDisplayRef) {
    // The partner's booking number must be readable in full (e.g. a 36-character
    // Caravel UUID): label on one line, the complete reference on the next.
    const supplierRef = `Supplier ref / Nr wypożyczalni: ${supplierDisplayRef}`;
    if (font.widthOfTextAtSize(supplierRef, 9) <= 280) {
      page.drawText(supplierRef, {x: 300, y: 714, size: 9, font, color: rgb(0.88, 0.92, 0.97)});
    } else {
      page.drawText("Supplier ref / Nr wypożyczalni:", {x: 300, y: 718, size: 9, font, color: rgb(0.88, 0.92, 0.97)});
      const refSize = font.widthOfTextAtSize(supplierDisplayRef, 9) <= 280 ? 9 : 8;
      page.drawText(fitText(font, supplierDisplayRef, refSize, 285), {
        x: 300, y: 706, size: refSize, font: bold, color: rgb(1, 1, 1),
      });
    }
  }

  let y = 640;

  page.drawText("CLIENT DETAILS / DANE KLIENTA", {
    x: 50,
    y,
    size: 12,
    font: bold,
    color: textGray,
  });
  y -= 25;
  drawValue(page, font, bold, "Main driver / Główny kierowca:", booking.main_driver_name || booking.client.name, y);
  y -= 18;
  // Rent a Car Zone only: the free second driver named on the partner booking.
  if (booking.partner_id === "7fe075ea-60b1-44af-8f83-a18cd269e445" && booking.add_driver_name) {
    // Label on two lines: one line would run into the name drawn at x=250.
    drawValue(page, font, bold, "Additional driver /", booking.add_driver_name, y);
    page.drawText("Dodatkowy kierowca:", { x: 50, y: y - 14, size: 12, font, color: rgb(0.4, 0.4, 0.4) });
    y -= 32;
  }
  drawValue(page, font, bold, "Phone / Telefon:", booking.client.phone, y);
  y -= 18;
  drawValue(page, font, bold, "Email / E-mail:", booking.client.email, y);

  y -= 25;
  page.drawLine({
    start: { x: 50, y },
    end: { x: 550, y },
    thickness: 1,
    color: lightGray,
  });
  y -= 30;

  page.drawText("VEHICLE & RENTAL INFO / POJAZD I WYNAJEM", {
    x: 50,
    y,
    size: 12,
    font: bold,
    color: textGray,
  });
  y -= 25;
  drawValue(page, font, bold, "Class / Klasa:", booking.carClass.class_code, y);
  // Supplier-backed API reservations guarantee the category, not the pictured model.
  // An equivalent car or free upgrade is permitted; ordinary partner vouchers stay unchanged.
  if (booking.api_booking_reference) {
    y -= 12;
    page.drawText(
      fitText(font, "Category booking: same group or free upgrade / Rezerwacja kategorii: taka sama lub wyższa bez dopłaty", 8, 490),
      { x: 50, y, size: 8, font, color: textGray },
    );
  }
  y -= 18;

  // Rent a Car Zone only: English place label here (one line, layout unchanged); the
  // PL + EN labels, office/delivery note and contact number are on its notice page.
  const isRentACarZone = booking.partner_id === "7fe075ea-60b1-44af-8f83-a18cd269e445";
  const rczPlace = (loc: PickupLocationRelation | null, stored: string | null | undefined) => isRentACarZone
    ? (rczLocationInfo(loc?.location_name) ?? rczLocationInfo(loc?.display_name) ?? rczLocationInfo(stored))?.en ?? null
    : null;
  const pickup =
    rczPlace(booking.pickupLocation, booking.pickup_location)
    || booking.pickupLocation?.display_name
    || booking.pickupLocation?.location_name
    || booking.pickup_location
    || "-";
  drawValue(page, font, bold, "Pickup / Miejsce odbioru:", pickup, y);
  y -= 18;

  const returnLocation =
    rczPlace(booking.dropoffLocation, booking.return_location)
    || (isRentACarZone && !booking.dropoffLocation && !booking.return_location ? rczPlace(booking.pickupLocation, booking.pickup_location) : null)
    || booking.dropoffLocation?.display_name
    || booking.dropoffLocation?.location_name
    || booking.return_location || "-";
  drawValue(page, font, bold, "Return / Miejsce zwrotu:", returnLocation, y);
  y -= 18;

  const pickupDateTime = booking.pickup_time
    ? `${booking.start_date} ${booking.pickup_time}`
    : booking.start_date;
  drawValue(page, font, bold, "Start / Odbiór:", pickupDateTime, y);
  y -= 18;

  const returnDateTime = booking.return_time
    ? `${booking.end_date} ${booking.return_time}`
    : booking.end_date;
  drawValue(page, font, bold, "End / Zwrot:", returnDateTime, y);
  y -= 25;

  page.drawText("RENTAL DETAILS / SZCZEGÓŁY WYNAJMU", {
    x: 50,
    y,
    size: 12,
    font: bold,
    color: textGray,
  });
  y -= 20;
  drawValue(
    page,
    font,
    bold,
    "Deposit / Kaucja:",
    `${booking.deposit_snapshot} ${booking.partner_currency}`,
    y,
  );
  y -= 18;
  drawValue(
    page,
    font,
    bold,
    "Mileage / Limit km:",
    // 0 and null both mean no mileage cap (Ride24 partner panel convention;
    // Arvent API totalKMLimit=0 = unlimited).
    booking.mileage_limit_snapshot !== null && booking.mileage_limit_snapshot > 0
      ? `${booking.mileage_limit_snapshot} km/day`
      : "Unlimited / Bez limitu",
    y,
  );

  if (booking.driver_included_snapshot) {
    y -= 18;
    const hours = booking.driver_hours_snapshot
      ? ` (${booking.driver_hours_snapshot}h)`
      : "";
    drawValue(
      page,
      font,
      bold,
      "Driver / Kierowca:",
      `Included${hours} / W cenie${hours}`,
      y,
      brandBlue,
    );
  }

  y -= 30;

  // Page 2 only when the booking has extras/services actually ordered.
  const hasBookedServices = voucherBookedServices(booking.pricing_items_snapshot).length > 0;
  const BOOKED_SERVICES_NOTE = "Booked extras & services on page 2 / Zamówione dodatki i usługi na stronie 2";
  let bookedServicesNoted = false;
  if (booking.pickup_payment_partner_currency > 0) {
    page.drawRectangle({
      x: 40,
      y: y - 62,
      width: 520,
      height: 87,
      color: rgb(0.96, 0.97, 0.98),
    });
    page.drawText("PAYMENT SUMMARY / PODSUMOWANIE PŁATNOŚCI", {
      x: 60,
      y,
      size: 12,
      font: bold,
      color: textGray,
    });
    y -= 18;
    page.drawText("Paid online to Ride24 / Opłacono online:", {
      x: 60, y, size: 10, font, color: textGray,
    });
    page.drawText(`${booking.online_payment_pln.toFixed(2)} PLN`, {
      x: 385, y, size: 11, font: bold, color: brandBlue,
    });
    y -= 22;
    page.drawText("To pay at pickup / Do zapłaty na miejscu:", {
      x: 60, y, size: 10, font, color: textGray,
    });
    page.drawText(
      `${booking.pickup_payment_partner_currency.toFixed(2)} ${booking.partner_currency}`,
      { x: 385, y, size: 11, font: bold, color: rgb(0.1, 0.6, 0.1) },
    );
    if (hasBookedServices) {
      page.drawText(BOOKED_SERVICES_NOTE, {x:60,y:y-17,size:8,font,color:textGray});
      bookedServicesNoted = true;
    }
    y -= booking.partner_id === "510e5ce5-60e7-4c51-82d5-0308bcf9b446" ? 43 : 30;
  }

  page.drawText("RENTAL PARTNER / WYPOŻYCZALNIA", {
    x: 50,
    y,
    size: 12,
    font: bold,
    color: textGray,
  });
  y -= 25;
  drawValue(
    page,
    font,
    bold,
    "Company / Firma:",
    booking.partner.company_name,
    y,
  );
  y -= 18;
  drawValue(
    page,
    font,
    bold,
    "Phone / Telefon:",
    // Rent a Car Zone: approved partner contact number when none is stored.
    booking.partner.phone || (isRentACarZone ? RCZ_CONTACT_PHONE : booking.partner.phone),
    y,
  );
  y -= 18;
  drawValue(
    page,
    font,
    bold,
    "Emergency / Tel. alarmowy:",
    booking.partner.emergency_phone || (isRentACarZone ? RCZ_CONTACT_PHONE : booking.partner.emergency_phone),
    y,
  );
  if (hasBookedServices && !bookedServicesNoted) {
    page.drawText(BOOKED_SERVICES_NOTE, {x:50,y:y-18,size:8,font,color:textGray});
  }

  page.drawLine({
    start: { x: 50, y: 150 },
    end: { x: 550, y: 150 },
    thickness: 1,
    color: lightGray,
  });
  page.drawText(
    "Verify this reservation online / Zweryfikuj rezerwację online:",
    {
      x: 50,
      y: 130,
      size: 10,
      font,
      color: textGray,
    },
  );
  page.drawText(fitText(bold, verifyUrl, 10, 390), {
    x: 50,
    y: 115,
    size: 10,
    font: bold,
    color: brandBlue,
  });
  page.drawImage(qrImage, {
    x: 460,
    y: 75,
    width: 85,
    height: 85,
  });

  // AVIA requires a bank-issued physical debit card from the named main driver,
  // even if the rental is paid in cash. No card details are collected by Ride24.
  if (booking.partner_id === "91e04805-31da-4242-9e6f-b6075019d784") {
    const notice = [
      "AVIA: main driver must present a physical, named bank debit card.",
      "Also for cash payments. No prepaid, virtual or anonymous cards.",
      "AVIA: fizyczna, imienna karta debetowa także przy płatności gotówką.",
      "Bez kaucji i blokady środków. Karty prepaid i wirtualne wykluczone.",
    ];
    notice.forEach((line, index) => {
      page.drawText(fitText(font, line, 8, 390), {
        x: 50, y: 98 - index * 11, size: 8, font, color: brandBlue,
      });
    });
  }

  page.drawText(
    "Please present this voucher when picking up the vehicle.",
    {
      x: 50,
      y: 50,
      size: 10,
      font,
      color: textGray,
    },
  );
  page.drawText(
    "Prosimy o okazanie tego vouchera przy odbiorze pojazdu.",
    {
      x: 50,
      y: 38,
      size: 10,
      font,
      color: textGray,
    },
  );

  appendVoucherPricing({pdfDoc,font,bold,rgb,booking,logoImage});
  // Partner-specific notice (by partners.id only); no-op for every other partner.
  appendPartnerVoucherNotice({pdfDoc,firstPage:page,font,bold,rgb,booking,logoImage});

  const pdfBytes = await pdfDoc.save({
    useObjectStreams: true,
    addDefaultPage: false,
  });

  if (pdfBytes.length <= 0 || pdfBytes.length > MAX_PDF_BYTES) {
    throw new Error("VOUCHER_PDF_INVALID");
  }

  return pdfBytes;
}

async function loadBooking(
  admin: AdminClient,
  bookingId: string,
): Promise<BookingRow | null> {
  const { data, error } = await admin
    .from("bookings")
    .select(`
      id,
      client_id,
      partner_id,
      api_quote_id,
      main_driver_name,
      add_driver_name,
      status,
      provider_type,
      api_status,
      manual_review,
      cancelled_at,
      stripe_session_id,
      stripe_currency,
      stripe_amount_cents,
      caravel_stripe_payment_confirmed_at,
      caravel_supplier_dispatch_claimed_at,
      caravel_supplier_quote_id,
      caravel_supplier_id,
      caravel_terms_document_id,
      caravel_terms_content_hash,
      caravel_terms_language,
      terms_accepted,
      terms_accepted_at,
      reservation_code,
      start_date,
      end_date,
      pickup_time,
      return_time,
      pickup_location,
      return_location,
      deposit_snapshot,
      mileage_limit_snapshot,
      driver_included_snapshot,
      driver_hours_snapshot,
      pricing_items_snapshot,
      pickup_payment_partner_currency,
      online_payment_pln,
      api_booking_reference,
      partner_currency,
      profiles!fk_client(name, email, phone),
      partners!bookings_partner_id_fkey(
        api_provider,
        company_name,
        phone,
        emergency_phone,
        currency
      ),
      pickup_location_join:partner_locations!pickup_location_id(
        location_name, display_name
      ),
      dropoff_location_join:partner_locations!dropoff_location_id(
        location_name, display_name
      ),
      car_classes!bookings_car_class_id_fkey(class_code)
    `)
    .eq("id", bookingId)
    .maybeSingle();

  if (error) throw new Error("VOUCHER_BOOKING_LOOKUP_FAILED");
  const booked=normalizeBooking(data);
  if(booked?.api_provider==="kayfleet") {
    const {data:w,error:we}=await admin.from("api_booking_workflows")
      .select("provider_reference,provider_response").eq("booking_id",booked.id).maybeSingle();
    if(we) throw new Error("VOUCHER_SUPPLIER_REFERENCE_LOOKUP_FAILED");
    booked.supplier_display_reference=w&&w.provider_reference===booked.api_booking_reference
      ? voucherSupplierReference({provider:"kayfleet",apiBookingReference:booked.api_booking_reference,
          providerResponse:w.provider_response})
      : null;
    // Seats/boosters: booked names and quantities, one combined amount.
    if(w&&w.provider_reference===booked.api_booking_reference)
      booked.pricing_items_snapshot=validateVoucherPricing(kayfleetVoucherPricing(
        booked.pricing_items_snapshot,w.provider_response,booked.api_booking_reference));
  }
  // A previously issued Premtimi voucher uses the historical accepted quote,
  // never a fresh rate or a changed booking. The split is for rendering only.
  if(booked?.partner_id==="510e5ce5-60e7-4c51-82d5-0308bcf9b446" && booked.pricing_items_snapshot && booked.api_quote_id) {
    const {data:q,error:qe}=await admin.from("api_quotes")
      .select("raw_response,partner_net_total").eq("id",booked.api_quote_id)
      .eq("booking_id",booked.id).eq("partner_id",booked.partner_id).maybeSingle();
    if(qe) throw new Error("PREMTIMI_VOUCHER_QUOTE_LOOKUP_FAILED");
    const accepted=q?.raw_response?.premtimi;
    if(accepted?.offer && Math.round(Number(q.partner_net_total)*100)===booked.pricing_items_snapshot.partner_cents
      && Math.round(booked.pickup_payment_partner_currency*100)===booked.pricing_items_snapshot.partner_cents) {
      booked.pricing_items_snapshot=validateVoucherPricing(splitPremtimiPrice(booked.pricing_items_snapshot,accepted.offer));
    }
  }
  if(booked?.api_provider==="caravel" && !booked.pricing_items_snapshot) {
    if(!booked.api_quote_id) throw new Error("CARAVEL_VOUCHER_QUOTE_NOT_FOUND");
    const {data:q,error:qe}=await admin.from("api_quotes")
      .select("id,partner_id,booking_id,external_quote_reference,partner_net_total,commission_total,final_total,currency,raw_response")
      .eq("id",booked.api_quote_id).eq("booking_id",booked.id).eq("partner_id",booked.partner_id)
      .maybeSingle();
    if(qe||!q) throw new Error("CARAVEL_VOUCHER_QUOTE_NOT_FOUND");
    const quoted=q.raw_response?.provider_quote_data;
    const selected=quoted?.selected_extras;
    if(quoted?.price_breakdown) {
      booked.pricing_items_snapshot=validateVoucherPricing(caravelVoucherPricing(booked,q));
    } else if(Array.isArray(selected) && selected.length>0) {
      // Never generate a voucher that quietly drops a selected supplier extra.
      throw new Error("CARAVEL_VOUCHER_SELECTED_EXTRAS_MISSING");
    }
  }
  return booked;
}

async function hasPaidPayment(
  admin: AdminClient,
  bookingId: string,
): Promise<boolean> {
  const { data, error } = await admin
    .from("payments")
    .select("id")
    .eq("booking_id", bookingId)
    .eq("status", "paid")
    .limit(1)
    .maybeSingle();

  if (error) throw new Error("VOUCHER_PAYMENT_LOOKUP_FAILED");
  return Boolean(data);
}

async function loadVoucher(
  admin: AdminClient,
  bookingId: string,
): Promise<VoucherRow | null> {
  const { data, error } = await admin
    .from("vouchers")
    .select("id, status, reservation_code, pdf_path")
    .eq("booking_id", bookingId)
    .maybeSingle();

  if (error) throw new Error("VOUCHER_ROW_LOOKUP_FAILED");
  return normalizeVoucher(data);
}

async function claimVoucherGeneration(
  admin: AdminClient,
  bookingId: string,
): Promise<VoucherClaim> {
  let existing = await loadVoucher(admin, bookingId);

  if (existing?.status === "ready" && existing.pdf_path) {
    return { state: "ready", row: existing };
  }
  if (existing?.status === "generating") {
    return { state: "generating", row: existing };
  }

  if (!existing) {
    const { data, error } = await admin
      .from("vouchers")
      .insert({
        booking_id: bookingId,
        status: "generating",
      })
      .select("id, status, reservation_code, pdf_path")
      .maybeSingle();

    if (!error) {
      const inserted = normalizeVoucher(data);
      if (!inserted) throw new Error("VOUCHER_CLAIM_FAILED");
      return { state: "claimed", row: inserted };
    }

    // Równoległe wywołanie mogło utworzyć rekord z unikalnym booking_id.
    existing = await loadVoucher(admin, bookingId);
    if (!existing) throw new Error("VOUCHER_CLAIM_FAILED");
    if (existing.status === "ready" && existing.pdf_path) {
      return { state: "ready", row: existing };
    }
    if (existing.status === "generating") {
      return { state: "generating", row: existing };
    }
  }

  const { data, error } = await admin
    .from("vouchers")
    .update({ status: "generating" })
    .eq("id", existing!.id)
    .eq("booking_id", bookingId)
    .eq("status", existing!.status)
    .select("id, status, reservation_code, pdf_path")
    .maybeSingle();

  if (error) throw new Error("VOUCHER_CLAIM_FAILED");

  const claimed = normalizeVoucher(data);
  if (!claimed) {
    const current = await loadVoucher(admin, bookingId);
    if (current?.status === "ready" && current.pdf_path) {
      return { state: "ready", row: current };
    }
    if (current?.status === "generating") {
      return { state: "generating", row: current };
    }
    throw new Error("VOUCHER_CLAIM_FAILED");
  }

  return { state: "claimed", row: claimed };
}

async function markVoucherError(
  admin: AdminClient,
  bookingId: string,
  voucherId: string | null,
): Promise<void> {
  let query = admin
    .from("vouchers")
    .update({ status: "error" })
    .eq("booking_id", bookingId)
    .eq("status", "generating");

  if (voucherId) query = query.eq("id", voucherId);
  const { error } = await query;

  if (error) console.error("generate-voucher error status write failed");
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function consumeRegenerationToken(
  admin: AdminClient,
  bookingId: string,
  token: unknown,
): Promise<boolean> {
  if (typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token)) return false;
  const { data, error } = await admin
    .from("voucher_regeneration_requests")
    .update({ consumed_at: new Date().toISOString() })
    .eq("booking_id", bookingId)
    .eq("token_hash", await sha256Hex(token))
    .is("consumed_at", null)
    .gt("expires_at", new Date().toISOString())
    .select("id")
    .maybeSingle();
  return !error && Boolean(data);
}

// Re-renders an already issued voucher into the same storage object. It never
// creates a voucher, never changes its status and never queues a notification.
async function regenerateExistingVoucher(
  admin: AdminClient,
  booking: BookingRow,
): Promise<Record<string, unknown>> {
  const existing = await loadVoucher(admin, booking.id);
  const path = `vouchers/${booking.reservation_code}.pdf`;
  if (existing?.status !== "ready" || existing.pdf_path !== path) {
    throw new Error("VOUCHER_REGENERATION_NOT_ALLOWED");
  }
  const pdfBytes = await createVoucherPdf(admin, booking);
  const { error: uploadError } = await admin.storage
    .from(VOUCHERS_BUCKET)
    .upload(path, pdfBytes, {
      contentType: "application/pdf",
      cacheControl: "private, max-age=0, no-store",
      upsert: true,
    });
  if (uploadError) throw new Error("VOUCHER_UPLOAD_FAILED");
  const { error } = await admin.from("vouchers")
    .update({ generated_at: new Date().toISOString() })
    .eq("id", existing.id).eq("booking_id", booking.id).eq("status", "ready");
  if (error) throw new Error("VOUCHER_SAVE_FAILED");
  return { success: true, regenerated: true, reservation_code: booking.reservation_code };
}

async function queueConfirmationEmail(
  admin: AdminClient,
  bookingId: string,
): Promise<void> {
  const { error } = await admin
    .from("email_logs")
    .upsert(
      {
        booking_id: bookingId,
        type: "booking_confirmation",
        status: "queued",
      },
      {
        onConflict: "booking_id,type",
        ignoreDuplicates: true,
      },
    );

  if (error) {
    console.error("generate-voucher confirmation email queue failed");
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders(req) });
  }

  if (req.method !== "POST") {
    return jsonResponse(
      req,
      { error: "METHOD_NOT_ALLOWED" },
      405,
      { Allow: "POST, OPTIONS" },
    );
  }

  let authorized = false;
  let bookingId: string | null = null;
  let claimedVoucherId: string | null = null;
  let uploadedPath: string | null = null;
  let regeneration = false;

  try {
    const body = await readJsonObject(req) as RequestBody;
    // Regeneration of an EXISTING voucher (same file, no e-mail) is authorised
    // by a single-use, short-lived token whose hash only the database owner
    // (service role) can insert. Every other request needs the internal secret.
    if (body.regeneration_token !== undefined) {
      if (!isUuid(body.booking_id)) {
        return jsonResponse(req, { error: "Nieprawidłowy booking_id" }, 400);
      }
      if (!(await consumeRegenerationToken(serviceClient(), body.booking_id, body.regeneration_token))) {
        return jsonResponse(req, { error: "FORBIDDEN" }, 403);
      }
      regeneration = true;
    } else {
      requireSecret(req, "x-internal-secret", "RIDE24_INTERNAL_SECRET");
      authorized = true;
    }

    if (!isUuid(body.booking_id)) {
      return jsonResponse(req, { error: "Nieprawidłowy booking_id" }, 400);
    }
    bookingId = body.booking_id;

    const admin = serviceClient();
    const booking = await loadBooking(admin, bookingId);

    if (!booking) {
      return jsonResponse(req, { error: "Rezerwacja nie istnieje" }, 404);
    }
    // Caravel requires supplier confirmation AFTER Stripe. The server must
    // refuse vouchers and confirmation emails until matching provider evidence
    // is durably persisted. This check runs before any voucher claim/retry.
    if(isCaravelVoucherBooking(booking)&&!isCaravelVoucherAllowed(booking)){
      return jsonResponse(req,{
        error:"CARAVEL_SUPPLIER_CONFIRMATION_REQUIRED",
        code:"CARAVEL_SUPPLIER_CONFIRMATION_REQUIRED",
      },409);
    }
    if (booking.status !== "paid") {
      return jsonResponse(req, {
        success: true,
        skipped: true,
        reason: "BOOKING_NOT_PAID",
      });
    }
    const {data:apiGuard,error:guardError}=await admin.from('bookings').select('provider_type,api_status,api_booking_reference,manual_review').eq('id',booking.id).maybeSingle();
    if(guardError||!apiGuard)throw Error('VOUCHER_API_STATE_UNAVAILABLE');
    if(apiGuard?.provider_type==='api') {
      const {data:w,error}=await admin.from('api_booking_workflows').select('state,paid_at,provider_reference').eq('booking_id',booking.id).maybeSingle();
      if(error||w?.state!=='confirmed'||!w.paid_at||apiGuard.manual_review||apiGuard.api_status!=='confirmed'
        ||!apiGuard.api_booking_reference||apiGuard.api_booking_reference!==w.provider_reference)
        return jsonResponse(req,{error:'API_CONFIRMATION_REQUIRED'},409);
    }
    if (!(await hasPaidPayment(admin, booking.id))) {
      return jsonResponse(
        req,
        { error: "Brak potwierdzonej płatności rezerwacji" },
        409,
      );
    }

    if (regeneration) {
      return jsonResponse(req, await regenerateExistingVoucher(admin, booking));
    }

    const claim = await claimVoucherGeneration(admin, booking.id);
    claimedVoucherId = claim.row.id;

    if (claim.state === "ready") {
      await queueConfirmationEmail(admin, booking.id);
      return jsonResponse(req, {
        success: true,
        existing: true,
        reservation_code:
          claim.row.reservation_code || booking.reservation_code,
      });
    }
    if (claim.state === "generating") {
      return jsonResponse(req, {
        success: true,
        existing: false,
        generating: true,
      }, 202);
    }

    const pdfBytes = await createVoucherPdf(admin, booking);
    uploadedPath = `vouchers/${booking.reservation_code}.pdf`;

    const { error: uploadError } = await admin.storage
      .from(VOUCHERS_BUCKET)
      .upload(uploadedPath, pdfBytes, {
        contentType: "application/pdf",
        cacheControl: "private, max-age=0, no-store",
        upsert: false,
      });

    if (uploadError) throw new Error("VOUCHER_UPLOAD_FAILED");

    const { data: saved, error: saveError } = await admin
      .from("vouchers")
      .update({
        reservation_code: booking.reservation_code,
        pdf_path: uploadedPath,
        status: "ready",
      })
      .eq("id", claim.row.id)
      .eq("booking_id", booking.id)
      .eq("status", "generating")
      .select("id")
      .maybeSingle();

    if (saveError || !saved) throw new Error("VOUCHER_SAVE_FAILED");

    claimedVoucherId = null;
    uploadedPath = null;

    await queueConfirmationEmail(admin, booking.id);

    return jsonResponse(req, {
      success: true,
      existing: false,
      reservation_code: booking.reservation_code,
    });
  } catch (error) {
    const admin = serviceClient();

    if (authorized && uploadedPath) {
      await admin.storage
        .from(VOUCHERS_BUCKET)
        .remove([uploadedPath])
        .catch(() => undefined);
    }
    if (authorized && bookingId) {
      await markVoucherError(
        admin,
        bookingId,
        claimedVoucherId,
      ).catch(() => undefined);
    }

    console.error(
      "generate-voucher",
      error instanceof Error && error.message === "INTERNAL_AUTH_FAILED"
        ? "INTERNAL_AUTH_FAILED"
        : "REQUEST_FAILED",
    );

    const publicError = publicErrorMessage(error);
    return jsonResponse(
      req,
      { error: publicError.message },
      publicError.status,
    );
  }
});
