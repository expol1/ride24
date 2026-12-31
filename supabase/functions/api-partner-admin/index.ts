import { canonicalApiLocation, preserveKnownFields } from "../_shared/provider-normalization.mjs";
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import {
  corsHeaders,
  isUuid,
  jsonResponse,
  publicErrorMessage,
  requireAdmin,
} from "../_shared/ride24-security.ts";
import {
  assertSafeApiUrl,
  loadPartnerCredentials,
  type PartnerApiCredentials,
} from "../_shared/partner-api.ts";
import {
  fetchProviderGroups,
  fetchProviderLocations,
  testProviderConnection,
} from "../_shared/provider-adapters.ts";
import { assertApiPricingCompatible } from "../_shared/api-quote-contract.mjs";
import { inspectApiReadiness } from "../_shared/api-readiness.mjs";
import { BookingOptionsError } from "../_shared/booking-options.mjs";
import { handleCaravelPartnerAction, type CaravelPanelInput } from "../_shared/caravel-partner-admin.ts";
import { caravelProductionReadClient } from "../_shared/caravel-paid-fulfillment.ts";

// Caravel is configured in this same modal like any API partner; only its UUID is routed.
const CARAVEL_PARTNER_ID = "78721481-7619-44df-a9b7-5faa344b69bb";
const PREMTIMI_PARTNER_ID = "510e5ce5-60e7-4c51-82d5-0308bcf9b446";
const RENTACARZONE_PARTNER_ID = "7fe075ea-60b1-44af-8f83-a18cd269e445";
// Partners whose api_settings hold server-owned configuration (Premtimi
// settings; Rent a Car Zone environment and owner decisions). Test, sync,
// failure, activation and deactivation keep them and only update the status.
const keepsApiSettings = (partnerId: string) =>
  partnerId === PREMTIMI_PARTNER_ID || partnerId === RENTACARZONE_PARTNER_ID;
const preserveProviderSettings = (partner:PartnerRow) => keepsApiSettings(partner.id) || partner.api_provider === "gocars";

type AdminClient = Awaited<ReturnType<typeof requireAdmin>>["admin"];
type Action = "get" | "save" | "test" | "sync" | "activate" | "deactivate";

type RequestBody = {
  action?: unknown;
  caravel?: unknown;
  partner_id?: unknown;
  provider?: unknown;
  api_url?: unknown;
  renteon_provider_code?: unknown;
  auth_type?: unknown;
  api_key?: unknown;
  api_secret?: unknown;
  username?: unknown;
  password?: unknown;
  bearer_token?: unknown;
  endpoints?: unknown;
  extra_headers?: unknown;
  timeout_ms?: unknown;
  discount_percent?: unknown;
  currency?: unknown;
};

type PartnerRow = {
  id: string;
  company_name: string | null;
  provider_type: string | null;
  api_provider: string | null;
  api_enabled: boolean | null;
  api_status: string | null;
  api_settings?: Record<string, unknown> | null;
  api_last_test_at: string | null;
  api_last_sync_at: string | null;
  api_last_error: string | null;
  discount_percent: number | string | null;
  currency: string | null;
  active: boolean | null;
  account_status: string | null;
};

type CredentialsRow = PartnerApiCredentials & {
  last_test_at?: string | null;
  last_test_ok?: boolean | null;
  last_sync_at?: string | null;
  last_error?: string | null;
  updated_at?: string | null;
};

const MAX_REQUEST_BYTES = 65_536;
const MAX_SECRET_LENGTH = 4_000;
const MAX_USERNAME_LENGTH = 500;
const MAX_API_URL_LENGTH = 2_000;
const MAX_ENDPOINT_LENGTH = 1_000;
const MAX_HEADER_VALUE_LENGTH = 2_000;
const MAX_SYNC_ITEMS = 10_000;
const MAX_SEASONAL_ROWS = 20_000;
const UPSERT_BATCH_SIZE = 400;

const ACTIONS = new Set<Action>([
  "get",
  "save",
  "test",
  "sync",
  "activate",
  "deactivate",
]);
const PROVIDERS = new Set(["ride24_standard_v1", "custom", "renteon", "renteon_aggregator", "easy_web_rent", "arvent_kolaycar", "kayfleet", "caravel", "gocars"]);
const AUTH_TYPES = new Set(["custom_headers", "basic", "bearer", "renteon_oauth"]);
const ENDPOINT_NAMES = new Set([
  "auth",
  "health",
  "locations",
  "groups",
  "search",
  "booking_create",
  "booking_save",
  "booking_status",
  "booking_cancel",
]);
const LOCATION_TYPES = new Set(["airport", "city", "hotel", "office", "custom"]);
const BLOCKED_HEADER_NAMES = new Set([
  "connection",
  "content-length",
  "forwarded",
  "host",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "via",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-port",
  "x-forwarded-proto",
]);
const BLOCKED_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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
  if (Number.isFinite(declaredLength) && declaredLength > MAX_REQUEST_BYTES) {
    throw new Error("Nieprawidłowy rozmiar danych wejściowych");
  }

  const reader = req.body?.getReader();
  if (!reader) throw new Error("Wymagane dane wejściowe");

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

function cleanAction(value: unknown): Action {
  const action = String(value || "get").trim().toLowerCase() as Action;
  if (!ACTIONS.has(action)) throw new Error("Nieznana akcja");
  return action;
}

function cleanEnum(value: unknown, allowed: Set<string>, message: string): string {
  const normalized = String(value || "").trim().toLowerCase();
  if (!allowed.has(normalized)) throw new Error(message);
  return normalized;
}

function cleanRequiredApiUrl(value: unknown): string {
  if (typeof value !== "string") throw new Error("Nieprawidłowy API URL");
  const normalized = value.trim();
  if (!normalized || normalized.length > MAX_API_URL_LENGTH) {
    throw new Error("Nieprawidłowy API URL");
  }
  return assertSafeApiUrl(normalized);
}

function cleanOptionalSecret(
  value: unknown,
  maxLength = MAX_SECRET_LENGTH,
): string | undefined {
  if (value == null || value === "") return undefined;
  if (typeof value !== "string") throw new Error("Nieprawidłowa konfiguracja API");

  const normalized = value.trim();
  if (!normalized) return undefined;
  if (normalized.length > maxLength || /[\u0000\r\n]/.test(normalized)) {
    throw new Error("Nieprawidłowa konfiguracja API");
  }
  return normalized;
}

function cleanTimeout(value: unknown, fallback: unknown): number {
  const number = Number(value ?? fallback ?? 10_000);
  if (!Number.isFinite(number) || number < 1_000 || number > 30_000) {
    throw new Error("Nieprawidłowy limit czasu API");
  }
  return Math.round(number);
}

function cleanDiscount(value: unknown, fallback: unknown): number {
  const number = Number(value ?? fallback ?? 15);
  if (!Number.isFinite(number) || number < 0 || number > 50) {
    throw new Error("Nieprawidłowy rabat partnera");
  }
  return Math.round(number * 100) / 100;
}

function cleanCurrency(value: unknown, fallback: unknown): string {
  const raw = String(value ?? fallback ?? "EUR").trim().toUpperCase();
  const currency = raw === "TRL" ? "TRY" : raw;
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new Error("Waluta operacyjna musi mieć trzyznakowy kod ISO, np. TRY lub EGP");
  }
  return currency;
}

function cleanEndpoints(value: unknown, apiUrl: string): Record<string, string> {
  if (!isRecord(value)) throw new Error("Nieprawidłowa konfiguracja endpointów API");

  const entries = Object.entries(value);
  if (entries.length > ENDPOINT_NAMES.size) {
    throw new Error("Nieprawidłowa konfiguracja endpointów API");
  }

  const output: Record<string, string> = Object.create(null);
  const base = new URL(apiUrl.endsWith("/") ? apiUrl : `${apiUrl}/`);

  for (const [rawName, rawPath] of entries) {
    const name = rawName.trim();
    if (
      BLOCKED_OBJECT_KEYS.has(name)
      || !ENDPOINT_NAMES.has(name)
      || typeof rawPath !== "string"
    ) {
      throw new Error("Nieprawidłowa konfiguracja endpointów API");
    }

    const path = rawPath.trim();
    if (
      !path
      || path.length > MAX_ENDPOINT_LENGTH
      || /[\u0000\r\n\\]/.test(path)
      || path.startsWith("//")
    ) {
      throw new Error("Nieprawidłowa konfiguracja endpointów API");
    }

    let resolved: URL;
    try {
      resolved = new URL(path.replace(/^\//, ""), base);
    } catch {
      throw new Error("Nieprawidłowa konfiguracja endpointów API");
    }

    if (
      resolved.protocol !== "https:"
      || resolved.origin !== base.origin
      || resolved.username
      || resolved.password
    ) {
      throw new Error("Nieprawidłowa konfiguracja endpointów API");
    }

    output[name] = path;
  }

  return output;
}

function cleanExtraHeaders(value: unknown): Record<string, string> {
  if (!isRecord(value)) throw new Error("Nieprawidłowa konfiguracja nagłówków API");

  const entries = Object.entries(value);
  if (entries.length > 30) throw new Error("Nieprawidłowa konfiguracja nagłówków API");

  const output: Record<string, string> = Object.create(null);
  for (const [rawName, rawValue] of entries) {
    const name = rawName.trim();
    const normalizedName = name.toLowerCase();

    if (
      BLOCKED_OBJECT_KEYS.has(name)
      || !name
      || !HEADER_NAME_PATTERN.test(name)
      || BLOCKED_HEADER_NAMES.has(normalizedName)
      || typeof rawValue !== "string"
      || rawValue.length > MAX_HEADER_VALUE_LENGTH
      || /[\u0000\r\n]/.test(rawValue)
    ) {
      throw new Error("Nieprawidłowa konfiguracja nagłówków API");
    }

    output[name] = rawValue;
  }

  return output;
}

function masked(value: unknown): boolean {
  return typeof value === "string" && value.length > 0;
}

function safeStoredError(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
  return normalized || null;
}

function statusMessageForError(error: unknown, operation: "test" | "sync"): string {
  const message = error instanceof Error ? error.message : "";

  if (message === "PARTNER_API_ERROR:TIMEOUT") {
    return "Przekroczono limit czasu połączenia z API partnera";
  }
  if (message.startsWith("PARTNER_API_ERROR:HTTP:")) {
    return "API partnera zwróciło błąd HTTP";
  }
  if (message === "API_NOT_CONFIGURED") {
    return "Brak kompletnej konfiguracji API partnera";
  }
  if (message.startsWith("API URL") || message.startsWith("Nieprawidłowy endpoint API")) {
    return safeStoredError(message) || "Nieprawidłowa konfiguracja API partnera";
  }

  return operation === "test"
    ? "Błąd komunikacji z API partnera"
    : "Błąd synchronizacji danych partnera API";
}

function safeMetadata(
  credentials: Partial<CredentialsRow> | null,
  partner: PartnerRow,
): Record<string, unknown> {
  return {
    configured: Boolean(credentials?.api_url),
    provider: partner.api_provider || "custom",
    api_url: credentials?.api_url || "",
    auth_type: credentials?.auth_type || "custom_headers",
    renteon_provider_code: credentials?.renteon_provider_code || "",
    api_key_configured: masked(credentials?.api_key),
    api_secret_configured: masked(credentials?.api_secret),
    username_configured: masked(credentials?.username),
    password_configured: masked(credentials?.password),
    bearer_token_configured: masked(credentials?.bearer_token),
    endpoints: isRecord(credentials?.endpoints) ? credentials?.endpoints : {},
    extra_headers_configured: isRecord(credentials?.extra_headers)
      && Object.keys(credentials.extra_headers).length > 0,
    timeout_ms: Number(credentials?.timeout_ms || 10_000),
    discount_percent: Number(partner.discount_percent ?? 15),
    currency: String(partner.currency || "EUR"),
    api_enabled: partner.api_enabled === true,
    api_status: partner.api_status || "draft",
    api_last_test_at: partner.api_last_test_at || null,
    api_last_sync_at: partner.api_last_sync_at || null,
    api_last_error: safeStoredError(partner.api_last_error),
  };
}

async function getPartner(admin: AdminClient, partnerId: string): Promise<PartnerRow> {
  const { data, error } = await admin
    .from("partners")
    .select(
      "id, company_name, provider_type, api_provider, api_enabled, api_status, api_settings, api_last_test_at, api_last_sync_at, api_last_error, discount_percent, currency, active, account_status",
    )
    .eq("id", partnerId)
    .maybeSingle();

  if (error) throw new Error("Nie udało się odczytać partnera");
  if (!data) throw new Error("Partner nie istnieje");
  if (data.provider_type !== "api") {
    throw new Error("Wybrany partner nie jest partnerem API");
  }

  return data as PartnerRow;
}

async function getCredentials(
  admin: AdminClient,
  partnerId: string,
): Promise<CredentialsRow | null> {
  const { data, error } = await admin
    .from("partner_api_credentials")
    .select(
      "partner_id, api_url, renteon_provider_code, auth_type, api_key, api_secret, username, password, bearer_token, runtime_access_token, runtime_refresh_token, runtime_token_expires_at, extra_headers, endpoints, timeout_ms, last_test_at, last_test_ok, last_sync_at, last_error, updated_at",
    )
    .eq("partner_id", partnerId)
    .maybeSingle();

  if (error) throw new Error("Nie udało się odczytać konfiguracji API");
  return data as CredentialsRow | null;
}

function credentialsForRequest(row: CredentialsRow | null): PartnerApiCredentials {
  if (!row?.api_url) throw new Error("API_NOT_CONFIGURED");
  return {
    partner_id: row.partner_id,
    api_url: assertSafeApiUrl(row.api_url),
    auth_type: row.auth_type || "custom_headers",
    api_key: row.api_key || null,
    api_secret: row.api_secret || null,
    username: row.username || null,
    password: row.password || null,
    bearer_token: row.bearer_token || null,
    runtime_access_token: row.runtime_access_token || null,
    runtime_refresh_token: row.runtime_refresh_token || null,
    runtime_token_expires_at: row.runtime_token_expires_at || null,
    extra_headers: isRecord(row.extra_headers) ? row.extra_headers as Record<string, string> : {},
    endpoints: isRecord(row.endpoints) ? row.endpoints as Record<string, string> : {},
    timeout_ms: Number(row.timeout_ms || 10_000),
  };
}

async function restoreCredentials(
  admin: AdminClient,
  partnerId: string,
  previous: CredentialsRow | null,
): Promise<void> {
  if (!previous) {
    await admin.from("partner_api_credentials").delete().eq("partner_id", partnerId);
    return;
  }

  await admin.from("partner_api_credentials").upsert({
    partner_id: previous.partner_id,
    api_url: previous.api_url,
    renteon_provider_code: previous.renteon_provider_code || null,
    auth_type: previous.auth_type,
    api_key: previous.api_key,
    api_secret: previous.api_secret,
    username: previous.username,
    password: previous.password,
    bearer_token: previous.bearer_token,
    runtime_access_token: previous.runtime_access_token || null,
    runtime_refresh_token: previous.runtime_refresh_token || null,
    runtime_token_expires_at: previous.runtime_token_expires_at || null,
    extra_headers: previous.extra_headers || {},
    endpoints: previous.endpoints || {},
    timeout_ms: previous.timeout_ms || 10_000,
    last_test_at: previous.last_test_at || null,
    last_test_ok: previous.last_test_ok === true,
    last_sync_at: previous.last_sync_at || null,
    last_error: previous.last_error || null,
    updated_at: previous.updated_at || new Date().toISOString(),
  }, { onConflict: "partner_id" });
}

async function saveConfiguration(
  admin: AdminClient,
  partner: PartnerRow,
  body: RequestBody,
): Promise<void> {
  // Premtimi environment and keys are managed separately in server-side configuration.
  if (partner.id === PREMTIMI_PARTNER_ID) throw new Error("Premtimi: konfiguracja LIVE jest zarządzana bezpiecznie poza formularzem ogólnym");
  const previousCredentials = await getCredentials(admin, partner.id);
  const apiUrl = cleanRequiredApiUrl(body.api_url);
  const provider = cleanEnum(
    body.provider ?? partner.api_provider ?? "custom",
    PROVIDERS,
    "Nieprawidłowy dostawca API",
  );
  const authType = cleanEnum(
    body.auth_type ?? previousCredentials?.auth_type ?? "custom_headers",
    AUTH_TYPES,
    "Nieprawidłowy typ autoryzacji API",
  );
  const discount = provider === "caravel" ? 0 : cleanDiscount(body.discount_percent, partner.discount_percent);
  const currency = cleanCurrency(body.currency, partner.currency);
  const previousCurrency = cleanCurrency(partner.currency, "EUR");
  const timeoutMs = cleanTimeout(body.timeout_ms, previousCredentials?.timeout_ms);
  const now = new Date().toISOString();
  const aggregatorCode = provider === "renteon_aggregator"
    ? String(body.renteon_provider_code ?? previousCredentials?.renteon_provider_code ?? "").trim()
    : null;
  if (provider === "gocars") {
    const url=new URL(apiUrl);
    if(url.protocol!=="https:"||!url.hostname.endsWith(".gocars.gr")||url.pathname.replace(/\/$/,"")!=="/api/v2"
      ||url.search||url.hash||url.username||url.password||url.port||authType!=="bearer"||currency!=="EUR"||discount!==0)
      throw new Error("GoCars wymaga HTTPS /api/v2, Bearer, EUR i rabatu 0% do certyfikacji");
    // Never use sandbox data on the production project, even in a draft sync.
    if(url.hostname==="sandbox.gocars.gr" && (Deno.env.get("SUPABASE_URL")||"").includes("zwyerdeuvyzgkgwglowr"))
      throw new Error("GoCars sandbox wymaga osobnego środowiska testowego");
    body.endpoints={}; body.extra_headers={};
  }
  if (provider === "caravel") {
    // Caravel: fixed production host, API key header, no discount (its quote is the
    // exact on-arrival price; the Ride24 fee is added separately).
    if (partner.id !== CARAVEL_PARTNER_ID) throw new Error("Caravel jest dostępny tylko dla partnera Caravel");
    if (apiUrl !== "https://api.caravelway.com") throw new Error("Caravel wymaga adresu https://api.caravelway.com");
    if (currency !== "EUR") throw new Error("Caravel produkcyjnie obsługuje wyłącznie EUR");
    if (authType !== "custom_headers") throw new Error("Caravel wymaga autoryzacji API Key");
    body.endpoints = {};
    body.extra_headers = {};
    body.discount_percent = 0;
  }
  if (provider === "renteon_aggregator") {
    if (apiUrl !== "https://aggregator.renteon.com") {
      throw new Error("Renteon Aggregator wymaga adresu https://aggregator.renteon.com");
    }
    if (authType !== "basic") {
      throw new Error("Renteon Aggregator wymaga logowania Basic");
    }
    if (!/^[A-Za-z0-9_-]{2,40}$/.test(aggregatorCode || "")) {
      throw new Error("Renteon Aggregator wymaga poprawnego kodu dostawcy (np. Avia)");
    }
  }

  const incomingApiKey = cleanOptionalSecret(body.api_key);
  const incomingApiSecret = cleanOptionalSecret(body.api_secret);
  const incomingUsername = cleanOptionalSecret(body.username, MAX_USERNAME_LENGTH);
  const incomingPassword = cleanOptionalSecret(body.password);
  const incomingBearer = cleanOptionalSecret(body.bearer_token);

  if(provider==="gocars" && (!incomingBearer &&
      (partner.api_provider!=="gocars" || previousCredentials?.api_url!==apiUrl)))
    throw new Error("GoCars: podaj nowy klucz Bearer dla tego środowiska");
  // Aggregator has fixed, audited routes. Never trust UI endpoint or header overrides.
  const endpoints = provider === "renteon_aggregator"
    ? {}
    : body.endpoints === undefined
    ? (isRecord(previousCredentials?.endpoints) ? previousCredentials.endpoints : {})
    : cleanEndpoints(body.endpoints, apiUrl);
  const extraHeaders = provider === "renteon_aggregator"
    ? {}
    : body.extra_headers === undefined
    ? (isRecord(previousCredentials?.extra_headers) ? previousCredentials.extra_headers : {})
    : cleanExtraHeaders(body.extra_headers);

  const credentialsPayload = {
    partner_id: partner.id,
    api_url: apiUrl,
    renteon_provider_code: aggregatorCode,
    auth_type: authType,
    api_key: provider === "renteon_aggregator" ? null : incomingApiKey ?? previousCredentials?.api_key ?? null,
    api_secret: provider === "renteon_aggregator" ? null : incomingApiSecret ?? previousCredentials?.api_secret ?? null,
    username: provider === "renteon_aggregator" ? null : incomingUsername ?? previousCredentials?.username ?? null,
    password: provider === "renteon_aggregator" ? null : incomingPassword ?? previousCredentials?.password ?? null,
    bearer_token: provider === "renteon_aggregator" ? null : incomingBearer ?? previousCredentials?.bearer_token ?? null,
    runtime_access_token: null,
    runtime_refresh_token: null,
    runtime_token_expires_at: null,
    endpoints,
    extra_headers: extraHeaders,
    timeout_ms: timeoutMs,
    last_test_at: null,
    last_test_ok: false,
    last_sync_at: null,
    last_error: null,
    updated_at: now,
  };

  const { error: credentialsError } = await admin
    .from("partner_api_credentials")
    .upsert(credentialsPayload, { onConflict: "partner_id" });
  if (credentialsError) throw new Error("Nie udało się zapisać konfiguracji API");

  const { error: partnerError } = await admin.from("partners").update({
    api_provider: provider,
    api_enabled: false,
    api_status: "configured",
    api_last_test_at: null,
    api_last_sync_at: null,
    api_last_error: null,
    discount_percent: discount,
    currency,
    api_settings: { ...(provider==="gocars" && partner.api_provider==="gocars" &&
      previousCredentials?.api_url===apiUrl && isRecord(partner.api_settings)
      ? partner.api_settings : {}),
      ...(provider==="gocars"&&previousCredentials?.api_url===apiUrl&&incomingBearer&&incomingBearer!==previousCredentials?.bearer_token&&isRecord(partner.api_settings?.gocars)
        ? {gocars:{...partner.api_settings.gocars,live_read_verified:false},gocars_sync_manifest:null}:{}),
      configured: true, status: "configured" },
  }).eq("id", partner.id);

  if (partnerError) {
    await restoreCredentials(admin, partner.id, previousCredentials).catch(() => undefined);
    throw new Error("Nie udało się zapisać konfiguracji partnera");
  }

  if (currency !== previousCurrency) {
    const { error: quoteExpiryError } = await admin.from("api_quotes")
      .update({ expires_at: now })
      .eq("partner_id", partner.id)
      .is("used_at", null)
      .is("booking_id", null)
      .gt("expires_at", now);
    if (quoteExpiryError) {
      throw new Error("Waluta została zapisana, ale nie udało się wygasić starych wycen API");
    }
  }
}

async function updateFailureState(
  admin: AdminClient,
  partnerId: string,
  message: string,
  operation: "test" | "sync",
  disableApi: boolean,
): Promise<void> {
  const now = new Date().toISOString();
  const credentialPatch = operation === "test"
    ? {
      last_test_at: now,
      last_test_ok: false,
      last_error: message,
      updated_at: now,
    }
    : {
      last_error: message,
      updated_at: now,
    };

  const {data:currentPartner}=await admin.from("partners").select("api_provider").eq("id",partnerId).maybeSingle();
  const partnerPatch: Record<string, unknown> = {
    api_status: "error",
    api_last_error: message,
    ...(!keepsApiSettings(partnerId) && currentPartner?.api_provider !== "gocars" ? { api_settings: { configured: true, status: "error" } } : {}),
  };
  if (operation === "test") partnerPatch.api_last_test_at = now;
  if (disableApi) partnerPatch.api_enabled = false;

  await admin.from("partner_api_credentials").update(credentialPatch).eq("partner_id", partnerId);
  await admin.from("partners").update(partnerPatch).eq("id", partnerId);
}

async function testConnection(
  admin: AdminClient,
  partner: PartnerRow,
): Promise<unknown> {
  const partnerId = partner.id;
  try {
    const snapshot = await getCredentials(admin, partnerId);
    const credentials = await loadPartnerCredentials(admin, partnerId);
    const snapshotVersion = snapshot?.updated_at;
    if (!snapshotVersion) throw new Error("Nieprawidłowy stan konfiguracji API");

    const gocarsCatalog=partner.api_provider==="gocars"
      ? await (await import("../_shared/gocars-adapter.ts")).gocarsDiscoverCatalog(credentials)
      : null;
    if(partner.api_provider!=="gocars")await testProviderConnection(partner.api_provider, credentials);

    const now = new Date().toISOString();
    const { data: updatedCredentials, error: credentialsError } = await admin
      .from("partner_api_credentials")
      .update({
        last_test_at: now,
        last_test_ok: true,
        last_error: null,
        updated_at: now,
      })
      .eq("partner_id", partnerId)
      .eq("updated_at", snapshotVersion)
      .select("partner_id")
      .maybeSingle();
    if (credentialsError) throw new Error("Nie udało się zapisać wyniku testu API");
    if (!updatedCredentials) {
      throw new Error("Nieprawidłowy stan konfiguracji API. Powtórz test");
    }

    const { error: partnerError } = await admin.from("partners").update({
      api_enabled: false,
      api_status: "tested",
      api_last_test_at: now,
      api_last_error: null,
      api_settings: { ...(preserveProviderSettings(partner) && isRecord(partner.api_settings) ? partner.api_settings : {}), configured: true, status: "tested" },
    }).eq("id", partnerId);
    if (partnerError) throw new Error("Nie udało się zapisać wyniku testu partnera");
    return gocarsCatalog;
  } catch (error) {
    const message = statusMessageForError(error, "test");
    await updateFailureState(admin, partnerId, message, "test", true).catch(() => undefined);
    throw error;
  }
}

async function upsertBatches(
  admin: AdminClient,
  table: string,
  rows: Record<string, unknown>[],
  onConflict: string,
): Promise<void> {
  for (let offset = 0; offset < rows.length; offset += UPSERT_BATCH_SIZE) {
    const batch = rows.slice(offset, offset + UPSERT_BATCH_SIZE);
    const { error } = await admin.from(table).upsert(batch, { onConflict });
    if (error) throw new Error(`Nie udało się zapisać danych synchronizacji: ${table}`);
  }
}

async function upsertCarClassBatches(
  admin: AdminClient,
  rows: Record<string, unknown>[],
): Promise<Map<string, string>> {
  const byExternalId = new Map<string, string>();

  for (let offset = 0; offset < rows.length; offset += UPSERT_BATCH_SIZE) {
    const batch = rows.slice(offset, offset + UPSERT_BATCH_SIZE);
    const { data, error } = await admin
      .from("car_classes")
      .upsert(batch, { onConflict: "partner_id,external_id" })
      .select("id, external_id");

    if (error) throw new Error("Nie udało się zapisać grup pojazdów API");
    for (const row of data || []) {
      if (typeof row.external_id === "string" && typeof row.id === "string") {
        byExternalId.set(row.external_id, row.id);
      }
    }
  }

  return byExternalId;
}

async function saveSeasonalPrice(
  admin: AdminClient,
  row: Record<string, unknown>,
): Promise<void> {
  const { data: existing, error: lookupError } = await admin
    .from("seasonal_prices")
    .select("id")
    .eq("car_class_id", row.car_class_id)
    .eq("season_type", row.season_type)
    .eq("start_month", row.start_month)
    .eq("end_month", row.end_month)
    .limit(1)
    .maybeSingle();

  if (lookupError) throw new Error("Nie udało się odczytać ceny sezonowej");

  if (existing?.id) {
    const { error } = await admin
      .from("seasonal_prices")
      .update({ public_price: row.public_price, active: row.active })
      .eq("id", existing.id);
    if (error) throw new Error("Nie udało się zaktualizować ceny sezonowej");
    return;
  }

  const { error } = await admin.from("seasonal_prices").insert(row);
  if (error) throw new Error("Nie udało się zapisać ceny sezonowej");
}

async function syncPartner(
  admin: AdminClient,
  partner: PartnerRow,
): Promise<{ locations: number; groups: number; seasonal_prices: number }> {
  const credentialsRow = await getCredentials(admin, partner.id);
  if (credentialsRow?.last_test_ok !== true) {
    throw new Error("Najpierw wykonaj poprawny test połączenia");
  }
  const snapshotVersion = credentialsRow.updated_at;
  if (!snapshotVersion) throw new Error("Nieprawidłowy stan konfiguracji API");

  try {
    const credentials = await loadPartnerCredentials(admin, partner.id);
    if(partner.api_provider==="gocars" && new URL(credentials.api_url).hostname==="sandbox.gocars.gr"
      && (Deno.env.get("SUPABASE_URL")||"").includes("zwyerdeuvyzgkgwglowr"))
      throw new Error("GoCars sandbox: synchronizacja tylko w środowisku testowym");
    const gcEnv=partner.api_provider==="gocars"?await import("../_shared/gocars-environment.mjs"):null;
    const gocarsSandboxActive=gcEnv!==null && partner.api_enabled===true &&
      (gcEnv.gcSandboxCredentialAllowed(credentials,(k:string)=>Deno.env.get(k))||gcEnv.gcLiveCredentialAllowed(credentials,(k:string)=>Deno.env.get(k)));
    const locations = await fetchProviderLocations(
      partner.api_provider,
      credentials,
    );
    const groups = await fetchProviderGroups(
      partner.api_provider,
      credentials,
    );

    if (!locations.length) throw new Error("API nie zwróciło poprawnych lokalizacji");
    if (!groups.length) throw new Error("API nie zwróciło poprawnych grup pojazdów");
    if (locations.length > MAX_SYNC_ITEMS || groups.length > MAX_SYNC_ITEMS) {
      throw new Error("API zwróciło zbyt dużo danych do bezpiecznej synchronizacji");
    }

    const seasonalRowsCount = groups.reduce(
      (sum, group) => sum + (group.seasonal_prices?.length || 0),
      0,
    );
    if (seasonalRowsCount > MAX_SEASONAL_ROWS) {
      throw new Error("API zwróciło zbyt dużo cen sezonowych");
    }

    const [oldLocations, oldGroups] = await Promise.all([
      admin.from("partner_locations").select("*").eq("partner_id", partner.id),
      admin.from("car_classes").select("*").eq("partner_id", partner.id),
    ]);
    if (oldLocations.error || oldGroups.error) throw new Error("Nie udało się odczytać danych przed synchronizacją");
    const locationsById = new Map((oldLocations.data || []).map((row: any) => [row.external_id, row]));
    const groupsById = new Map((oldGroups.data || []).map((row: any) => [row.external_id, row]));
    const locationRows = locations.map(canonicalApiLocation).map((location) => ({
      partner_id: partner.id,
      external_id: location.external_id,
      is_api_managed: true,
      country: location.country,
      region: location.region,
      city: location.city || null,
      location_name: location.location_name,
      display_name: location.display_name,
      ...(typeof location.return_only === "boolean" ? { return_only: location.return_only } : {}),
      type: partner.api_provider==="gocars" && location.type==="seaport" ? "seaport" : LOCATION_TYPES.has(String(location.type || "").toLowerCase())
        ? String(location.type).toLowerCase()
        : "city",
      extra_fee: location.extra_fee === true,
      extra_fee_amount: location.extra_fee_amount ?? null,
      return_fee_amount: location.return_fee_amount ?? null,
      contact_required: location.contact_required === true,
      // KayFleet points are staged, never published before partner activation.
      active: partner.api_provider === "gocars" ? (gocarsSandboxActive && location.active !== false) : partner.api_provider === "kayfleet"
        ? (partner.api_enabled === true && location.active !== false)
        : location.active !== false,
    }));

    const groupRows = groups.map((group) => ({
      partner_id: partner.id,
      external_id: group.external_id,
      is_api_managed: true,
      class_code: group.class_code,
      public_price: group.public_price,
      example_model: group.example_model || group.model || null,
      model: group.model || group.example_model || null,
      transmission: group.transmission || null,
      fuel_type: group.fuel_type || null,
      seats: group.seats ?? null,
      bags: group.bags ?? null,
      image: group.image || null,
      description: group.description || group.example_model || null,
      features: {
        ...(group.features || {}),
        api_location_external_ids: group.location_external_ids || [],
        noCreditCard: true,
        noCardHold: partner.api_provider === "renteon_aggregator"
          ? group.features?.noCardHold === true
          : true,
      },
      mileage_limit: group.mileage_limit ?? null,
      deposit_amount: partner.api_provider === 'kayfleet' ? 0 : (group.deposit_amount ?? null),
      ...(["kayfleet","gocars"].includes(partner.api_provider||"") ? {min_driver_age: 25} : {}),
      driver_included: group.driver_included === true,
      active: partner.api_provider === "gocars" ? (gocarsSandboxActive && group.active !== false) : partner.api_provider === "kayfleet"
        ? (partner.api_enabled === true && group.active !== false)
        : group.active !== false,
    }));

    // Validate ownership of the entire batch before the first write.
    for (const row of locationRows) {
      const old: any = locationsById.get(row.external_id);
      if (old && old.is_api_managed !== true) throw new Error("API_LOCATION_OWNERSHIP_CONFLICT");
      if (partner.api_provider!=="gocars" && row.extra_fee_amount == null && old) row.extra_fee = old.extra_fee;
    }
    for (const row of groupRows) {
      const old: any = groupsById.get(row.external_id);
      if (old && old.is_api_managed !== true) throw new Error("API_GROUP_OWNERSHIP_CONFLICT");
      if (partner.api_provider!=="gocars" && old?.features) row.features = { ...old.features, ...row.features };
    }
    // Synchronizacja jest wyłącznie add/update. Brakujące rekordy nie są
    // automatycznie usuwane ani wyłączane po chwilowej awarii zewnętrznego API.
    await upsertBatches(
      admin,
      "partner_locations",
      locationRows.map(row => {
        const previous: any = locationsById.get(row.external_id);
        if (previous && previous.is_api_managed !== true) throw new Error("API_LOCATION_OWNERSHIP_CONFLICT");
        return preserveKnownFields(row, previous, partner.api_provider==="gocars"?["city","region"]:["city", "region", "extra_fee_amount", "return_fee_amount"]);
      }),
      "partner_id,external_id",
    );
    const carClassIds = await upsertCarClassBatches(admin, groupRows.map(row => {
      const previous: any = groupsById.get(row.external_id);
      if (previous && previous.is_api_managed !== true) throw new Error("API_GROUP_OWNERSHIP_CONFLICT");
      return partner.api_provider==="gocars"?row:preserveKnownFields(row, previous, ["class_code", "model", "example_model", "description", "image", "transmission", "fuel_type", "seats", "bags", "deposit_amount", "mileage_limit"]);
    }));

    if(partner.api_provider==="gocars") {
      const currentLocations=new Set(locationRows.map(r=>r.external_id)),currentGroups=new Set(groupRows.map(r=>r.external_id));
      for(const [table,rows,current] of [["partner_locations",oldLocations.data||[],currentLocations],["car_classes",oldGroups.data||[],currentGroups]] as const) {
        const stale=(rows as any[]).filter(r=>r.is_api_managed===true&&!current.has(r.external_id)).map(r=>r.id);
        for(let i=0;i<stale.length;i+=100){
          const {error}=await admin.from(table).update({active:false}).eq("partner_id",partner.id).eq("is_api_managed",true).in("id",stale.slice(i,i+100));
          if(error)throw Error("GOCARS_STALE_CATALOGUE_SYNC_FAILED");
        }
      }
    }
    let seasonalCount = 0;
    for (const group of groups) {
      const carClassId = carClassIds.get(group.external_id);
      if (!carClassId || !group.seasonal_prices?.length) continue;

      for (const season of group.seasonal_prices) {
        await saveSeasonalPrice(admin, {
          car_class_id: carClassId,
          season_type: season.season_type,
          start_month: season.start_month,
          end_month: season.end_month,
          public_price: season.public_price,
          active: season.active !== false,
        });
        seasonalCount += 1;
      }
    }

    const now = new Date().toISOString();
    const { data: updatedCredentials, error: credentialsUpdateError } = await admin
      .from("partner_api_credentials")
      .update({
        last_sync_at: now,
        last_error: null,
        updated_at: now,
      })
      .eq("partner_id", partner.id)
      .eq("updated_at", snapshotVersion)
      .select("partner_id")
      .maybeSingle();
    if (credentialsUpdateError) {
      throw new Error("Nie udało się zapisać wyniku synchronizacji API");
    }
    if (!updatedCredentials) {
      throw new Error("Nieprawidłowy stan konfiguracji API. Powtórz synchronizację");
    }

    const { data: currentPartner, error: partnerStateError } = await admin
      .from("partners")
      .select("api_enabled")
      .eq("id", partner.id)
      .maybeSingle();
    if (partnerStateError || !currentPartner) {
      throw new Error("Nie udało się odczytać stanu partnera API");
    }
    const nextStatus = currentPartner.api_enabled === true ? "active" : "synced";

    const { error: partnerUpdateError } = await admin.from("partners").update({
      api_status: nextStatus,
      api_last_sync_at: now,
      api_last_error: null,
      api_settings: { ...(preserveProviderSettings(partner) && isRecord(partner.api_settings) ? partner.api_settings : {}), configured: true, status: nextStatus,
        ...(partner.api_provider==="gocars"?{gocars_sync_manifest:{host:new URL(credentials.api_url).hostname,at:now,locations:locationRows.map(r=>r.external_id),groups:groupRows.map(r=>r.external_id)}}:{}),
        // Syncing available groups does not invalidate a successful
        // independently audited Arvent booking/cancellation certification.
        ...(partner.api_provider === "arvent_kolaycar" &&
            isRecord(partner.api_settings) &&
            partner.api_settings.arvent_certified === true
          ? { arvent_certified: true } : {}),
        ...(partner.api_provider === "kayfleet" && isRecord(partner.api_settings)
            && partner.api_settings.kayfleet_certified === true
          ? { kayfleet_certified: true } : {}) },
    }).eq("id", partner.id);
    if (partnerUpdateError) {
      throw new Error("Nie udało się zapisać wyniku synchronizacji partnera");
    }

    return {
      locations: locations.length,
      groups: groups.length,
      seasonal_prices: seasonalCount,
    };
  } catch (error) {
    const message = statusMessageForError(error, "sync");
    await updateFailureState(admin, partner.id, message, "sync", false).catch(() => undefined);
    throw error;
  }
}

function ensureCommerciallyActive(partner: PartnerRow): void {
  if (partner.account_status !== "active" || partner.active !== true) {
    throw new Error("Partner nie ma aktywnego konta B2B");
  }
}

async function activatePartner(admin: AdminClient, partner: PartnerRow): Promise<void> {
  if(partner.api_provider==="gocars") {
    const {gcSandboxCredentialAllowed,gcLiveActivationAllowed}=await import("../_shared/gocars-environment.mjs");
    const c=await loadPartnerCredentials(admin,partner.id);
    const env=(k:string)=>Deno.env.get(k);
    if(!gcSandboxCredentialAllowed(c,env)&&!gcLiveActivationAllowed(c,env))
      throw new Error("GoCars: aktywacja LIVE zablokowana do certyfikacji E2E i zatwierdzenia warunków LIVE");
    const m=partner.api_settings?.gocars_sync_manifest;
    const stored=await getCredentials(admin,partner.id);
    if(!isRecord(m)||m.host!==new URL(c.api_url).hostname||typeof m.at!=="string"||Date.parse(m.at)!==Date.parse(String(stored?.last_sync_at||""))||
      !Array.isArray(m.locations)||!m.locations.length||!Array.isArray(m.groups)||!m.groups.length)
      throw Error("GoCars: wymagana aktualna synchronizacja katalogu");
  }
  if (partner.id === PREMTIMI_PARTNER_ID) {
    const { premtimiEnvironment, premtimiAirportRoutesEnabled } = await import("../_shared/premtimi-environment.mjs");
    const credentials = await loadPartnerCredentials(admin, partner.id);
    const environment = premtimiEnvironment(credentials);
    if (environment.name !== "live" || Deno.env.get("PREMTIMI_LIVE_PUBLIC_SALES") !== "true"
      || Deno.env.get("PREMTIMI_LIVE_FULFILLMENT_APPROVED") !== "true"
      || !/^sk_live_/.test(Deno.env.get("STRIPE_SECRET_KEY") || "")
      || !premtimiAirportRoutesEnabled("live")) {
      throw new Error("Premtimi: aktywacja wymaga zatwierdzonych bramek LIVE i Stripe");
    }
  }
  if (partner.id === "7fe075ea-60b1-44af-8f83-a18cd269e445") {
    // Rent a Car Zone: public launch only in LIVE with every RCZ switch approved and
    // EITHER rentacarzone_certified=true (controlled LIVE booking verified) OR the
    // owner's recorded decision to publish before that booking
    // (rentacarzone_publication_consent, decided 8.12.2026). The consent never
    // marks the booking as passed: rentacarzone_certified stays unset until then.
    const { rczEnvironment, rczEnabled } = await import("../_shared/rentacarzone-environment.mjs");
    const credentials = await loadPartnerCredentials(admin, partner.id);
    let environmentName = "";
    try { environmentName = rczEnvironment(credentials).name; } catch { environmentName = ""; }
    const certified = isRecord(partner.api_settings) && partner.api_settings.rentacarzone_certified === true;
    const consent = isRecord(partner.api_settings) && isRecord(partner.api_settings.rentacarzone_publication_consent)
      ? partner.api_settings.rentacarzone_publication_consent : null;
    const ownerConsent = consent?.scope === "publish_before_controlled_booking" && consent?.decided_by === "owner"
      && typeof consent?.decided_at === "string" && Number.isFinite(Date.parse(consent.decided_at));
    if (environmentName !== "live" || !(certified || ownerConsent) || !rczEnabled()
      || Deno.env.get("RENTACARZONE_LIVE_FULFILLMENT_APPROVED") !== "true"
      || Deno.env.get("RENTACARZONE_LIVE_PUBLIC_SALES") !== "true"
      || !/^sk_live_/.test(Deno.env.get("STRIPE_SECRET_KEY") || "")) {
      throw new Error("Rent a Car Zone: aktywacja wymaga środowiska LIVE, certyfikacji kontrolowanej rezerwacji lub zapisanej zgody właściciela i zatwierdzonych bramek");
    }
  }
  if (partner.api_provider === "kayfleet") {
    const certified = isRecord(partner.api_settings) && partner.api_settings.kayfleet_certified === true;
    const approved = Deno.env.get("KAYFLEET_STRIPE_FIRST_APPROVED") === "true";
    const writes = Deno.env.get("KAYFLEET_LIVE_WRITE_ALLOWED") === "true";
    const credentials = await getCredentials(admin, partner.id);
    const liveKey = Deno.env.get("KAYFLEET_LIVE_API_KEY")?.trim();
    // A verified, server-only LIVE secret is used after activation. Keep the
    // isolated TEST key in partner_api_credentials (never copy LIVE there).
    if (!certified || !approved || !writes
      || partner.id !== "776e8e67-0d41-4349-801c-f48fecfdc1d5"
      || credentials?.api_url !== "https://kayfleet.fastrentcarcy.com"
      || !liveKey || !/^kf_live_[A-Za-z0-9_-]{20,200}$/.test(liveKey))
      throw new Error("KayFleet: aktywacja wymaga certyfikacji E2E, zgody na Stripe-first i nowego sekretu LIVE");
  }
  if (partner.api_provider === "arvent_kolaycar") {
    // NEVER allow a pre-certification public launch, including while
    // one-off production test writes are enabled. A durable manual
    // certification marker is set ONLY AFTER the approved live booking,
    // supplier status 1, voucher, cancellation and refund are verified.
    const certified = isRecord(partner.api_settings)
      && partner.api_settings.arvent_certified === true;
    const approved = Deno.env.get("ARVENT_STRIPE_FIRST_APPROVED") === "true";
    const writes = Deno.env.get("ARVENT_KOLAYCAR_WRITE_ALLOWED") === "true";
    if (!certified || !approved || !writes) {
      throw new Error("Arvent: publiczna aktywacja wymaga certyfikacji testowej rezerwacji, anulowania i autoryzacji Stripe-first");
    }
  }
  if (partner.api_provider === "renteon_aggregator") {
    // No live sales before written provider rate confirmation, verified booking
    // cancellation support and a successful live-price test.
    throw new Error("Renteon Aggregator: aktywacja wymaga zatwierdzenia cen AVIA i procedury anulowania");
  }
  const credentials = await getCredentials(admin, partner.id);
  if (!credentials?.api_url) throw new Error("Brak kompletnej konfiguracji API partnera");
  if (credentials.last_test_ok !== true || !credentials.last_sync_at) {
    throw new Error("Najpierw wykonaj poprawny test i synchronizację");
  }
  await assertApiPricingCompatible(admin, partner.id, partner.api_provider || "custom");

  if (partner.api_provider === "kayfleet") {
    // All six physical supplier pickup links and nine categories must be
    // synchronized before publication. Shared Laima canonical names are NOT
    // separate operator-owned records.
    const [points, classes] = await Promise.all([
      admin.from("partner_locations").select("id,external_id,location_name,active")
        .eq("partner_id",partner.id).eq("is_api_managed",true),
      admin.from("car_classes").select("id,external_id,class_code,active")
        .eq("partner_id",partner.id).eq("is_api_managed",true),
    ]);
    if (points.error || classes.error || points.data?.length !== 6 || classes.data?.length !== 9) {
      throw new Error("KayFleet: aktywacja wymaga dokładnie 6 zsynchronizowanych lokalizacji i 9 klas");
    }
  }

  const { error } = await admin.from("partners").update({
    api_enabled: true,
    api_status: "active",
    api_last_error: null,
    api_settings: { ...(preserveProviderSettings(partner) && isRecord(partner.api_settings) ? partner.api_settings : {}), configured: true, status: "active",
      ...(partner.api_provider === "arvent_kolaycar" ? { arvent_certified: true } : {}),
      ...(partner.api_provider === "kayfleet" ? { kayfleet_certified: true } : {}) },
  }).eq("id", partner.id);
  if (error) throw new Error("Nie udało się aktywować partnera API");
  if (partner.api_provider === "kayfleet" || partner.api_provider === "gocars") {
    // Staged points/groups were intentionally inactive until the release.
    // Publish only after the same production gate has approved the partner.
    let lQuery=admin.from("partner_locations").update({active:true})
      .eq("partner_id",partner.id).eq("is_api_managed",true);
    let cQuery=admin.from("car_classes").update({active:true})
      .eq("partner_id",partner.id).eq("is_api_managed",true);
    if(partner.api_provider==="gocars"){
      const m=partner.api_settings?.gocars_sync_manifest as {locations:string[],groups:string[]};
      lQuery=lQuery.in("external_id",m.locations);cQuery=cQuery.in("external_id",m.groups);
    }
    const l=await lQuery,c=await cQuery;
    if(l.error || c.error){
      await Promise.allSettled([
        admin.from("partners").update({api_enabled:false,api_status:"disabled"})
          .eq("id",partner.id),
        admin.from("partner_locations").update({active:false})
          .eq("partner_id",partner.id).eq("is_api_managed",true),
        admin.from("car_classes").update({active:false})
          .eq("partner_id",partner.id).eq("is_api_managed",true),
      ]);
      throw new Error(partner.api_provider==="gocars" ? "GoCars: publikacja floty testowej nieudana, integracja została wyłączona" : "KayFleet: publikacja floty nieudana, integracja została wyłączona");
    }
  }
}

async function deactivatePartner(admin: AdminClient, partnerId: string): Promise<void> {
  const {data:currentPartner}=await admin.from("partners").select("api_provider").eq("id",partnerId).maybeSingle();
  const { error } = await admin.from("partners").update({
    api_enabled: false,
    api_status: "disabled",
    api_last_error: null,
    ...(!keepsApiSettings(partnerId) && currentPartner?.api_provider !== "gocars" ? { api_settings: { configured: true, status: "disabled" } } : {}),
  }).eq("id", partnerId);
  if (error) throw new Error("Nie udało się wyłączyć partnera API");
  if (partnerId === "776e8e67-0d41-4349-801c-f48fecfdc1d5" || currentPartner?.api_provider==="gocars") {
    // The global autocomplete looks at active partner_locations, not only
    // api_enabled. Hide all Fast Rent points and classes on deactivation.
    const l=await admin.from("partner_locations").update({active:false})
      .eq("partner_id",partnerId).eq("is_api_managed",true);
    const c=await admin.from("car_classes").update({active:false})
      .eq("partner_id",partnerId).eq("is_api_managed",true);
    if(l.error || c.error) throw new Error("KayFleet: wymagana ponowna próba ukrycia lokalizacji i klas");
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders(req) });
  }
  if (req.method !== "POST") {
    return jsonResponse(req, { error: "METHOD_NOT_ALLOWED" }, 405);
  }

  try {
    const { admin, user } = await requireAdmin(req);
    const body = await readJsonObject(req) as RequestBody;
    const action = cleanAction(body.action);

    if (!isUuid(body.partner_id)) {
      return jsonResponse(req, { error: "Nieprawidłowy partner_id" }, 400);
    }

    const partner = await getPartner(admin, body.partner_id);

    if (partner.id === CARAVEL_PARTNER_ID && partner.api_provider === "caravel" &&
        ["test", "sync", "activate", "deactivate"].includes(action)) {
      if (action !== "deactivate") ensureCommerciallyActive(partner);
      let client = null;
      if (action !== "deactivate") {
        try { client = caravelProductionReadClient(await loadPartnerCredentials(admin, partner.id)); }
        catch { return jsonResponse(req, { error: "Caravel: zapisz klucz produkcyjny i adres https://api.caravelway.com" }, 409); }
      }
      const panel = isRecord(body.caravel) ? body.caravel as CaravelPanelInput : null;
      const result = await handleCaravelPartnerAction({ action, admin, client, panel, actor: `admin:${user.id}` });
      return jsonResponse(req, result.body, result.status);
    }

    if (action === "get") {
      const credentials = await getCredentials(admin, partner.id);
      return jsonResponse(req, {
        success: true,
        partner: {
          id: partner.id,
          company_name: partner.company_name,
        },
        config: safeMetadata(credentials, partner),
        readiness: await inspectApiReadiness(admin, partner, credentials),
      });
    }

    if (action === "save") {
      await saveConfiguration(admin, partner, body);
      return jsonResponse(req, {
        success: true,
        message: "Konfiguracja została bezpiecznie zapisana",
      });
    }

    const gocarsDraft = partner.api_provider==="gocars" && partner.account_status==="pending"
      && partner.active!==true && partner.api_enabled!==true;
    if (action === "test") {
      if(!gocarsDraft)ensureCommerciallyActive(partner);
      const gocarsCatalog=await testConnection(admin, partner);
      return jsonResponse(req, {
        ...(partner.api_provider==="gocars"?{gocars_catalog:gocarsCatalog}:{}),
        success: true,
        message: "Połączenie techniczne poprawne. Pełna wycena i dodatki wymagają testu integracji.",
        readiness: await inspectApiReadiness(admin, partner, await getCredentials(admin, partner.id)),
      });
    }

    if (action === "sync") {
      if(!gocarsDraft)ensureCommerciallyActive(partner);
      const result = await syncPartner(admin, partner);
      return jsonResponse(req, {
        success: true,
        result,
        message: "Lokalizacje i grupy zostały zsynchronizowane",
        readiness: await inspectApiReadiness(admin, partner, await getCredentials(admin, partner.id)),
      });
    }

    if (action === "activate") {
      ensureCommerciallyActive(partner);
      await activatePartner(admin, partner);
      return jsonResponse(req, {
        success: true,
        message: "Partner API został aktywowany",
      });
    }

    await deactivatePartner(admin, partner.id);
    return jsonResponse(req, {
      success: true,
      message: "Partner API został wyłączony",
    });
  } catch (error) {
    if (error instanceof BookingOptionsError) {
      return jsonResponse(req, {error: error.message, error_en: error.en, code: error.code}, error.status);
    }
    console.error(
      "api-partner-admin",
      error instanceof Error
        ? error.message.startsWith("PARTNER_API_ERROR:")
          ? error.message.slice(0, 100)
          : "REQUEST_FAILED"
        : "UNKNOWN_ERROR",
    );
    const publicError = publicErrorMessage(error);
    return jsonResponse(req, { error: publicError.message }, publicError.status);
  }
});
