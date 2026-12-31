import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import {
  corsHeaders,
  enforceRateLimit,
  escapeHtml,
  isUuid,
  jsonResponse,
  publicErrorMessage,
  requireAdmin,
} from "../_shared/ride24-security.ts";

type RequestBody = {
  to?: unknown;
  message?: unknown;
  message_id?: unknown;
};

type ContactMessageRow = {
  id: string;
  email: string;
  name: string | null;
  previousReply: string | null;
};

const MAX_REQUEST_BYTES = 64_000;
const MAX_EMAIL_LENGTH = 254;
const MAX_MESSAGE_LENGTH = 8_000;
const MAX_NAME_LENGTH = 150;
const RESEND_TIMEOUT_MS = 15_000;
const RATE_LIMIT_REQUESTS = 10;
const RATE_LIMIT_WINDOW_SECONDS = 60;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanText(
  value: unknown,
  maxLength: number,
  fallback: string | null = null,
): string | null {
  if (value == null) return fallback;
  if (typeof value !== "string" && typeof value !== "number") return fallback;

  const text = String(value)
    .normalize("NFKC")
    .replace(/\u0000/g, "")
    .replace(/\r\n?/g, "\n")
    .trim();

  if (!text) return fallback;
  if (text.length > maxLength) return null;
  return text;
}

function cleanSingleLine(
  value: unknown,
  maxLength: number,
  fallback: string | null = null,
): string | null {
  const text = cleanText(value, maxLength, fallback);
  if (!text) return fallback;

  return text
    .replace(/[\u0001-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength) || fallback;
}

function cleanEmail(value: unknown): string | null {
  const email = cleanSingleLine(value, MAX_EMAIL_LENGTH)?.toLowerCase() || null;

  if (
    !email
    || email.includes("\r")
    || email.includes("\n")
    || !/^[^\s@,;<>:"()\[\]\\]+@(?:[a-z0-9-]+\.)+[a-z0-9-]+$/i.test(email)
  ) {
    return null;
  }

  return email;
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
  if (!reader) throw new Error("Wymagane dane odpowiedzi");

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

function normalizeContactMessage(value: unknown): ContactMessageRow | null {
  if (!isRecord(value) || !isUuid(value.id)) return null;

  const email = cleanEmail(value.email);
  if (!email) return null;

  return {
    id: value.id,
    email,
    name: cleanSingleLine(value.name, MAX_NAME_LENGTH),
    previousReply: value.replied_at ? cleanText(value.admin_reply, MAX_MESSAGE_LENGTH) : null,
  };
}

function messageHtml(
  recipientName: string | null,
  message: string,
  templateVersion: number,
): string {
  const greeting = recipientName
    ? `Dzień dobry ${escapeHtml(recipientName)},`
    : "Dzień dobry,";

  const safeParagraphs = message
    .split(/\n{2,}/)
    .map((paragraph) =>
      `<p style="font-size:16px;line-height:1.65;color:#334155;margin:0 0 16px">${escapeHtml(paragraph).replace(/\n/g, "<br>")}</p>`
    )
    .join("");

  return `<!DOCTYPE html>
<html lang="pl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Odpowiedź od Ride24</title>
</head>
<body style="font-family:Arial,sans-serif;background:#F8FAFC;color:#0F172A;margin:0;padding:0">
  <div style="width:100%;padding:40px 0;background:#F8FAFC">
    <div style="max-width:620px;margin:0 auto;background:#ffffff;border-radius:20px;overflow:hidden;border:1px solid #E2E8F0;border-top:8px solid #73D700">
      <div style="padding:30px;text-align:center;background:#1E3A8A">
        ${templateVersion === 2 ? '<img src="cid:ride24-logo" width="160" alt="Ride24" style="color:#ffffff;font-weight:bold;max-width:160px;height:auto;">' : '<img src="https://ride24.pl/assets/bez.png" width="160" alt="Ride24">'}
      </div>
      <div style="padding:38px 34px">
        <p style="font-size:16px;line-height:1.65;color:#334155;margin:0 0 20px">${greeting}</p>
        ${safeParagraphs}
        <p style="font-size:16px;line-height:1.65;color:#334155;margin:24px 0 0">Pozdrawiamy,<br><strong>Zespół Ride24</strong></p>
      </div>
      <div style="padding:22px;text-align:center;font-size:13px;color:#94A3B8;background:#0F172A">
        &copy; 2026 Ride24.pl
      </div>
    </div>
  </div>
</body>
</html>`;
}

function resendConfiguration(): string {
  const key = Deno.env.get("RESEND_API_KEY")?.trim();
  if (!key) throw new Error("EMAIL_CONFIGURATION_MISSING");
  return key;
}

async function loadContactMessage(
  admin: Awaited<ReturnType<typeof requireAdmin>>["admin"],
  email: string,
  messageId: string | null,
): Promise<ContactMessageRow | null> {
  let query = admin
    .from("contact_messages")
    .select("id, email, name, admin_reply, replied_at");

  if (messageId) {
    query = query.eq("id", messageId);
  } else {
    query = query.eq("email", email).order("created_at", { ascending: false }).limit(1);
  }

  const { data, error } = await query.maybeSingle();
  if (error) throw new Error("CONTACT_MESSAGE_LOOKUP_FAILED");

  return normalizeContactMessage(data);
}

async function fingerprint(contact: ContactMessageRow, message: string) {
  const messageFingerprint = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${contact.id}\n${contact.email}\n${message}`),
  );
  return Array.from(new Uint8Array(messageFingerprint))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function sendReplyEmail(
  contact: ContactMessageRow,
  message: string,
  messageIdToken: string,
  apiKey: string,
  templateVersion: number,
): Promise<{ id: string | null; status: number; rejected: boolean; accepted: boolean }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), RESEND_TIMEOUT_MS);
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `ride24-contact-reply/${messageIdToken}`,
      },
      body: JSON.stringify({
        from: "Ride24.pl <kontakt@ride24.pl>",
        to: [contact.email],
        reply_to: "kontakt@ride24.pl",
        subject: "Odpowiedź od Ride24",
        text: message,
        html: messageHtml(contact.name, message, templateVersion),
        ...(templateVersion === 2 ? { attachments: [{
          path: "https://zwyerdeuvyzgkgwglowr.supabase.co/storage/v1/object/public/assets/bez.png",
          filename: "ride24-logo.png",
          content_id: "ride24-logo",
        }] } : {}),
        headers: {
          "X-Ride24-Contact-Message": contact.id,
          "X-Auto-Response-Suppress": "All",
        },
      }),
      signal: controller.signal,
      redirect: "error",
    });
    const data: unknown = await response.json().catch(() => null);
    const id = isRecord(data) && typeof data.id === "string" ? cleanSingleLine(data.id, 500) : null;
    if (response.ok && !id) console.warn("send-reply Resend accepted without usable receipt ID");
    // Explicit, definitive rejections only. A timeout, 409 or 5xx may
    // represent an accepted request. Never release its durable claim.
    const rejected = [400, 401, 403, 404, 405, 413, 422, 429].includes(response.status);
    return { id: response.ok ? id : null, status: response.status, rejected, accepted: response.ok };
  } finally {
    clearTimeout(timeout);
  }
}

async function saveReplyBestEffort(
  admin: Awaited<ReturnType<typeof requireAdmin>>["admin"],
  contact: ContactMessageRow,
  message: string,
): Promise<boolean> {
  const { data, error } = await admin
    .from("contact_messages")
    .update({
      admin_reply: message,
      replied_at: new Date().toISOString(),
      status: "replied",
    })
    .eq("id", contact.id)
    .select("id")
    .maybeSingle();

  if (error || !data) {
    console.error("send-reply contact message update failed");
    return false;
  }

  return true;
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

  try {
    const { admin } = await requireAdmin(req);

    await enforceRateLimit(
      admin,
      req,
      "send-reply",
      RATE_LIMIT_REQUESTS,
      RATE_LIMIT_WINDOW_SECONDS,
    );

    const body = await readJsonObject(req) as RequestBody;
    const recipient = cleanEmail(body.to);
    const message = cleanText(body.message, MAX_MESSAGE_LENGTH);
    const messageId = body.message_id == null || body.message_id === ""
      ? null
      : isUuid(body.message_id)
      ? body.message_id
      : null;

    if (!recipient) {
      return jsonResponse(req, { error: "Nieprawidłowy adres odbiorcy" }, 400);
    }
    if (!message) {
      return jsonResponse(
        req,
        { error: "Treść wiadomości jest pusta albo zbyt długa" },
        400,
      );
    }
    if (
      body.message_id != null
      && body.message_id !== ""
      && messageId === null
    ) {
      return jsonResponse(req, { error: "Nieprawidłowy message_id" }, 400);
    }

    const contact = await loadContactMessage(
      admin,
      recipient,
      messageId,
    );

    if (!contact || contact.email !== recipient) {
      return jsonResponse(
        req,
        {
          error:
            "Adres nie jest powiązany z wiadomością otrzymaną przez Ride24",
        },
        404,
      );
    }

    if (contact.previousReply === message) {
      return jsonResponse(req, { success: true, already_sent: true });
    }

    const key = await fingerprint(contact, message);
    const delivery = { contact_id: contact.id, fingerprint: key };
    const deliveries = admin.from("contact_reply_deliveries");
    // Commit the durable claim before contacting Resend.
    // Ambiguous outcomes must not cause another send.
    const apiKey = resendConfiguration();
    let recovering = false;
    let templateVersion = 2;
    const { error: claimError } = await deliveries.insert({ ...delivery, template_version: templateVersion });
    if (claimError?.code === "23505") {
      const { data, error } = await deliveries.select("state, created_at, template_version").match(delivery).maybeSingle();
      if (error) throw new Error("DELIVERY_LOOKUP_FAILED");
      if (data?.state === "sent") {
        const saved = await saveReplyBestEffort(admin, contact, message);
        return jsonResponse(req, { success: true, already_sent: true, saved_in_database: saved });
      }
      const created = Date.parse(data?.created_at || "");
      // Only claims created after the Resend rollout can be safely replayed.
      // Leave a one-hour buffer before the provider idempotency key expires.
      const age = Date.now() - created;
      if (data?.state !== "pending" || !Number.isFinite(created) || created < Date.parse("2026-12-31T12:07:17.254Z") || age < 0 || age >= 23 * 60 * 60 * 1000) {
        return jsonResponse(req, { error: "Wysyłka bez potwierdzenia. Sprawdź poprzednią próbę w Resend przed ponowieniem." }, 409);
      }
      templateVersion = data.template_version === 2 ? 2 : 1;
      recovering = true;
    } else if (claimError) throw new Error("DELIVERY_CLAIM_FAILED");

    // Keep manual replies from consuming too much of the shared Resend quota.
    if (!recovering) {
    const { data: dailyAllowed, error: dailyError } = await admin.rpc("consume_rate_limit", {
      p_scope: "send-reply-daily", p_key: "ride24-manual-replies",
      p_limit: 10, p_window_seconds: 86400,
    });
    if (dailyError || dailyAllowed !== true) {
      const { error: releaseError } = await deliveries.delete().match(delivery).eq("state", "pending");
      if (releaseError) throw new Error("DELIVERY_RELEASE_FAILED");
      if (dailyError) throw new Error("DELIVERY_RATE_LIMIT_FAILED");
      return jsonResponse(req, { error: "Dzienny limit 10 ręcznych odpowiedzi został osiągnięty. Pozostałe limity są przeznaczone dla wiadomości automatycznych." }, 429);
    }
    }
    let result: Awaited<ReturnType<typeof sendReplyEmail>>;
    try {
      result = await sendReplyEmail(contact, message, key, apiKey, templateVersion);
    } catch {
      console.error("send-reply Resend outcome unknown", contact.id);
      return jsonResponse(req, { error: "Brak potwierdzenia z Resend. Przed ponowieniem sprawdź poprzednią wysyłkę." }, 502);
    }
    if (!result.accepted) {
      console.error("send-reply Resend rejected or unknown", { status: result.status, rejected: result.rejected });
      if (result.rejected && !recovering) {
        const { error: releaseError } = await deliveries.delete().match(delivery).eq("state", "pending");
        if (releaseError) throw new Error("DELIVERY_RELEASE_FAILED");
      }
      return jsonResponse(req, { error: result.rejected && !recovering
        ? "Resend odrzucił próbę wysyłki. Treść odpowiedzi została zachowana."
        : "Brak potwierdzenia z Resend. Przed ponowieniem sprawdź poprzednią wysyłkę."
      }, result.status === 429 ? 429 : 502);
    }
    const { error: sentError } = await deliveries.update({ state: "sent" }).match(delivery);
    if (sentError) console.error("send-reply delivery receipt save failed", contact.id);
    const saved = await saveReplyBestEffort(admin, contact, message);

    return jsonResponse(req, {
      success: true,
      recovered: recovering,
      contact_message_id: contact.id,
      saved_in_database: saved,
      message_id: result.id,
    });
  } catch (error) {
    console.error(
      "send-reply",
      error instanceof Error
        ? error.message === "AUTH_REQUIRED"
          ? "AUTH_REQUIRED"
          : error.message === "ADMIN_REQUIRED"
          ? "ADMIN_REQUIRED"
          : error.message === "RATE_LIMITED"
          ? "RATE_LIMITED"
          : error.message === "EMAIL_CONFIGURATION_MISSING"
          ? "EMAIL_CONFIGURATION_MISSING"
          : /^(CONTACT_MESSAGE_LOOKUP_FAILED|DELIVERY_[A-Z_]+)$/.test(error.message) ? error.message : "REQUEST_FAILED"
        : "UNKNOWN_ERROR",
    );

    if (error instanceof Error && error.message === "EMAIL_CONFIGURATION_MISSING") {
      return jsonResponse(req, { error: "Brak konfiguracji Resend dla odpowiedzi Ride24." }, 503);
    }
    const publicError = publicErrorMessage(error);
    return jsonResponse(
      req,
      { error: publicError.message },
      publicError.status,
    );
  }
});
