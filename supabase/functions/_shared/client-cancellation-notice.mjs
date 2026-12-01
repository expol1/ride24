// Client notification about an EFFECTIVE booking cancellation (all partners).
// Pure helpers shared by email-worker and client-push; no prices are computed
// here, only stored refund data is presented.

// Local partner: the Ride24 status alone is final. API partner with a supplier
// reference: only after the supplier confirmed the cancellation
// (api_status='cancelled', set by client-cancel-booking, status-sync polling or
// a provider webhook). An API booking never sent to the supplier has no
// reference and is final locally.
/** @param {{status?: unknown, provider_type?: unknown, api_booking_reference?: unknown, api_status?: unknown} | null | undefined} b */
export function cancellationConfirmed(b) {
  if (!b || b.status !== "cancelled") return false;
  const supplierBooking = b.provider_type === "api" && Boolean(b.api_booking_reference);
  return !supplierBooking || b.api_status === "cancelled";
}

// Language: the client's app locale if known, otherwise the profile country.
// Ride24 default (and Poland) is Polish; any other known country gets English.
/** @param {{locales?: unknown[], country?: string | null}} [input] */
export function clientLanguage({ locales = [], country = null } = {}) {
  const locale = (Array.isArray(locales) ? locales : [])
    .map((x) => (typeof x === "string" ? x.trim().toLowerCase() : ""))
    .find(Boolean);
  if (locale) return locale.startsWith("pl") ? "pl" : "en";
  const c = String(country ?? "").trim().toLowerCase();
  if (!c || c === "null" || ["pl", "pol", "poland", "polska"].includes(c)) return "pl";
  return "en";
}

const money = (n) => (Number.isFinite(n) ? n.toFixed(2) : null);

// Refund exactly as stored: manual refund (bookings.refund_*), automatic
// Stripe refund of an API workflow, no refund under the terms, or nothing paid.
/** @param {{booking?: {refund_status?: string | null, refund_amount_pln?: unknown} | null, paid?: boolean, workflow?: {state?: string, amount_cents?: unknown, currency?: string | null} | null}} [input] */
export function cancellationRefund({ booking, paid, workflow } = {}) {
  const status = booking?.refund_status;
  if (status === "pending" || status === "completed") {
    const amount = Number(booking.refund_amount_pln);
    return { kind: "manual", state: status, amount_pln: Number.isFinite(amount) ? amount : null };
  }
  const ws = workflow?.state;
  if (["refund_pending", "refunding", "refunded", "refund_failed"].includes(ws)) {
    const cents = Number(workflow.amount_cents);
    return {
      kind: "card",
      state: ws === "refunded" ? "completed" : ws === "refund_failed" ? "failed" : "pending",
      amount_pln: Number.isSafeInteger(cents) && String(workflow.currency || "pln").toLowerCase() === "pln" ? cents / 100 : null,
    };
  }
  return { kind: paid ? "none_policy" : "none_unpaid", state: null, amount_pln: null };
}

const T = {
  pl: {
    subject: (c) => `Ride24 – rezerwacja ${c} została anulowana`,
    title: "Rezerwacja została anulowana",
    code: "Numer rezerwacji",
    intro: "Potwierdzamy skuteczne anulowanie Twojej rezerwacji.",
    supplier: "Anulowanie zostało potwierdzone przez wypożyczalnię.",
    refundLabel: "Zwrot",
    manual: { pending: (a) => `Zwrot ${a} PLN jest w toku – przelew na wskazany numer konta.`,
      completed: (a) => `Zwrot ${a} PLN został zrealizowany przelewem na wskazany numer konta.` },
    card: { pending: (a) => `Zwrot ${a} PLN na pierwotną metodę płatności jest w toku. Termin zaksięgowania zależy od banku.`,
      completed: (a) => `Zwrot ${a} PLN na pierwotną metodę płatności został zrealizowany. Termin zaksięgowania zależy od banku.`,
      failed: (a) => `Zwrot ${a} PLN wymaga obsługi przez Ride24. Skontaktujemy się w sprawie sposobu zwrotu.` },
    none_policy: "Zgodnie z warunkami anulowania zwrot opłaty rezerwacyjnej nie przysługuje.",
    none_unpaid: "Nie pobrano żadnej opłaty za tę rezerwację.",
    button: "Przejdź do panelu",
    pushTitle: "Rezerwacja anulowana",
    pushBody: (c) => `Rezerwacja ${c} została anulowana. Szczegóły i status zwrotu znajdziesz w Ride24.`,
  },
  en: {
    subject: (c) => `Ride24 – booking ${c} has been cancelled`,
    title: "Your booking has been cancelled",
    code: "Booking number",
    intro: "We confirm that your booking has been cancelled.",
    supplier: "The cancellation has been confirmed by the rental company.",
    refundLabel: "Refund",
    manual: { pending: (a) => `Your refund of ${a} PLN is in progress – bank transfer to the account you provided.`,
      completed: (a) => `Your refund of ${a} PLN has been paid by bank transfer to the account you provided.` },
    card: { pending: (a) => `Your refund of ${a} PLN to the original payment method is in progress. Posting time depends on your bank.`,
      completed: (a) => `Your refund of ${a} PLN to the original payment method has been completed. Posting time depends on your bank.`,
      failed: (a) => `Your refund of ${a} PLN needs attention from Ride24. We will contact you about the refund method.` },
    none_policy: "Under the cancellation terms, the booking fee is not refundable.",
    none_unpaid: "No payment was taken for this booking.",
    button: "Go to your account",
    pushTitle: "Booking cancelled",
    pushBody: (c) => `Booking ${c} has been cancelled. See the details and refund status in Ride24.`,
  },
};

export function cancellationEmailText({ lang, code, supplierConfirmed, refund }) {
  const t = T[lang === "en" ? "en" : "pl"];
  const lines = [t.intro];
  if (supplierConfirmed) lines.push(t.supplier);
  let refundLine;
  if (refund.kind === "manual" || refund.kind === "card") {
    const amount = money(refund.amount_pln);
    if (!amount) return null; // never show a refund without its stored amount
    refundLine = t[refund.kind][refund.state]?.(amount) ?? null;
    if (!refundLine) return null;
  } else {
    refundLine = refund.kind === "none_policy" ? t.none_policy : t.none_unpaid;
  }
  lines.push(refundLine);
  return {
    subject: t.subject(code), title: t.title, codeLabel: t.code, lines,
    refundAmount: refund.kind === "manual" || refund.kind === "card" ? `${money(refund.amount_pln)} PLN` : null,
    refundLabel: t.refundLabel, button: t.button,
  };
}

export function cancellationPushText(lang, code) {
  const t = T[lang === "en" ? "en" : "pl"];
  return { title: t.pushTitle, body: t.pushBody(code) };
}
