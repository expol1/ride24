import {kayfleetLeadTimeAllowed,KAYFLEET_MIN_LEAD_MESSAGE} from "../_shared/kayfleet-contract.mjs";
import {effectiveLeadHours,leadTimeAllowed,leadTimeMessage} from "../_shared/booking-lead-time.mjs";
import { driverAgeAllowed, driverAgeLimits } from "../_shared/driver-age.mjs";
import { arventLicenseYears } from "../_shared/arvent-driver-eligibility.mjs";
import { arventLeadTimeAllowed, ARVENT_MIN_LEAD_MESSAGE } from "../_shared/arvent-kolaycar-contract.mjs";
import {isCaravelBooking,CARAVEL_PRE_CERTIFICATION_ERROR} from "../_shared/caravel-production-hold.mjs";
import { BookingOptionsError, assertAcceptedQuote, loadBookingOptions, makeBookingQuote, pricedExtrasEnabled, pricingContext, quoteChanged, pacoYoungDriverPricingRequired } from "../_shared/booking-options.mjs";
import { apiOnlinePaymentPln, assertApiOptionsQuote, assertApiPricingCompatible, assertApiQuoteContext, assertApiRequestedOptions } from "../_shared/api-quote-contract.mjs";
import { apiPaymentEnabled } from "../_shared/api-payment-runtime.ts";
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { rentalDuration, meetsMinimumRental } from "../_shared/rental-duration.ts";
import {
  authenticatedUser,
  corsHeaders,
  enforceRateLimit,
  isUuid,
  jsonResponse,
  publicErrorMessage,
  serviceClient,
} from "../_shared/ride24-security.ts";

type AdminClient = ReturnType<typeof serviceClient>;

type BookingBody = {
  car_class_id?: unknown;
  start_date?: unknown;
  end_date?: unknown;
  pickup_time?: unknown;
  return_time?: unknown;
  driver_id?: unknown;
  additional_driver_id?: unknown;
  main_driver_license_since?: unknown;
  premtimi_birth_date?: unknown;
  rentacarzone_additional_driver?: unknown;
  pickup_location?: unknown;
  return_location?: unknown;
  terms_accepted?: unknown;
  avia_personal_debit_card_acknowledged?: unknown;
  api_quote_id?: unknown;
  pricing_version?: unknown;
  pricing_fingerprint?: unknown;
  extras?: unknown;
};

type PartnerRelation = {
  id: string;
  active: boolean;
  account_status: string | null;
  currency: string | null;
  email: string | null;
  provider_type: "local" | "api";
  api_enabled: boolean;
  api_provider: string | null;
  rental_terms_url: string | null;
  rental_rules_url: string | null;
  min_rental_days: number;
  min_driver_age: number | null;
  max_driver_age: number | null;
  min_license_years: number | null;
  min_booking_lead_hours: number | null;
};

type CarRow = {
  allowed_location_ids: string[] | null;
  min_driver_age: number | null;
  id: string;
  partner_id: string;
  active: boolean;
  public_price: number | string | null;
  partner_discount_percent: number | string | null;
  partner_net_price: number | string | null;
  platform_margin_percent: number | string | null;
  final_customer_price: number | string | null;
  deposit_amount: number | string | null;
  mileage_limit: number | string | null;
  driver_included: boolean | null;
  features: Record<string, unknown>;
  partner: PartnerRelation;
};

type QuoteRow = {
  id: string;
  partner_id: string;
  car_class_id: string;
  external_group_id: string;
  pickup_location_external_id: string | null;
  dropoff_location_external_id: string | null;
  start_date: string;
  end_date: string;
  public_price_per_day: number | string;
  partner_discount_percent: number | string | null;
  platform_margin_percent: number | string | null;
  partner_net_total: number | string;
  commission_total: number | string;
  final_total: number | string;
  currency: string;
  expires_at: string;
  raw_response: unknown;
};

type ClaimedQuote = {
  row: QuoteRow;
  claimedAt: string;
};

type LocationRow = {
  id: string;
  location_name: string | null;
};

const MAX_REQUEST_BYTES = 16_384;
const MAX_LOCATION_LENGTH = 250;
const MAX_DRIVER_NAME_LENGTH = 250;
const MAX_BOOKING_DAYS = 366;
const PARTNER_RESPONSE_WINDOW_MS = 24 * 60 * 60 * 1_000;
const RATE_LIMIT_REQUESTS = 12;
const RATE_LIMIT_WINDOW_SECONDS = 60;
const DEFAULT_TIME = "10:00";
const PLATFORM_TERMS_VERSION = "v1.0";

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
  maxLength: number,
  fallback: string | null = null,
): string | null {
  if (value == null || value === "") return fallback;
  if (typeof value !== "string" && typeof value !== "number") return fallback;

  const text = String(value)
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!text) return fallback;
  return text.slice(0, maxLength);
}

function finiteNumber(value: unknown): number | null {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizedCurrency(value: unknown): string | null {
  const raw = String(value || "").trim().toUpperCase();
  const currency = raw === "TRL" ? "TRY" : raw;
  return /^[A-Z]{3}$/.test(currency) ? currency : null;
}

function safeCurrency(value: unknown): string {
  return normalizedCurrency(value) || "EUR";
}

function parseIsoDate(
  value: unknown,
): { text: string; timestamp: number } {
  if (
    typeof value !== "string"
    || !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) {
    throw new Error("Nieprawidłowe dane rezerwacji");
  }

  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(timestamp)) {
    throw new Error("Nieprawidłowe dane rezerwacji");
  }

  if (new Date(timestamp).toISOString().slice(0, 10) !== value) {
    throw new Error("Nieprawidłowe dane rezerwacji");
  }

  return { text: value, timestamp };
}

function cleanTime(value: unknown): string {
  return typeof value === "string"
      && /^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value)
    ? value
    : DEFAULT_TIME;
}

async function readJsonObject(
  req: Request,
): Promise<Record<string, unknown>> {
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
  if (!reader) throw new Error("Wymagane dane rezerwacji");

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

function normalizePartner(value: unknown): PartnerRelation | null {
  const row = firstRecord(value);
  if (
    !row
    || !isUuid(row.id)
    || !["local", "api"].includes(String(row.provider_type || "local"))
  ) {
    return null;
  }

  return {
    min_driver_age: row.min_driver_age == null ? null : finiteNumber(row.min_driver_age),
    max_driver_age: row.max_driver_age == null ? null : finiteNumber(row.max_driver_age),
    min_license_years: row.min_license_years == null ? null : finiteNumber(row.min_license_years),
    min_booking_lead_hours: Number.isInteger(row.min_booking_lead_hours) ? Number(row.min_booking_lead_hours) : null,
    id: row.id,
    active: row.active === true,
    account_status: cleanText(row.account_status, 50),
    currency: cleanText(row.currency, 10),
    email: cleanText(row.email, 254),
    provider_type: String(row.provider_type || "local") as "local" | "api",
    api_enabled: row.api_enabled === true,
    api_provider: cleanText(row.api_provider,80),
    rental_terms_url: cleanText(row.rental_terms_url, 2_000),
    rental_rules_url: cleanText(row.rental_rules_url, 2_000),
    min_rental_days: Number.isInteger(Number(row.min_rental_days)) && Number(row.min_rental_days) >= 1
      ? Number(row.min_rental_days) : 1,
  };
}

function normalizeCar(value: unknown): CarRow | null {
  if (
    !isRecord(value)
    || !isUuid(value.id)
    || !isUuid(value.partner_id)
  ) {
    return null;
  }

  const partner = normalizePartner(value.partners);
  if (!partner || partner.id !== value.partner_id) return null;

  return {
    min_driver_age: value.min_driver_age == null ? null : finiteNumber(value.min_driver_age),
    allowed_location_ids: Array.isArray(value.allowed_location_ids) ? value.allowed_location_ids.filter(v => typeof v === "string") : null,
    id: value.id,
    partner_id: value.partner_id,
    active: value.active === true,
    public_price:
      typeof value.public_price === "number"
        || typeof value.public_price === "string"
      ? value.public_price
      : null,
    partner_discount_percent:
      typeof value.partner_discount_percent === "number"
        || typeof value.partner_discount_percent === "string"
      ? value.partner_discount_percent
      : null,
    partner_net_price:
      typeof value.partner_net_price === "number"
        || typeof value.partner_net_price === "string"
      ? value.partner_net_price
      : null,
    platform_margin_percent:
      typeof value.platform_margin_percent === "number"
        || typeof value.platform_margin_percent === "string"
      ? value.platform_margin_percent
      : null,
    final_customer_price:
      typeof value.final_customer_price === "number"
        || typeof value.final_customer_price === "string"
      ? value.final_customer_price
      : null,
    deposit_amount:
      typeof value.deposit_amount === "number"
        || typeof value.deposit_amount === "string"
      ? value.deposit_amount
      : null,
    mileage_limit:
      typeof value.mileage_limit === "number"
        || typeof value.mileage_limit === "string"
      ? value.mileage_limit
      : null,
    driver_included: value.driver_included === true,
    features: isRecord(value.features) ? value.features : {},
    partner,
  };
}

function normalizeQuote(value: unknown): QuoteRow | null {
  if (
    !isRecord(value)
    || !isUuid(value.id)
    || !isUuid(value.partner_id)
    || !isUuid(value.car_class_id)
    || typeof value.external_group_id !== "string"
    || typeof value.start_date !== "string"
    || typeof value.end_date !== "string"
    || typeof value.currency !== "string"
    || typeof value.expires_at !== "string"
  ) {
    return null;
  }

  const requiredNumbers = [
    value.public_price_per_day,
    value.partner_net_total,
    value.commission_total,
    value.final_total,
  ];
  if (
    !requiredNumbers.every((item) => finiteNumber(item) !== null)
  ) {
    return null;
  }

  return {
    id: value.id,
    partner_id: value.partner_id,
    car_class_id: value.car_class_id,
    external_group_id: value.external_group_id.slice(0, 200),
    pickup_location_external_id: cleanText(
      value.pickup_location_external_id,
      200,
    ),
    dropoff_location_external_id: cleanText(
      value.dropoff_location_external_id,
      200,
    ),
    start_date: value.start_date,
    end_date: value.end_date,
    public_price_per_day: value.public_price_per_day as number | string,
    partner_discount_percent:
      typeof value.partner_discount_percent === "number"
        || typeof value.partner_discount_percent === "string"
      ? value.partner_discount_percent
      : null,
    platform_margin_percent:
      typeof value.platform_margin_percent === "number"
        || typeof value.platform_margin_percent === "string"
      ? value.platform_margin_percent
      : null,
    partner_net_total: value.partner_net_total as number | string,
    commission_total: value.commission_total as number | string,
    final_total: value.final_total as number | string,
    currency: value.currency,
    expires_at: value.expires_at,
    raw_response: value.raw_response,
  };
}

async function exchangeRate(currency: string, requireLive = false): Promise<number> {
  if (currency === "PLN") return 1;

  const tables = ["A", "B"] as const;
  for (const table of tables) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6_000);

    try {
      const response = await fetch(
        `https://api.nbp.pl/api/exchangerates/rates/${table}/${currency}/?format=json`,
        {
          headers: { Accept: "application/json" },
          signal: controller.signal,
          redirect: "error",
        },
      );

      if (response.status === 404) continue;
      if (!response.ok) throw new Error("NBP_HTTP_ERROR");

      const contentLength = Number(response.headers.get("content-length") || "0");
      if (Number.isFinite(contentLength) && contentLength > 64_000) {
        throw new Error("NBP_RESPONSE_TOO_LARGE");
      }

      const payload = await response.json();
      const payloadRecord = firstRecord(payload);
      const rates = Array.isArray(payloadRecord?.rates) ? payloadRecord.rates : [];
      const rate = Number(firstRecord(rates)?.mid);

      if (!Number.isFinite(rate) || rate <= 0) {
        throw new Error("NBP_INVALID_RATE");
      }
      return rate;
    } catch (error) {
      if (table === "B") {
        console.warn("create-booking-request NBP unavailable", currency);
      }
    } finally {
      clearTimeout(timeout);
    }
  }

  // Zachowujemy dotychczasowy awaryjny fallback wyłącznie dla EUR/USD.
  if (requireLive) throw new Error("Nie udało się pobrać aktualnego kursu NBP");
  if (currency === "USD") return 4.0;
  if (currency === "EUR") return 4.5;
  throw new Error("Nie udało się pobrać kursu waluty partnera");
}

async function releaseQuoteClaim(
  admin: AdminClient,
  claim: ClaimedQuote | null,
): Promise<void> {
  if (!claim) return;

  const { error } = await admin
    .from("api_quotes")
    .update({ used_at: null, booking_id: null })
    .eq("id", claim.row.id)
    .eq("used_at", claim.claimedAt)
    .is("booking_id", null);

  if (error) {
    console.error("create-booking-request quote release failed");
  }
}

async function claimApiQuote(
  admin: AdminClient,
  quoteId: string,
  car: CarRow,
  startDate: string,
  endDate: string,
  body: RequestBody,
): Promise<ClaimedQuote | null> {
  const now = new Date().toISOString();

  const { data: rawQuote, error: quoteError } = await admin
    .from("api_quotes")
    .select(
      "id, partner_id, car_class_id, external_group_id, pickup_location_external_id, dropoff_location_external_id, start_date, end_date, public_price_per_day, partner_discount_percent, platform_margin_percent, partner_net_total, commission_total, final_total, currency, expires_at, raw_response",
    )
    .eq("id", quoteId)
    .eq("partner_id", car.partner_id)
    .eq("car_class_id", car.id)
    .eq("start_date", startDate)
    .eq("end_date", endDate)
    .gt("expires_at", now)
    .is("used_at", null)
    .is("booking_id", null)
    .maybeSingle();

  const quote = normalizeQuote(rawQuote);
  if (quoteError || !quote) return null;
  assertApiQuoteContext(quote.raw_response, body);

  const publicPrice = finiteNumber(quote.public_price_per_day);
  const partnerNet = finiteNumber(quote.partner_net_total);
  const commission = finiteNumber(quote.commission_total);
  const finalTotal = finiteNumber(quote.final_total);
  const discount = finiteNumber(quote.partner_discount_percent ?? 0);
  const margin = finiteNumber(quote.platform_margin_percent ?? 25);

  if (
    publicPrice === null
    || publicPrice <= 0
    || partnerNet === null
    || partnerNet < 0
    || commission === null
    || commission < 0
    || finalTotal === null
    || finalTotal <= 0
    || Math.abs(partnerNet + commission - finalTotal) > 0.05
    || discount === null
    || discount < 0
    || discount > 50
    || margin === null
    || margin < 0
    || margin > 100
    || !normalizedCurrency(quote.currency)
  ) {
    return null;
  }

  const claimedAt = new Date().toISOString();
  const { data: claimed, error: claimError } = await admin
    .from("api_quotes")
    .update({ used_at: claimedAt })
    .eq("id", quote.id)
    .gt("expires_at", now)
    .is("used_at", null)
    .is("booking_id", null)
    .select("id")
    .maybeSingle();

  if (claimError || !claimed) return null;
  return { row: quote, claimedAt };
}

async function bindQuoteToBooking(
  admin: AdminClient,
  claim: ClaimedQuote,
  bookingId: string,
): Promise<boolean> {
  const { data, error } = await admin
    .from("api_quotes")
    .update({ booking_id: bookingId })
    .eq("id", claim.row.id)
    .eq("used_at", claim.claimedAt)
    .is("booking_id", null)
    .select("id")
    .maybeSingle();

  return !error && Boolean(data);
}

function dispatchFunctionUrl(): string {
  const rawUrl = Deno.env.get("SUPABASE_URL");
  if (!rawUrl) throw new Error("DISPATCH_CONFIGURATION_MISSING");

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("DISPATCH_CONFIGURATION_MISSING");
  }

  if (!["https:", "http:"].includes(url.protocol)) {
    throw new Error("DISPATCH_CONFIGURATION_MISSING");
  }

  url.pathname = "/functions/v1/api-booking-dispatch";
  url.search = "";
  url.hash = "";
  return url.toString();
}

async function dispatchApiBooking(
  bookingId: string,
): Promise<void> {
  const internalSecret = Deno.env.get("RIDE24_INTERNAL_SECRET");
  if (!internalSecret) {
    console.error("create-booking-request dispatch configuration missing");
    return;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);

  try {
    const response = await fetch(dispatchFunctionUrl(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-internal-secret": internalSecret,
      },
      body: JSON.stringify({ booking_id: bookingId }),
      signal: controller.signal,
      redirect: "error",
    });

    await response.body?.cancel().catch(() => undefined);
    if (!response.ok) {
      console.error(
        "create-booking-request dispatch failed",
        bookingId,
        response.status,
      );
    }
  } catch {
    console.error(
      "create-booking-request dispatch failed",
      bookingId,
      "NETWORK_ERROR",
    );
  } finally {
    clearTimeout(timeout);
  }
}

function emailWorkerUrl(): string {
  const rawUrl = Deno.env.get("SUPABASE_URL");
  if (!rawUrl) throw new Error("EMAIL_WORKER_CONFIGURATION_MISSING");

  const url = new URL(rawUrl);
  if (!['https:', 'http:'].includes(url.protocol)) {
    throw new Error("EMAIL_WORKER_CONFIGURATION_MISSING");
  }

  url.pathname = "/functions/v1/email-worker";
  url.search = "";
  url.hash = "";
  return url.toString();
}

async function triggerEmailWorker(bookingId: string): Promise<void> {
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!serviceRoleKey) {
    console.error("create-booking-request email worker configuration missing");
    return;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);

  try {
    const response = await fetch(emailWorkerUrl(), {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${serviceRoleKey}`,
        "apikey": serviceRoleKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ booking_id: bookingId }),
      signal: controller.signal,
      redirect: "error",
    });

    await response.body?.cancel().catch(() => undefined);
    if (!response.ok) {
      console.error(
        "create-booking-request email worker failed",
        bookingId,
        response.status,
      );
    }
  } catch {
    console.error(
      "create-booking-request email worker failed",
      bookingId,
      "NETWORK_ERROR",
    );
  } finally {
    clearTimeout(timeout);
  }
}

function partnerPushUrl(): string {
  const rawUrl = Deno.env.get("SUPABASE_URL");
  if (!rawUrl) throw new Error("PARTNER_PUSH_CONFIGURATION_MISSING");

  const url = new URL(rawUrl);
  if (!["https:", "http:"].includes(url.protocol)) {
    throw new Error("PARTNER_PUSH_CONFIGURATION_MISSING");
  }

  url.pathname = "/functions/v1/partner-push";
  url.search = "";
  url.hash = "";
  return url.toString();
}

async function triggerPartnerPush(bookingId: string): Promise<void> {
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!serviceRoleKey) {
    console.error("create-booking-request partner push configuration missing");
    return;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);

  try {
    const response = await fetch(partnerPushUrl(), {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${serviceRoleKey}`,
        "apikey": serviceRoleKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        booking_id: bookingId,
        type: "new_booking",
      }),
      signal: controller.signal,
      redirect: "error",
    });

    await response.body?.cancel().catch(() => undefined);

    if (!response.ok) {
      console.error(
        "create-booking-request partner push failed",
        bookingId,
        response.status,
      );
    }
  } catch {
    console.error(
      "create-booking-request partner push failed",
      bookingId,
      "NETWORK_ERROR",
    );
  } finally {
    clearTimeout(timeout);
  }
}

async function resolveApiLocation(
  admin: AdminClient,
  partnerId: string,
  externalId: string,
): Promise<LocationRow | null> {
  const { data, error } = await admin
    .from("partner_locations")
    .select("id, location_name")
    .eq("partner_id", partnerId)
    .eq("external_id", externalId)
    .eq("active", true)
    .maybeSingle();

  if (
    error
    || !isRecord(data)
    || !isUuid(data.id)
  ) {
    return null;
  }

  return {
    id: data.id,
    location_name: cleanText(data.location_name, MAX_LOCATION_LENGTH),
  };
}

async function resolveLocalLocation(
  admin: AdminClient,
  partnerId: string,
  locationName: string,
): Promise<LocationRow | null> {
  const { data, error } = await admin
    .from("partner_locations")
    .select("id, location_name")
    .eq("partner_id", partnerId)
    .eq("location_name", locationName)
    .eq("active", true)
    .maybeSingle();

  if (
    error
    || !isRecord(data)
    || !isUuid(data.id)
  ) {
    return null;
  }

  return {
    id: data.id,
    location_name: cleanText(data.location_name, MAX_LOCATION_LENGTH),
  };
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

  let quoteClaim: ClaimedQuote | null = null;

  try {
    const user = await authenticatedUser(req);
    const admin = serviceClient();

    await enforceRateLimit(
      admin,
      req,
      "create-booking-request",
      RATE_LIMIT_REQUESTS,
      RATE_LIMIT_WINDOW_SECONDS,
    );

    const body = await readJsonObject(req) as BookingBody;

    if (!isUuid(body.car_class_id)) {
      return jsonResponse(
        req,
        { error: "Nieprawidłowe dane rezerwacji" },
        400,
      );
    }

    const startDate = parseIsoDate(body.start_date);
    const endDate = parseIsoDate(body.end_date);
    const pickupTime = cleanTime(body.pickup_time);
    const returnTime = cleanTime(body.return_time);
    let duration: ReturnType<typeof rentalDuration>;
    try {
      duration = rentalDuration(startDate.text, endDate.text, pickupTime, returnTime);
    } catch (_) {
      return jsonResponse(req, { error: "Nieprawidłowy okres lub godziny wynajmu" }, 400);
    }
    const bookingDays = duration.billedDays;
    if (bookingDays < 1 || bookingDays > MAX_BOOKING_DAYS) {
      return jsonResponse(
        req,
        { error: "Data zwrotu musi być późniejsza niż data odbioru" },
        400,
      );
    }

    if (body.terms_accepted !== true) {
      return jsonResponse(
        req,
        { error: "Wymagana akceptacja regulaminów" },
        400,
      );
    }

    if (
      body.driver_id != null
      && body.driver_id !== ""
      && !isUuid(body.driver_id)
    ) {
      return jsonResponse(req, { error: "Nieprawidłowy kierowca" }, 400);
    }
    if (
      body.additional_driver_id != null
      && body.additional_driver_id !== ""
      && !isUuid(body.additional_driver_id)
    ) {
      return jsonResponse(req, { error: "Nieprawidłowy kierowca" }, 400);
    }

    const driverId = isUuid(body.driver_id) ? body.driver_id : null;
    const additionalDriverId = isUuid(body.additional_driver_id)
      ? body.additional_driver_id
      : null;

    if (
      driverId
      && additionalDriverId
      && driverId === additionalDriverId
    ) {
      return jsonResponse(
        req,
        {
          error:
            "Główny i dodatkowy kierowca nie mogą być tą samą osobą",
        },
        400,
      );
    }

    const { data: rawProfile, error: profileError } = await admin
      .from("profiles")
      .select("name, phone, age, license_since")
      .eq("id", user.id)
      .maybeSingle();

    const profile = isRecord(rawProfile) ? rawProfile : null;
    const profileName = cleanText(
      profile?.name,
      MAX_DRIVER_NAME_LENGTH,
    );
    const profilePhone = cleanText(profile?.phone, 80);
    // Licence date saved in the client's profile/driver list. Used only when
    // the client (e.g. an Android build without the field) does not send one.
    let savedMainDriverLicenseSince: string | null = typeof profile?.license_since === "string"
      ? profile.license_since : null;
    const profileAge = finiteNumber(profile?.age);

    if (
      profileError
      || !profileName
      || !profilePhone
      || profileAge === null
      || profileAge <= 0
      || profileAge > 120
    ) {
      return jsonResponse(
        req,
        { error: "Uzupełnij profil przed rezerwacją" },
        400,
      );
    }

    const { data: rawCar, error: carError } = await admin
      .from("car_classes")
      .select(`
        id,
        partner_id,
        active,
        allowed_location_ids,
        public_price,
        partner_discount_percent,
        partner_net_price,
        platform_margin_percent,
        final_customer_price,
        deposit_amount,
        mileage_limit,
        min_driver_age,
        driver_included,
        features,
        partners!inner(
          id,
          active,
          account_status,
          currency,
          email,
          provider_type,
          api_provider,
          api_enabled,
          api_provider,
          rental_terms_url,
          rental_rules_url,
          min_rental_days,
          min_driver_age,
          max_driver_age,
          min_license_years,
          min_booking_lead_hours
        )
      `)
      .eq("id", body.car_class_id)
      .maybeSingle();

    const car = normalizeCar(rawCar);
    if (
      carError
      || !car
      || car.active !== true
      || car.partner.active !== true
      || car.partner.account_status !== "active"
    ) {
      return jsonResponse(
        req,
        { error: "Wybrana grupa pojazdów nie jest dostępna" },
        400,
      );
    }

    // Caravel is *Stripe-before-supplier*, while this generic handler
    // immediately sends an API booking before Stripe. Refuse Caravel HERE,
    // before claiming a quote or inserting any booking, until the dedicated
    // flow + real clauses/v1 acceptance + certification are deployed.
    // The UUID also catches today's Caravel account (api_provider=custom).
    if (isCaravelBooking({
      partner_id: car.partner_id,
      partners: {api_provider: car.partner.api_provider},
    })) {
      return jsonResponse(req, {
        error: "Oferty Caravel są chwilowo niedostępne. Wybierz inną ofertę.",
        error_en: "Caravel reservations are not yet available.",
        code: CARAVEL_PRE_CERTIFICATION_ERROR,
      }, 409);
    }

    const isGoCarsBooking=car.partner.api_provider==="gocars";
    if(isGoCarsBooking) {
      const {loadPartnerCredentials}=await import("../_shared/partner-api.ts");
      const {gcSandboxCredentialAllowed}=await import("../_shared/gocars-environment.mjs");
      if(!gcSandboxCredentialAllowed(await loadPartnerCredentials(admin,car.partner_id),(k:string)=>Deno.env.get(k))
        ||!String(user.email||"").endsWith("@example.com")||body.pricing_version!==2)throw quoteChanged();
    }
    // A physical, named bank debit card is mandatory for AVIA Ride24 rentals
    // even when paying cash. Never collect/store actual card data here.
    const isAvia = car.partner_id === "91e04805-31da-4242-9e6f-b6075019d784";
    if (isAvia && body.avia_personal_debit_card_acknowledged !== true) {
      return jsonResponse(req, {
        code: "AVIA_PERSONAL_DEBIT_CARD_ACK_REQUIRED",
        error: "AVIA: potwierdź posiadanie fizycznej, imiennej karty debetowej z normalnego konta bankowego. Karty prepaid, wirtualne i anonimowe są niedozwolone także przy płatności gotówką.",
        error_en: "AVIA: confirm that the main driver will present a physical, named bank debit card linked to a regular bank account, even when paying cash. Prepaid, virtual and anonymous cards are prohibited."
      }, 400);
    }

    // Authoritative protection: old apps and direct API requests cannot bypass
    // the minimum even if they never saw the optional web notice.
    if (!meetsMinimumRental(duration, car.partner.min_rental_days)) {
      return jsonResponse(req, {
        error: "Minimalny okres wynajmu u tej wypożyczalni to " + car.partner.min_rental_days + " dni.",
        code: "MIN_RENTAL_DAYS",
        min_rental_days: car.partner.min_rental_days,
      }, 400);
    }

    let mainDriverName = profileName;
    let mainDriverAge = profileAge;
    let additionalDriverName: string | null = null;
    let additionalDriverAge: number | null = null;
    let savedAdditionalDriverLicenseSince: string | null = null;

    const driverIds = [driverId, additionalDriverId]
      .filter((id): id is string => Boolean(id));

    if (driverIds.length > 0) {
      const { data: rawDrivers, error: driversError } = await admin
        .from("drivers")
        .select("id, user_id, name, age, license_since")
        .in("id", driverIds);

      const drivers = (rawDrivers || [])
        .filter((value): value is Record<string, unknown> => isRecord(value));

      if (
        driversError
        || drivers.length !== driverIds.length
        || drivers.some((driver) => driver.user_id !== user.id)
      ) {
        return jsonResponse(
          req,
          { error: "Nieprawidłowy kierowca" },
          403,
        );
      }

      const mainDriver = driverId
        ? drivers.find((driver) => driver.id === driverId)
        : null;
      const additionalDriver = additionalDriverId
        ? drivers.find((driver) => driver.id === additionalDriverId)
        : null;

      if (mainDriver) {
        const name = cleanText(
          mainDriver.name,
          MAX_DRIVER_NAME_LENGTH,
        );
        const age = finiteNumber(mainDriver.age);
        if (!name || age === null || age <= 0 || age > 120) {
          return jsonResponse(
            req,
            { error: "Nieprawidłowy kierowca" },
            400,
          );
        }
        mainDriverName = name;
        mainDriverAge = age;
        savedMainDriverLicenseSince = typeof mainDriver.license_since === "string"
          ? mainDriver.license_since : null;
      }

      if (additionalDriver) {
        const name = cleanText(
          additionalDriver.name,
          MAX_DRIVER_NAME_LENGTH,
        );
        const age = finiteNumber(additionalDriver.age);
        if (!name || age === null || age <= 0 || age > 120) {
          return jsonResponse(
            req,
            { error: "Nieprawidłowy kierowca" },
            400,
          );
        }
        additionalDriverName = name;
        additionalDriverAge = age;
        savedAdditionalDriverLicenseSince = typeof additionalDriver.license_since === "string"
          ? additionalDriver.license_since : null;
      }
    }

    if (!driverAgeAllowed(mainDriverAge, car, car.partner) || (additionalDriverAge !== null && !driverAgeAllowed(additionalDriverAge, car, car.partner))) {
      const limits = driverAgeLimits(car, car.partner);
      const range = limits.max === null ? `${limits.min}+` : `${limits.min}–${limits.max}`;
      return jsonResponse(req, {code:"DRIVER_AGE_NOT_ALLOWED", error:`Wymagany wiek każdego kierowcy: ${range} lat.`, error_en:`Each driver must meet the age requirement: ${range}.`}, 400);
    }

    const isPremtimiBooking = car.partner_id === "510e5ce5-60e7-4c51-82d5-0308bcf9b446";
    const isRentACarZoneBooking = car.partner_id === "7fe075ea-60b1-44af-8f83-a18cd269e445";
    // Rent a Car Zone: the free second driver is always one of the customer's
    // saved drivers (additional_driver_id). Typed details (which carried a date
    // of birth) are no longer accepted, stored or sent to the partner.
    const rczTypedAdditional = isRecord(body.rentacarzone_additional_driver)
      && Object.values(body.rentacarzone_additional_driver).some((v) => typeof v === "string" && v.trim() !== "");
    if (isRentACarZoneBooking && rczTypedAdditional) {
      return jsonResponse(req, {
        code: "RCZ_ADDITIONAL_DRIVER_SAVED_REQUIRED",
        error: "Wybierz dodatkowego kierowcę z listy zapisanych kierowców w Profilu.",
        error_en: "Choose the additional driver from your saved drivers in Profile.",
      }, 400);
    }
    // Arvent (production rule, kept for older APKs): the date saved for the
    // SELECTED main driver always wins, so a form can never apply another
    // person's date. A typed date is used only when that person has none saved,
    // and only if it is a real past calendar date; the licence-experience
    // checks below then apply to it exactly as to a saved date.
    const isArventBooking = car.partner.api_provider === "arvent_kolaycar";
    const typedLicenseSince = typeof body.main_driver_license_since === "string"
      && /^\d{4}-\d{2}-\d{2}$/.test(body.main_driver_license_since)
      && new Date(body.main_driver_license_since + "T00:00:00Z").toISOString().slice(0, 10) === body.main_driver_license_since
      && body.main_driver_license_since >= "1900-01-01"
      && body.main_driver_license_since <= new Date().toISOString().slice(0, 10)
      ? body.main_driver_license_since : null;
    const mainDriverLicenseSince = isArventBooking
      ? (savedMainDriverLicenseSince || typedLicenseSince)
      : savedMainDriverLicenseSince;
    // Arvent has explicitly confirmed that no secondary driver's identity
    // or licence information is needed online: the person presents their
    // licence to Arvent staff at pickup. The certified paid extra is selected
    // via the supplier-priced extras quote, not additional_driver_id.
    if (isArventBooking && additionalDriverId) {
      return jsonResponse(req, {
        code: "ARVENT_ADDITIONAL_DRIVER_IDENTITY_NOT_REQUIRED",
        error: "W Arvent wybierz dodatek „Dodatkowy kierowca”, bez wybierania osoby z profilu.",
        error_en: "For Arvent select the Additional driver extra without choosing a saved person.",
      }, 400);
    }

    // Local partner rule is opt-in: unset/zero has NO effect on existing bookings.
    // Measure completed calendar years at pickup for BOTH drivers.
    // Shared helper performs date validation; this does not change Arvent checks.
    const localMinLicenseYears = car.partner.provider_type === "local"
      && Number.isInteger(car.partner.min_license_years)
      && Number(car.partner.min_license_years) >= 1
      && Number(car.partner.min_license_years) <= 50
      ? Number(car.partner.min_license_years) : 0;
    if (isGoCarsBooking && ((arventLicenseYears(mainDriverLicenseSince,startDate.text)??0)<1 ||
      (additionalDriverId&&(arventLicenseYears(savedAdditionalDriverLicenseSince,startDate.text)??0)<1))) {
      return jsonResponse(req,{code:"GOCARS_LICENCE_TENURE",error:"Każdy kierowca musi mieć prawo jazdy od co najmniej roku.",error_en:"Each driver must have held a driving licence for at least one year."},400);
    }
    if (localMinLicenseYears > 0) {
      const mainYears = arventLicenseYears(mainDriverLicenseSince, startDate.text);
      if (mainYears === null) {
        return jsonResponse(req, {
          code: "LOCAL_MAIN_DRIVER_LICENSE_DATE_REQUIRED",
          error: "Uzupełnij datę pierwszego uzyskania prawa jazdy głównego kierowcy w Profilu.",
          error_en: "Enter the main driver's original driving licence date in Profile.",
        }, 400);
      }
      if (mainYears < localMinLicenseYears) {
        return jsonResponse(req, {
          code: "LOCAL_MAIN_DRIVER_LICENSE_TOO_SHORT",
          min_license_years: localMinLicenseYears,
          error: `Główny kierowca musi mieć prawo jazdy od co najmniej ${localMinLicenseYears} lat w dniu odbioru.`,
          error_en: `The main driver must have at least ${localMinLicenseYears} years of driving licence experience at pickup.`,
        }, 400);
      }
      if (additionalDriverId) {
        const additionalYears = arventLicenseYears(savedAdditionalDriverLicenseSince, startDate.text);
        if (additionalYears === null) {
          return jsonResponse(req, {
            code: "LOCAL_ADDITIONAL_DRIVER_LICENSE_DATE_REQUIRED",
            error: "Uzupełnij datę pierwszego uzyskania prawa jazdy dodatkowego kierowcy w Profilu.",
            error_en: "Enter the additional driver's original driving licence date in Profile.",
          }, 400);
        }
        if (additionalYears < localMinLicenseYears) {
          return jsonResponse(req, {
            code: "LOCAL_ADDITIONAL_DRIVER_LICENSE_TOO_SHORT",
            min_license_years: localMinLicenseYears,
            error: `Dodatkowy kierowca musi mieć prawo jazdy od co najmniej ${localMinLicenseYears} lat w dniu odbioru.`,
            error_en: `The additional driver must have at least ${localMinLicenseYears} years of driving licence experience at pickup.`,
          }, 400);
        }
      }
    }
    // Arvent reservations require the main driver's first name AND surname.
    if(car.partner.api_provider==="kayfleet" && !kayfleetLeadTimeAllowed(startDate.text,pickupTime)) {
      return jsonResponse(req,{code:"KAYFLEET_MIN_LEAD_TIME",error:KAYFLEET_MIN_LEAD_MESSAGE.pl,error_en:KAYFLEET_MIN_LEAD_MESSAGE.en},400);
    }
    // Common minimum lead time (partners.min_booking_lead_hours; locals default 48 h).
    // Applies to every partner; Fast/Arvent keep their own supplier checks as well,
    // so a configured value can only make them stricter, never weaker.
    {
      const leadHours = effectiveLeadHours(car.partner);
      if (leadHours > 0) {
        const { data: leadLocation } = await admin.from("partner_locations").select("country")
          .eq("partner_id", car.partner_id).eq("location_name", cleanText(body.pickup_location, 250)).maybeSingle();
        if (!leadTimeAllowed(car.partner, leadLocation?.country, startDate.text, pickupTime)) {
          const m = leadTimeMessage(leadHours);
          return jsonResponse(req, { code: "BOOKING_MIN_LEAD_TIME", min_lead_hours: leadHours, error: m.pl, error_en: m.en }, 400);
        }
      }
    }
    // Arvent: at least 47 hours between now and pickup (Turkey time).
    if (isArventBooking && !arventLeadTimeAllowed(startDate.text, pickupTime)) {
      return jsonResponse(req, {
        code: "ARVENT_MIN_LEAD_TIME",
        error: ARVENT_MIN_LEAD_MESSAGE.pl,
        error_en: ARVENT_MIN_LEAD_MESSAGE.en,
      }, 400);
    }
    if (isArventBooking && String(mainDriverName || "").trim().split(/\s+/).length < 2) {
      return jsonResponse(req,{
        code:"ARVENT_DRIVER_SURNAME_REQUIRED",
        error:"Podaj imię i nazwisko głównego kierowcy (w profilu lub na liście kierowców).",
        error_en:"Enter the main driver's first name and surname (in your profile or driver list)."
      },400);
    }
    if (isArventBooking && arventLicenseYears(mainDriverLicenseSince,startDate.text) === null) {
      return jsonResponse(req,{
        code:"ARVENT_LICENSE_DATE_REQUIRED",
        error:"Uzupełnij w profilu datę pierwszego uzyskania prawa jazdy głównego kierowcy.",
        error_en:"Add the main driver's original driving-licence date in your profile."
      },400);
    }

    let baseTotal: number;
    let commission: number;
    let finalTotal: number;
    let publicPriceSnapshot = finiteNumber(car.public_price) ?? 0;
    let partnerDiscountSnapshot =
      finiteNumber(car.partner_discount_percent) ?? 0;
    let platformMarginSnapshot =
      finiteNumber(car.platform_margin_percent) ?? 25;
    let apiQuoteId: string | null = null;
    let apiPickupExternalId: string | null = null;
    let apiDropoffExternalId: string | null = null;
    let apiQuoteCurrency: string | null = null;

    if (car.partner.provider_type === "api") {
      if (!await apiPaymentEnabled(admin)) return jsonResponse(req, {error:"Rezerwacje API są chwilowo wstrzymane podczas weryfikacji płatności.",code:"API_PAYMENT_FLOW_PAUSED"},503);
      // Premtimi only: with public sales closed, the server-named owner admin
      // may book in the LIVE environment (controlled booking). Off by default.
      let premtimiControlled = false;
      if (isPremtimiBooking && car.partner.api_enabled !== true) {
        const { premtimiControlledAccess } = await import("../_shared/premtimi-controlled-access.mjs");
        premtimiControlled = (await premtimiControlledAccess(admin, user.id)).canBook === true;
      }
      // Rent a Car Zone: its own per-partner switch on top of the sales flag; with
      // public sales closed only the controlled owner admin in LIVE (off by default).
      let rentACarZoneClosed = false;
      let rentACarZoneControlled = false;
      if (isRentACarZoneBooking) {
        const { rczSalesOpen } = await import("../_shared/rentacarzone-environment.mjs");
        const env = (k: string) => Deno.env.get(k);
        if (!rczSalesOpen(car.partner, env)) {
          const { rczEntryAllowed } = await import("../_shared/rentacarzone-controlled-access.mjs");
          rentACarZoneControlled = await rczEntryAllowed(admin, car.partner, user.id, env);
          rentACarZoneClosed = !rentACarZoneControlled;
        }
      }
      if (
        // Premtimi expression unchanged; Rent a Car Zone controlled owner added separately.
        ((car.partner.api_enabled !== true && !premtimiControlled) && !rentACarZoneControlled)
        || rentACarZoneClosed
        || !isUuid(body.api_quote_id)
      ) {
        return jsonResponse(
          req,
          {
            error:
              "Oferta API wygasła. Wróć do wyników i wybierz ją ponownie.",
          },
          409,
        );
      }

      if(body.pricing_version!==2) assertApiRequestedOptions(body);
      await assertApiPricingCompatible(admin, car.partner_id, car.partner.api_provider || "custom");
      quoteClaim = await claimApiQuote(
        admin,
        body.api_quote_id,
        car,
        startDate.text,
        endDate.text,
        body,
      );
      if (!quoteClaim) {
        return jsonResponse(
          req,
          {
            error:
              "Oferta API wygasła. Wróć do wyników i wybierz ją ponownie.",
          },
          409,
        );
      }

      const quote = quoteClaim.row;
      // A server-minted pilot quote is strictly bound to the prior test
      // account. Never let a shared quote ID expose a test reservation.
      if(isArventBooking && isRecord(quote.raw_response) && quote.raw_response.arvent_pilot===true){
        const {arventPilotAccess,arventPilotQuoteRoute}=await import("../_shared/arvent-kolaycar-contract.mjs");
        if(!await arventPilotAccess(admin,user.id,arventPilotQuoteRoute(quote,body.pickup_time,body.return_time)))
          throw quoteChanged();
        const raw=quote.raw_response as any;
        const accepted=raw.ride24_options?.arvent_extra;
        if(body.pricing_version!==2 || accepted?.pricing_certified!==true || accepted.driver_code!=="Mn41"
          || !Array.isArray(accepted.selected) || accepted.selected.length!==1
          || accepted.selected[0]?.code!=="Mn41" || accepted.selected[0]?.quantity!==1
          || accepted.selected[0]?.kind!=="additional_driver" || !(accepted.extras_cents>0))
          throw new BookingOptionsError("ARVENT_PILOT_DRIVER_REQUIRED",
            "W rezerwacji certyfikacyjnej wybierz dodatkowego kierowcę.",
            "Select the additional driver for the certification booking.",409);
      }
      baseTotal = finiteNumber(quote.partner_net_total)!;
      commission = finiteNumber(quote.commission_total)!;
      finalTotal = finiteNumber(quote.final_total)!;
      publicPriceSnapshot = finiteNumber(quote.public_price_per_day)!;
      partnerDiscountSnapshot =
        finiteNumber(quote.partner_discount_percent) ?? 0;
      platformMarginSnapshot =
        finiteNumber(quote.platform_margin_percent) ?? 25;
      apiQuoteId = quote.id;
      apiPickupExternalId = quote.pickup_location_external_id;
      apiDropoffExternalId =
        quote.dropoff_location_external_id
        || quote.pickup_location_external_id;
      apiQuoteCurrency = quote.currency;
    } else {
      const { data: pricingData, error: pricingError } = await admin.rpc(
        "calculate_booking_price",
        {
          car_id: car.id,
          start_date: startDate.text,
          // Virtual pricing end date reflects billed 24h blocks; actual pickup
          // and return dates/times remain unchanged in the reservation.
          end_date: duration.pricingEndDate,
        },
      );

      const pricing = firstRecord(pricingData);
      if (pricingError || !pricing) {
        throw new Error("Nie udało się obliczyć ceny");
      }

      baseTotal = finiteNumber(pricing.base_total) ?? Number.NaN;
      commission = finiteNumber(pricing.commission) ?? Number.NaN;
      finalTotal = finiteNumber(pricing.final_total) ?? Number.NaN;
      publicPriceSnapshot =
        finiteNumber(pricing.public_price_per_day) ?? Number.NaN;
      partnerDiscountSnapshot =
        finiteNumber(pricing.partner_discount_percent) ?? Number.NaN;
      platformMarginSnapshot =
        finiteNumber(pricing.platform_margin_percent) ?? Number.NaN;
    }

    if (
      ![
        baseTotal,
        commission,
        finalTotal,
        publicPriceSnapshot,
        partnerDiscountSnapshot,
        platformMarginSnapshot,
      ].every((value) => Number.isFinite(value) && value >= 0)
      || publicPriceSnapshot <= 0
      || partnerDiscountSnapshot > 100
      || platformMarginSnapshot > 100
      || finalTotal <= 0
      || Math.abs(baseTotal + commission - finalTotal) > 0.05
    ) {
      throw new Error("Nieprawidłowy wynik kalkulacji ceny");
    }

    const { data: loyaltyData, error: loyaltyError } = await admin.rpc(
      "calculate_loyalty_discount",
      { p_user_id: user.id },
    );
    if (loyaltyError) throw new Error("Nie udało się obliczyć rabatu");

    const loyaltyValue = Array.isArray(loyaltyData)
      ? loyaltyData[0]
      : loyaltyData;
    const discountPercent = Math.max(
      0,
      Math.min(20, finiteNumber(loyaltyValue) ?? 0),
    );

    const currency = safeCurrency(
      apiQuoteCurrency || car.partner.currency || "EUR",
    );
    const rate = await exchangeRate(currency, isPremtimiBooking || isRentACarZoneBooking || car.partner.api_provider === "arvent_kolaycar");
    let onlinePaymentPln = apiOnlinePaymentPln(commission, rate, discountPercent);

    if (
      !Number.isFinite(rate)
      || rate <= 0
      || !Number.isFinite(onlinePaymentPln)
      || onlinePaymentPln < 0
    ) {
      throw new Error("Nieprawidłowy wynik kalkulacji ceny");
    }

    let pickupName = cleanText(
      body.pickup_location,
      MAX_LOCATION_LENGTH,
      "Do ustalenia",
    )!;
    let returnName = cleanText(
      body.return_location,
      MAX_LOCATION_LENGTH,
      pickupName,
    )!;

    let pickupLocation: LocationRow | null = null;
    let dropoffLocation: LocationRow | null = null;

    if (apiQuoteId) {
      if (!apiPickupExternalId) {
        await releaseQuoteClaim(admin, quoteClaim);
        quoteClaim = null;
        return jsonResponse(
          req,
          {
            error:
              "Lokalizacja odbioru oferty API nie jest już dostępna",
          },
          409,
        );
      }

      pickupLocation = await resolveApiLocation(
        admin,
        car.partner_id,
        apiPickupExternalId,
      );
      if (!pickupLocation) {
        await releaseQuoteClaim(admin, quoteClaim);
        quoteClaim = null;
        return jsonResponse(
          req,
          {
            error:
              "Lokalizacja odbioru oferty API nie jest już dostępna",
          },
          409,
        );
      }
      pickupName = pickupLocation.location_name || pickupName;

      dropoffLocation = await resolveApiLocation(
        admin,
        car.partner_id,
        apiDropoffExternalId || apiPickupExternalId,
      );
      if (!dropoffLocation) {
        await releaseQuoteClaim(admin, quoteClaim);
        quoteClaim = null;
        return jsonResponse(
          req,
          {
            error:
              "Lokalizacja zwrotu oferty API nie jest już dostępna",
          },
          409,
        );
      }
      returnName = dropoffLocation.location_name || returnName;
    } else {
      pickupLocation = await resolveLocalLocation(
        admin,
        car.partner_id,
        pickupName,
      );
      dropoffLocation = await resolveLocalLocation(
        admin,
        car.partner_id,
        returnName,
      );
      // Sprawdzamy oba punkty po ID właściciela samochodu, nie globalnej nazwie.
      // Zapobiega mieszaniu punktów dwóch wypożyczalni przez starsze klienty.
      if (!pickupLocation || !dropoffLocation) {
        return jsonResponse(
          req,
          { error: "Wybrany partner nie obsługuje wskazanej lokalizacji odbioru lub zwrotu. Wróć do wyszukiwarki i wybierz punkt z jego oferty." },
          409,
        );
      }
      pickupName = pickupLocation.location_name || pickupName;
      returnName = dropoffLocation.location_name || returnName;
    }

    // Revalidate against the database after resolving both partner-owned
    // locations. This also blocks stale Android clients and forged requests.
    if (car.partner.provider_type === "local" && car.allowed_location_ids !== null) {
      const allowed = car.allowed_location_ids;
      if (!Array.isArray(allowed) || !pickupLocation || !dropoffLocation
          || !allowed.includes(pickupLocation.id) || !allowed.includes(dropoffLocation.id)) {
        return jsonResponse(req, {
          error: "Ta grupa pojazdów jest dostępna tylko w wyznaczonych lokalizacjach. Wróć do wyszukiwarki i wybierz dostępny punkt.",
          code: "VEHICLE_LOCATION_UNAVAILABLE"
        }, 409);
      }
    }

    let pricingItemsSnapshot = null;
    const selections = body.extras ?? [];
    if (!Array.isArray(selections) || selections.length > 20) throw quoteChanged();
    if (car.partner.provider_type === "api") {
      // API provider quotes remain authoritative, including their own services.
      const raw=quoteClaim?.row.raw_response;
      pricingItemsSnapshot=assertApiOptionsQuote(raw,body,user.id,
        [mainDriverAge,...(additionalDriverAge!==null?[additionalDriverAge]:[])]);
      if(isGoCarsBooking && (!pricingItemsSnapshot || !quoteClaim || !isRecord(raw) || !isRecord(raw.provider_quote_data)))throw quoteChanged();
      if (isPremtimiBooking) {
        const {buildAcceptedRequest}=await import("../_shared/premtimi-fulfillment.mjs");
        if (!pricingItemsSnapshot || !quoteClaim || !isRecord(raw) || !isRecord(raw.premtimi)) throw quoteChanged();
        try {
          buildAcceptedRequest(raw.premtimi,{name:mainDriverName,email:user.email,phone:profilePhone,
            birth:body.premtimi_birth_date,licence:mainDriverLicenseSince,additional:additionalDriverName},
            "R24-SBX-VALIDATE",pricingItemsSnapshot.partner_cents/100);
        } catch {
          throw new BookingOptionsError("PREMTIMI_DRIVER_OR_QUOTE_INVALID",
            "Sprawdź datę urodzenia, dane kierowcy i aktualną cenę.",
            "Check the date of birth, driver details and current price.",400);
        }
        // Store DOB only in the claimed, server-only quote. The form never sees other customers' details.
        const saved=await admin.from("api_quotes").update({raw_response:{...raw,
          premtimi:{...raw.premtimi,birth:body.premtimi_birth_date}}}).eq("id",quoteClaim.row.id)
          .eq("used_at",quoteClaim.claimedAt).is("booking_id",null).select("id").maybeSingle();
        if(saved.error || !saved.data) throw quoteChanged();
      }
      if (isRentACarZoneBooking) {
        // The partner receives the drivers' saved ages (driverAge, minimum 25);
        // no date of birth is collected, stored or sent.
        const {rczBookingRequest,rczAdditionalDriver}=await import("../_shared/rentacarzone-catalog.mjs");
        if (!pricingItemsSnapshot || !quoteClaim || !isRecord(raw) || !isRecord(raw.rentacarzone)) throw quoteChanged();
        const accepted=raw.rentacarzone as Record<string, unknown>;
        // Free second driver (optional): one of this customer's saved drivers
        // (ownership checked above). Validated here; never logged.
        let second: {firstName:string,lastName:string,driverAge:number,licenceNumber?:string}|null=null;
        if (additionalDriverId) {
          const parts=String(additionalDriverName??"").trim().split(/\s+/);
          if (parts.length<2) throw new BookingOptionsError("RCZ_ADDITIONAL_DRIVER_INVALID",
            "Uzupełnij imię i nazwisko dodatkowego kierowcy w Profilu.","Add the additional driver's first and last name in Profile.",400);
          try {
            second=rczAdditionalDriver({first_name:parts[0],last_name:parts.slice(1).join(" "),age:additionalDriverAge});
          } catch (e) {
            const young=e instanceof Error && e.message==="RCZ_ADDITIONAL_DRIVER_TOO_YOUNG";
            throw new BookingOptionsError(young?"RCZ_ADDITIONAL_DRIVER_TOO_YOUNG":"RCZ_ADDITIONAL_DRIVER_INVALID",
              young?"Dodatkowy kierowca musi mieć co najmniej 25 lat.":"Sprawdź imię, nazwisko i wiek dodatkowego kierowcy w Profilu.",
              young?"The additional driver must be at least 25.":"Check the additional driver's first name, last name and age in Profile.",400);
          }
        }
        try {
          rczBookingRequest({offerId:"validate",partnerReference:"R24-RCZT-validate",
            expectedTotal:Number((pricingItemsSnapshot as Record<string, unknown>).partner_cents)/100,
            driver:{name:mainDriverName,email:user.email,phone:profilePhone,age:mainDriverAge},
            extras:(Array.isArray(accepted.extras)?accepted.extras:[]) as never[],
            additionalDriver:second});
        } catch (e) {
          const young=e instanceof Error && e.message==="RCZ_DRIVER_TOO_YOUNG";
          throw new BookingOptionsError(young?"DRIVER_AGE_NOT_ALLOWED":"RCZ_DRIVER_OR_QUOTE_INVALID",
            young?"Główny kierowca musi mieć co najmniej 25 lat.":"Sprawdź wiek (min. 25 lat), dane kierowcy i aktualną cenę.",
            young?"The main driver must be at least 25.":"Check the age (minimum 25), driver details and current price.",400);
        }
        if (second) additionalDriverName=`${second.firstName} ${second.lastName}`.slice(0,200);
        // The second driver (name and saved age) is kept only in the claimed, server-only quote.
        const saved=await admin.from("api_quotes").update({raw_response:{...raw,
          rentacarzone:{...accepted,additionalDriver:second}}}).eq("id",quoteClaim.row.id)
          .eq("used_at",quoteClaim.claimedAt).is("booking_id",null).select("id").maybeSingle();
        if(saved.error || !saved.data) throw quoteChanged();
      }
      if(isArventBooking && pricingItemsSnapshot) {
        const accepted=raw?.ride24_options?.arvent_extra;
        // Arvent selected quotes must have a supplier-bound extras breakdown
        // produced by booking-options, not just an arbitrary Renteon snapshot.
        if(!accepted || accepted.pricing_certified!==true ||
            !Array.isArray(accepted.selected) ||
            !Number.isSafeInteger(accepted.rental_cents) ||
            !Number.isSafeInteger(accepted.extras_cents) ||
            accepted.rental_cents+accepted.extras_cents!==pricingItemsSnapshot.partner_cents ||
            additionalDriverId || accepted.selected.some((x:any)=>(x.code==="2" && !(x.required && x.total_cents===0)) ||
              (x.kind==="additional_driver" && (x.code!==accepted.driver_code || x.quantity!==1))))
          throw quoteChanged();
      }
      if(pricingItemsSnapshot) {
        const p=pricingItemsSnapshot;
        if(p.currency!==currency || p.exchange_rate!==rate || p.partner_cents!==Math.round(baseTotal*100)
          ||p.gross_cents!==Math.round(finalTotal*100)
          ||p.loyalty_discount_cents!==Math.round(p.commission_cents*discountPercent/100))throw quoteChanged();
        onlinePaymentPln=p.online_pln_cents/100;
      }
    } else if (await pricedExtrasEnabled(admin)) {
      const options = await loadBookingOptions(admin, car.partner_id, pickupName, returnName);
      if (body.pricing_version !== 2) {
        if (pacoYoungDriverPricingRequired(car.partner_id,[mainDriverAge,...(additionalDriverAge !== null ? [additionalDriverAge] : [])])) {
          throw new BookingOptionsError('PRICING_UPDATE_REQUIRED','Zaktualizuj aplikację lub dokończ rezerwację na ride24.pl, aby naliczyć dopłatę za młodego kierowcę.','Update the app or book at ride24.pl to calculate the young-driver surcharge.');
        }
        assertAcceptedQuote(body, {}, options);
        if (additionalDriverId && options.catalog.some(x => x.code === "additional_driver")) {
          throw new BookingOptionsError("PRICING_UPDATE_REQUIRED", "Zaktualizuj aplikację lub dokończ rezerwację na ride24.pl.", "Update the app or book at ride24.pl.");
        }
      } else {
      if ((options.timeRules.length || options.timeBlocks.length) && (
        typeof body.pickup_time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(body.pickup_time)
        || typeof body.return_time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(body.return_time)
      )) throw new BookingOptionsError("TIME_REQUIRED", "Wybierz poprawną godzinę odbioru i zwrotu.", "Select valid pickup and return times.", 400);
      const context = pricingContext({userId:user.id, carId:car.id, startDate:startDate.text,
        endDate:endDate.text, pickupTime, returnTime, additionalDriverId}, options);
      const { snapshot, publicQuote } = await makeBookingQuote({options, selections, partnerId:car.partner_id,
        driverAges:[mainDriverAge,...(additionalDriverAge !== null ? [additionalDriverAge] : [])],
        hasAdditionalDriver:Boolean(additionalDriverId), context,
        rental:{base_total:baseTotal, final_total:finalTotal}, days:bookingDays,
        marginPercent:platformMarginSnapshot, loyaltyPercent:discountPercent,
        currency, exchangeRate:rate});
      if (assertAcceptedQuote(body, publicQuote, options)) {
        pricingItemsSnapshot = snapshot;
        baseTotal = snapshot.partner_cents / 100;
        commission = snapshot.commission_cents / 100;
        finalTotal = snapshot.gross_cents / 100;
        onlinePaymentPln = snapshot.online_pln_cents / 100;
      }
      }
    } else if (body.pricing_version === 2 || selections.length || pacoYoungDriverPricingRequired(car.partner_id,[mainDriverAge,...(additionalDriverAge !== null ? [additionalDriverAge] : [])])) {
      // Emergency switch must never silently discard already-selected extras.
      throw quoteChanged();
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const partnerResponseDeadline = new Date(
      now.getTime() + PARTNER_RESPONSE_WINDOW_MS,
    ).toISOString();

    const driverHours = cleanText(
      car.features.driverHours,
      500,
    );

    // What the client actually booked (group + example car), independent of
    // later catalogue changes or deactivation. Display only.
    const { data: carDisplay } = await admin.from("car_classes")
      .select("class_code, description, example_model, transmission").eq("id", car.id).maybeSingle();
    const offered = car.partner.provider_type === "api" && isRecord(quoteClaim?.row.raw_response)
      && isRecord(quoteClaim?.row.raw_response.ride24_display) ? quoteClaim?.row.raw_response.ride24_display : null;
    const pick = (key: string, max: number) => cleanText(offered?.[key], max) || cleanText((carDisplay as Record<string, unknown> | null)?.[key], max) || null;
    const vehicleSnapshot = {
      class_code: pick("class_code", 2),
      group_name: cleanText(offered?.group_name, 60) || null,
      example_model: pick("example_model", 120),
      description: pick("description", 200),
      transmission: pick("transmission", 30),
      sipp: cleanText(offered?.sipp, 8) || null,
    };

    const insertPayload = {
      vehicle_snapshot: vehicleSnapshot,
      ...(pricingItemsSnapshot ? {pricing_items_snapshot:pricingItemsSnapshot} : {}),
      car_class_id: car.id,
      partner_id: car.partner_id,
      client_id: user.id,
      pickup_location_id: pickupLocation?.id || null,
      dropoff_location_id: dropoffLocation?.id || null,
      start_date: startDate.text,
      end_date: endDate.text,
      pickup_time: pickupTime,
      return_time: returnTime,
      status: car.partner.provider_type === "api" ? "awaiting_payment" : "pending",
      ...(car.partner.provider_type === "api" ? {api_status:"payment_awaiting_payment",payment_deadline:new Date(now.getTime()+45*60000).toISOString(),expires_at:new Date(now.getTime()+45*60000).toISOString()} : {}),
      partner_response_deadline: partnerResponseDeadline,
      client_phone: profilePhone,
      client_email: cleanText(user.email, 254),
      main_driver_name: mainDriverName,
      main_driver_age: mainDriverAge,
      ...(isGoCarsBooking || isPremtimiBooking || isArventBooking || isRentACarZoneBooking || localMinLicenseYears > 0 ? { main_driver_license_since: mainDriverLicenseSince } : {}),
      ...((car.partner.provider_type === "local" || (isGoCarsBooking && additionalDriverId) || (isArventBooking && additionalDriverId) || (isRentACarZoneBooking && additionalDriverId)) && savedAdditionalDriverLicenseSince
        ? { additional_driver_license_since: savedAdditionalDriverLicenseSince } : {}),
      ...(localMinLicenseYears > 0 ? { min_license_years_snapshot: localMinLicenseYears } : {}),
      add_driver_name: additionalDriverName,
      add_driver_age: additionalDriverAge,
      driver_id: driverId,
      additional_driver_id: additionalDriverId,
      deposit_snapshot: Math.max(
        0,
        finiteNumber(car.deposit_amount) ?? 0,
      ),
      mileage_limit_snapshot: finiteNumber(car.mileage_limit),
      driver_included_snapshot: car.driver_included === true,
      driver_hours_snapshot: driverHours,
      partner_terms_snapshot: car.partner.rental_terms_url,
      partner_rules_snapshot: car.partner.rental_rules_url,
      platform_terms_version: PLATFORM_TERMS_VERSION,
      terms_accepted: true,
      terms_accepted_at: nowIso,
      avia_debit_card_acknowledged: isAvia && body.avia_personal_debit_card_acknowledged === true,
      pickup_location: pickupName,
      return_location: returnName,
      partner_public_price_snapshot: publicPriceSnapshot,
      partner_discount_snapshot: partnerDiscountSnapshot,
      partner_net_price_snapshot: baseTotal,
      platform_margin_snapshot: platformMarginSnapshot,
      final_price_snapshot: finalTotal,
      commission_snapshot: commission,
      online_payment_pln: onlinePaymentPln,
      pickup_payment_partner_currency: baseTotal,
      partner_currency: currency,
      loyalty_discount_percent: discountPercent,
      loyalty_applied: discountPercent > 0,
      provider_type: car.partner.provider_type,
      exchange_rate_snapshot: rate,
      api_quote_id: apiQuoteId,
    };

    const { data: rawBooking, error: bookingError } = await admin
      .from("bookings")
      .insert(insertPayload)
      .select(
        "id, reservation_code, status, partner_response_deadline",
      )
      .single();

    if (bookingError || !isRecord(rawBooking) || !isUuid(rawBooking.id)) {
      await releaseQuoteClaim(admin, quoteClaim);
      quoteClaim = null;

      if (
        bookingError?.message?.includes("no_overlapping_bookings")
        || bookingError?.code === "23P01"
      ) {
        return jsonResponse(
          req,
          {
            error:
              "Ten termin został właśnie zajęty. Wybierz inne daty lub grupę.",
          },
          409,
        );
      }
      throw new Error("Nie udało się utworzyć rezerwacji");
    }

    const bookingId = rawBooking.id;

    if (
      quoteClaim
      && !(await bindQuoteToBooking(admin, quoteClaim, bookingId))
    ) {
      const { error: deleteError } = await admin
        .from("bookings")
        .delete()
        .eq("id", bookingId)
        .eq("client_id", user.id)
        .eq("status", insertPayload.status);

      await releaseQuoteClaim(admin, quoteClaim);
      quoteClaim = null;

      if (deleteError) {
        console.error(
          "create-booking-request booking cleanup failed",
          bookingId,
        );
      }
      throw new Error("Nie udało się przypisać wyceny API");
    }

    quoteClaim = null;

    if (car.partner.provider_type !== "api") {
      const { error: queueError } = await admin
        .from("email_logs")
        .upsert(
          {
            booking_id: bookingId,
            email: car.partner.email,
            type: "partner_new_request",
            status: "queued",
          },
          {
            onConflict: "booking_id,type",
            ignoreDuplicates: true,
          },
        );

      if (queueError) {
        console.error(
          "create-booking-request email queue failed",
          bookingId,
        );
      } else {
        await triggerEmailWorker(bookingId);
      }

      // Android Partner App: push o nowej rezerwacji.
      // Awaria push NIE blokuje utworzenia rezerwacji.
      await triggerPartnerPush(bookingId);
    }

    return jsonResponse(req, {
      success: true,
      payment_required: car.partner.provider_type === "api",
      booking: {
        id: bookingId,
        reservation_code: cleanText(
          rawBooking.reservation_code,
          100,
        ),
        status: cleanText(rawBooking.status, 50) || "pending",
        partner_response_deadline:
          cleanText(rawBooking.partner_response_deadline, 80)
          || partnerResponseDeadline,
      },
    });
  } catch (error) {
    if (quoteClaim) {
      const admin = serviceClient();
      await releaseQuoteClaim(admin, quoteClaim).catch(() => undefined);
    }

    if (error instanceof BookingOptionsError) {
      return jsonResponse(req, {error:error.message, error_en:error.en, code:error.code}, error.status);
    }

    console.error(
      "create-booking-request",
      error instanceof Error
        ? error.message === "AUTH_REQUIRED"
          ? "AUTH_REQUIRED"
          : error.message === "RATE_LIMITED"
          ? "RATE_LIMITED"
          : "REQUEST_FAILED"
        : "UNKNOWN_ERROR",
    );

    const publicError = publicErrorMessage(error);
    return jsonResponse(
      req,
      { error: publicError.message },
      publicError.status,
    );
  }
});

