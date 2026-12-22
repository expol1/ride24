import { serve } from "https://deno.land/std/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2"
import { PDFDocument, rgb } from "https://esm.sh/pdf-lib"
import fontkit from "https://esm.sh/@pdf-lib/fontkit@1.1.1"


const corsHeaders = {
  "Access-Control-Allow-Origin": "https://ride24.pl",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods":
    "POST, OPTIONS"
}

const jsonHeaders = {
  ...corsHeaders,
  "Content-Type": "application/json",
  "Cache-Control": "no-store"
}

const json = (body: object, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: jsonHeaders })

// Same field constraints as the customer profile. No silent truncation.
function validateInvoiceProfile(raw: any) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const p: Record<string, string> = {}
  for (const key of ["company_name", "nip", "street", "postal_code", "city"]) {
    if (key === "nip" && raw[key] == null) { p[key] = ""; continue }
    if (typeof raw[key] !== "string") return null
    p[key] = raw[key].trim().replace(/\s+/g, " ")
    if (/[\x00-\x1f\x7f]/.test(p[key])) return null
  }
  if (p.company_name.length < 2 || p.company_name.length > 140 ||
      p.street.length < 3 || p.street.length > 160 ||
      p.city.length < 2 || p.city.length > 100 ||
      !/^\d{2}-\d{3}$/.test(p.postal_code) ||
      (p.nip !== "" && !/^\d{10}$/.test(p.nip))) return null
  return p
}

async function lookupReceipt(supabase: any, booking: any) {
  const { data, error } = await supabase.from("receipts")
    .select("booking_id,user_id,receipt_number,pdf_url")
    .eq("booking_id", booking.id).maybeSingle()
  if (error) throw new Error("Receipt lookup failed")
  if (data && data.user_id !== booking.client_id) throw new Error("Receipt ownership mismatch")
  return data
}

async function finishExistingReceipt(supabase: any, booking: any, receipt: any) {
  if (!receipt?.receipt_number || !receipt?.pdf_url ||
      receipt.pdf_url !== `receipts/${receipt.receipt_number}.pdf`) {
    throw new Error("Receipt record is incomplete")
  }
  const { data: file, error: storageError } = await supabase.storage
    .from("receipts").download(receipt.pdf_url)
  if (storageError || !file || file.size < 5 ||
      await file.slice(0, 5).text() !== "%PDF-") {
    throw new Error("Receipt PDF is missing or invalid")
  }
  if (!booking.receipt_generated) {
    const { data, error } = await supabase.from("bookings")
      .update({ receipt_generated: true })
      .eq("id", booking.id).eq("client_id", booking.client_id).eq("status", "paid")
      .select("id,receipt_generated").single()
    if (error || data?.receipt_generated !== true) throw new Error("Receipt finalization failed")
  }
  return json({ ok: true, receipt_number: receipt.receipt_number })
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", {
      headers: corsHeaders
    })
  }

  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405)

  let booking_id: string | null = null
  let supabase: any = null
  let requestBody: any = {}

  try {
    try { requestBody = await req.json() } catch { return json({ error: "Invalid JSON" }, 400) }
    booking_id = requestBody?.booking_id || requestBody?.record?.id || requestBody?.id

    if (!booking_id) {
      return new Response(
        "Missing booking_id",
        {
          status: 400,
          headers: corsHeaders
        }
      )
    }

    supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    )

    // ===== AUTH / OWNERSHIP =====
    // The function validates the access token itself and enforces booking ownership.
    const authHeader = req.headers.get("Authorization") || ""
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : ""
    if (!token) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: jsonHeaders
      })
    }

    const { data: authData, error: authError } = await supabase.auth.getUser(token)
    if (authError || !authData?.user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: jsonHeaders
      })
    }
    const currentUser = authData.user

    // ===== FETCH BOOKING =====
    const { data: booking, error: fetchError } = await supabase
  .from("bookings")
  .select(`
  *,
  profiles!fk_client(name,email,phone),
  partners!bookings_partner_id_fkey(company_name,phone,emergency_phone),
  pickup_location_join:partner_locations!pickup_location_id(location_name),
  car_classes!bookings_car_class_id_fkey(class_code)
`)
  .eq("id", booking_id)
  .single();

// 🔥 NOWE – łapiemy błędy z bazy
if (fetchError) {
  console.error("❌ DB ERROR:", fetchError.message);
  throw new Error(fetchError.message);
}

// 🔥 zostaje jak było
if (!booking) {
  return new Response(JSON.stringify({ error: "Booking not found" }), {
    status: 404,
    headers: jsonHeaders
  })
}

if (booking.client_id !== currentUser.id) {
  return new Response(JSON.stringify({ error: "Forbidden" }), {
    status: 403,
    headers: jsonHeaders
  })
}

if (booking.status !== "paid") {
  return new Response(
    JSON.stringify({ error: "Booking is not paid" }),
    {
      status: 409,
      headers: jsonHeaders
    }
  );
}
// The booking_id unique index is authoritative; the boolean flag is recoverable.
const existing = await lookupReceipt(supabase, booking)
if (existing) return await finishExistingReceipt(supabase, booking, existing)
if (booking.receipt_generated) {
  return json({ error: "Receipt state inconsistent; contact support", code: "RECEIPT_STATE" }, 409)
}

const { data: payment, error: paymentError } = await supabase
  .from("payments").select("amount,currency,stripe_session_id,status,created_at")
  .eq("booking_id", booking.id).eq("status", "paid").single()
if (paymentError || !payment) throw new Error("Paid payment record not found")
const amount = Number(payment.amount)
if (payment.amount == null || !Number.isFinite(amount) || amount <= 0 ||
    String(payment.currency || "").toUpperCase() !== "PLN" ||
    Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-6) {
  return json({ error: "Invalid paid amount or currency", code: "PAYMENT_DATA" }, 400)
}
if (booking.online_payment_pln != null &&
    Math.abs(amount - Number(booking.online_payment_pln)) > 0.000001) {
  return json({ error: "Paid amount differs from booking", code: "PAYMENT_DATA" }, 409)
}

// Invoice details explicitly confirmed in the modal (including single use)
// take precedence. Existing callers without a snapshot use their own saved profile.
let rawProfile: any = null
if (Object.prototype.hasOwnProperty.call(requestBody, "invoice_profile")) {
  rawProfile = requestBody.invoice_profile
} else {
  const { data, error } = await supabase.from("user_invoice_profiles")
    .select("company_name,nip,street,postal_code,city")
    .eq("user_id", booking.client_id).maybeSingle()
  if (error) throw new Error("Invoice profile lookup failed")
  rawProfile = data
}
const invoiceProfile = validateInvoiceProfile(rawProfile)
if (!invoiceProfile) {
  return json({ error: "Uzupełnij poprawne dane nabywcy.", code: "INVALID_INVOICE_PROFILE" }, 400)
}

// ===== PDF =====
const pdfDoc = await PDFDocument.create()
pdfDoc.registerFontkit(fontkit)

const [regFont, boldFont, logoRes] = await Promise.all([
  supabase.storage
    .from("assets")
    .download("fonts/Roboto-Regular.ttf"),

  supabase.storage
    .from("assets")
    .download("fonts/Roboto-Medium.ttf"),

  supabase.storage
    .from("assets")
    .download("bez.png")
])

if ([regFont, boldFont, logoRes].some(result => result.error || !result.data)) {
  throw new Error("Receipt PDF assets unavailable")
}
const { data: receiptNumber, error: numberError } =
  await supabase.rpc("get_next_receipt_number")
if (numberError || typeof receiptNumber !== "string" || !/^R24-RCH-\d+$/.test(receiptNumber)) {
  throw new Error("Cannot generate receipt number")
}

const font =
  await pdfDoc.embedFont(
    await regFont.data.arrayBuffer()
  )

const bold =
  await pdfDoc.embedFont(
    await boldFont.data.arrayBuffer()
  )

const logoImage =
  await pdfDoc.embedPng(
    await logoRes.data.arrayBuffer()
  )

const reservation =
  booking.reservation_code ??
  booking.id.slice(0,8).toUpperCase()

const page =
  pdfDoc.addPage([595.28,841.89])

const brandBlue =
  rgb(0.06,0.22,0.42)

const brandGreen =
  rgb(0.45,0.85,0.25)

const lightGray =
  rgb(0.9,0.9,0.9)
const borderGray =
  rgb(0.84,0.88,0.92)

const cardGray =
  rgb(0.97,0.98,0.99)

const textDark =
  rgb(0.13,0.17,0.23)

const textMuted =
  rgb(0.42,0.48,0.56)

const pageWidth =
  page.getWidth()

const pageHeight =
  page.getHeight()

const marginX = 40
const contentWidth =
  pageWidth - marginX * 2

const issuedDate =
  new Date().toLocaleDateString("pl-PL", { timeZone: "Europe/Warsaw" })

const paymentDate =
  payment?.created_at
    ? new Date(payment.created_at)
        .toLocaleDateString("pl-PL", { timeZone: "Europe/Warsaw" })
    : issuedDate

const paymentStatus =
  payment.status === "paid"
    ? "Opłacono online"
    : payment.status

const paymentIntent =
  payment?.stripe_session_id || "-"

const sellerLines = [
  "Ride24.pl",
  "Emilia Sowa",
  "ul. Przyszłości 38/3",
  "70-893 Szczecin",
  "Polska"
]

const buyerLines = [
  invoiceProfile?.company_name ||
    booking.profiles?.name || "-",
  ...(invoiceProfile?.nip
    ? [`NIP: ${invoiceProfile.nip}`]
    : []),
  invoiceProfile?.street || "-",
  `${invoiceProfile?.postal_code || ""} ${invoiceProfile?.city || ""}`.trim() || "-"
]

const drawCard = (
  x: number,
  y: number,
  width: number,
  height: number,
  color = cardGray
) => {
  page.drawRectangle({
    x,
    y,
    width,
    height,
    color,
    borderColor: borderGray,
    borderWidth: 1
  })
}

// Wrap all buyer fields and adapt line spacing/font size to the fixed card.
// A long company name/address must not cover the next field.
const layoutCardLines = (lines: string[], maxWidth: number) => {
  const wrap = (value: string, size: number) => {
    const out: string[] = []
    let line = ""
    for (const word of value.split(" ")) {
      const joined = line ? line + " " + word : word
      if (font.widthOfTextAtSize(joined, size) <= maxWidth) {
        line = joined; continue
      }
      if (line) { out.push(line); line = "" }
      for (const char of word) {
        if (line && font.widthOfTextAtSize(line + char, size) > maxWidth) {
          out.push(line); line = ""
        }
        line += char
      }
    }
    if (line) out.push(line)
    return out
  }
  let size = 10.5
  let wrapped = lines.flatMap(line => wrap(line, size))
  while (wrapped.length * (size + 2.5) > 90 && size > 7.5) {
    size -= 0.5
    wrapped = lines.flatMap(line => wrap(line, size))
  }
  // The card may expand into the blank space above the footer. For extremely
  // wide names reduce type only as much as needed to fit that expanded card.
  while (wrapped.length * (size + 2.5) > 149 && size > 6.5) {
    size -= 0.5
    wrapped = lines.flatMap(line => wrap(line, size))
  }
  return { lines: wrapped, size, height: wrapped.length * (size + 2.5) }
}
const drawCardLines = (layout: ReturnType<typeof layoutCardLines>, x: number, startY: number) => {
  layout.lines.forEach((line, index) => page.drawText(line, {
    x, y: startY - index * (layout.size + 2.5), size: layout.size, font, color: textDark
  }))
}

let cursorY =
  pageHeight - 36

// ===== SEKCJA 1: HEADER =====
const headerHeight = 114
const headerY =
  cursorY - headerHeight

drawCard(
  marginX,
  headerY,
  contentWidth,
  headerHeight,
  rgb(1,1,1)
)

page.drawRectangle({
  x: marginX,
  y: headerY + headerHeight - 6,
  width: contentWidth,
  height: 6,
  color: brandBlue
})

page.drawRectangle({
  x: marginX,
  y: headerY + headerHeight - 10,
  width: contentWidth,
  height: 4,
  color: brandGreen
})

page.drawImage(
  logoImage,
  {
    x: marginX + 16,
    y: headerY + 28,
    width: 128,
    height: 44
  }
)

const headerInfoWidth = 228
const headerInfoX =
  marginX + contentWidth - headerInfoWidth - 14
const headerInfoY =
  headerY + 16

drawCard(
  headerInfoX,
  headerInfoY,
  headerInfoWidth,
  headerHeight - 28,
  rgb(0.96,0.98,1)
)

page.drawText(
  "RACHUNEK",
  {
    x: headerInfoX + 14,
    y: headerInfoY + 65,
    size: 16,
    font: bold,
    color: brandBlue
  }
)

page.drawText(
  receiptNumber,
  {
    x: headerInfoX + 14,
    y: headerInfoY + 47,
    size: 11,
    font: bold,
    color: textDark
  }
)

page.drawText(
  `Data wystawienia: ${issuedDate}`,
  {
    x: headerInfoX + 14,
    y: headerInfoY + 30,
    size: 9.8,
    font,
    color: textMuted
  }
)

page.drawText(
  `Numer rezerwacji: ${reservation}`,
  {
    x: headerInfoX + 14,
    y: headerInfoY + 14,
    size: 9.8,
    font,
    color: textMuted,
    maxWidth: headerInfoWidth - 24,
    lineHeight: 12
  }
)

// ===== SEKCJA 2: SPRZEDAWCA / NABYWCA =====
cursorY = headerY - 18

const columnsGap = 16
const columnWidth =
  (contentWidth - columnsGap) / 2
const sellerLayout = layoutCardLines(sellerLines, columnWidth - 24)
const buyerLayout = layoutCardLines(buyerLines, columnWidth - 24)
const cardsHeight = Math.max(136, Math.ceil(Math.max(sellerLayout.height, buyerLayout.height) + 46))
if (cardsHeight > 195) throw new Error("Receipt address too long for PDF")
const cardsY =
  cursorY - cardsHeight

drawCard(
  marginX,
  cardsY,
  columnWidth,
  cardsHeight
)

drawCard(
  marginX + columnWidth + columnsGap,
  cardsY,
  columnWidth,
  cardsHeight
)

page.drawText(
  "SPRZEDAWCA",
  {
    x: marginX + 14,
    y: cardsY + cardsHeight - 22,
    size: 11,
    font: bold,
    color: brandBlue
  }
)

drawCardLines(
  sellerLayout,
  marginX + 14,
  cardsY + cardsHeight - 40
)

const buyerX =
  marginX + columnWidth + columnsGap

page.drawText(
  "NABYWCA",
  {
    x: buyerX + 14,
    y: cardsY + cardsHeight - 22,
    size: 11,
    font: bold,
    color: brandBlue
  }
)

drawCardLines(
  buyerLayout,
  buyerX + 14,
  cardsY + cardsHeight - 40
)

// ===== SEKCJA 3: SZCZEGÓŁY TRANSAKCJI =====
cursorY = cardsY - 20

page.drawText(
  "SZCZEGÓŁY TRANSAKCJI",
  {
    x: marginX,
    y: cursorY,
    size: 12.5,
    font: bold,
    color: textDark
  }
)

const tableTop =
  cursorY - 16

const transactionRows:
  Array<[string, string]> = [
    ["Numer rezerwacji", reservation],
    [
      "Klasa pojazdu",
      booking.car_classes?.class_code || "-"
    ],
    ["Status płatności", paymentStatus],
    [
      "Numer transakcji",
      paymentIntent.length > 42
        ? paymentIntent.slice(0, 42) + "..."
        : paymentIntent
    ],
    ["Data płatności", paymentDate]
  ]

const tableHeaderHeight = 30
const tableRowHeight = 28
const tableHeight =
  tableHeaderHeight +
  transactionRows.length * tableRowHeight
const tableBottom =
  tableTop - tableHeight
const splitX =
  marginX + contentWidth * 0.44

drawCard(
  marginX,
  tableBottom,
  contentWidth,
  tableHeight,
  rgb(1,1,1)
)

page.drawRectangle({
  x: marginX,
  y: tableTop - tableHeaderHeight,
  width: contentWidth,
  height: tableHeaderHeight,
  color: lightGray
})

page.drawLine({
  start: { x: splitX, y: tableBottom },
  end: { x: splitX, y: tableTop },
  thickness: 1,
  color: borderGray
})

page.drawText(
  "Opis",
  {
    x: marginX + 12,
    y: tableTop - 20,
    size: 10.5,
    font: bold,
    color: textDark
  }
)

page.drawText(
  "Wartość",
  {
    x: splitX + 12,
    y: tableTop - 20,
    size: 10.5,
    font: bold,
    color: textDark
  }
)

transactionRows.forEach(
  ([label, value], index) => {
    const rowTop =
      tableTop -
      tableHeaderHeight -
      index * tableRowHeight
    const rowY =
      rowTop - tableRowHeight

    page.drawLine({
      start: { x: marginX, y: rowY },
      end: { x: marginX + contentWidth, y: rowY },
      thickness: 1,
      color: borderGray
    })

    page.drawText(
      label,
      {
        x: marginX + 12,
        y: rowTop - 18,
        size: 10.2,
        font,
        color: textDark
      }
    )

    page.drawText(
      value,
      {
        x: splitX + 12,
        y: rowTop - 18,
        size: 10.2,
        font: label === "Payment Intent" ? font : bold,
        color: textDark,
        maxWidth: marginX + contentWidth - (splitX + 24),
        lineHeight: 12
      }
    )
  }
)

// ===== SEKCJA 4: PODSUMOWANIE =====
cursorY = tableBottom - 24

page.drawLine({
  start: { x: marginX, y: cursorY },
  end: { x: marginX + contentWidth, y: cursorY },
  thickness: 2,
  color: brandBlue
})

const summaryHeight = 86
const summaryY =
  cursorY - summaryHeight - 10

drawCard(
  marginX,
  summaryY,
  contentWidth,
  summaryHeight,
  rgb(0.95,0.98,1)
)

page.drawText(
  "KWOTA OPŁACONA",
  {
    x: marginX + 16,
    y: summaryY + 52,
    size: 11,
    font: bold,
    color: textMuted
  }
)

page.drawText(
  `${amount.toFixed(2).replace(".", ",")} PLN`,
  {
    x: marginX + 16,
    y: summaryY + 18,
    size: 27,
    font: bold,
    color: brandBlue
  }
)

// ===== SEKCJA 5: INFORMACJE =====
const infoBoxHeight = 62
const infoBoxY =
  summaryY - infoBoxHeight - 14

drawCard(
  marginX,
  infoBoxY,
  contentWidth,
  infoBoxHeight,
  lightGray
)

page.drawText(
  "Rachunek dotyczy opłaty rezerwacyjnej Ride24.",
  {
    x: marginX + 14,
    y: infoBoxY + 38,
    size: 10,
    font,
    color: textMuted
  }
)

page.drawText(
  "Płatność została zrealizowana online.",
  {
    x: marginX + 14,
    y: infoBoxY + 22,
    size: 10,
    font,
    color: textMuted
  }
)

// ===== SEKCJA 6: STOPKA =====
const footerLineY = 84

page.drawLine({
  start: { x: marginX, y: footerLineY },
  end: { x: marginX + contentWidth, y: footerLineY },
  thickness: 1,
  color: borderGray
})

page.drawText(
  "Dziękujemy za skorzystanie z Ride24.",
  {
    x: marginX,
    y: 62,
    size: 10,
    font: bold,
    color: textDark
  }
)

page.drawText(
  "Zapraszamy ponownie na Ride24.pl",
  {
    x: marginX,
    y: 48,
    size: 10,
    font,
    color: textDark
  }
)

page.drawText(
  "Dokument wygenerowany automatycznie przez system Ride24.",
  {
    x: marginX,
    y: 32,
    size: 9,
    font,
    color: textMuted
  }
)

const pdfBytes =
  await pdfDoc.save()

const filePath =
  `receipts/${receiptNumber}.pdf`

const { data: uploaded, error: uploadError } = await supabase.storage
  .from("receipts").upload(filePath, pdfBytes, { contentType: "application/pdf", upsert: false })
if (uploadError || !uploaded) throw new Error("Receipt PDF upload failed")

// The existing UNIQUE(booking_id) index prevents a second receipt.
// Do not overwrite any previously issued file. If two requests raced,
// preserve the winning record and remove only our unreferenced file.
const { data: inserted, error: insertError } = await supabase.from("receipts")
  .insert({ booking_id: booking.id, user_id: booking.client_id,
    receipt_number: receiptNumber, pdf_url: filePath })
  .select("booking_id,user_id,receipt_number,pdf_url").single()

if (insertError || !inserted) {
  const winner = await lookupReceipt(supabase, booking)
  if (winner?.pdf_url === filePath) {
    // An ambiguous network error can hide a committed insert.
    return await finishExistingReceipt(supabase, booking, winner)
  }
  // With a definitive PostgreSQL rejection, no row can refer to this upload.
  // Never delete on an ambiguous transport failure (could still be committed).
  if (insertError?.code && /^[0-9A-Z]{5}$/.test(insertError.code) &&
      !String(insertError.code).startsWith("PGRST") &&
      !String(insertError.code).startsWith("08") &&
      !["40003","57014","XX000"].includes(insertError.code)) {
    const { error: cleanupError } = await supabase.storage.from("receipts").remove([filePath])
    if (cleanupError) console.error("Receipt orphan cleanup failed", receiptNumber)
  }
  if (winner) return await finishExistingReceipt(supabase, booking, winner)
  throw new Error("Receipt record insert failed")
}

const result = await finishExistingReceipt(supabase, booking, inserted)
console.log("Receipt READY:", receiptNumber)
return result
} catch (err: any) {
  console.error(err)

  return new Response(
    JSON.stringify({
      error: "Receipt generation failed; retry or contact support"
    }),
    {
      status: 500,
      headers: jsonHeaders
    }
  )
}
})
