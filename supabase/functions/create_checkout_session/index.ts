import {kayfleetLeadTimeAllowed,KAYFLEET_MIN_LEAD_MESSAGE} from "../_shared/kayfleet-contract.mjs";
// Ride24 — bezpieczny zamiennik istniejącej funkcji create_checkout_session.
// Kompatybilny z web i Android: przyjmuje booking_id oraz opcjonalne amount,
// ale wiążącą kwotę zawsze pobiera z bazy po weryfikacji właściciela rezerwacji.
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { androidPaymentReturnUrl } from "../_shared/payment-return.mjs";
import { leadTimeAllowed } from "../_shared/booking-lead-time.mjs";
import {isCaravelBooking,CARAVEL_PRE_CERTIFICATION_ERROR} from "../_shared/caravel-production-hold.mjs";
import {loadCaravelRelease} from "../_shared/caravel-release.ts";
import { apiPaymentEnabled } from "../_shared/api-payment-runtime.ts";
import { arventVerifyCheckout } from "../_shared/arvent-kolaycar.ts";
import { loadPartnerCredentials } from "../_shared/partner-api.ts";
import { hasPaidFulfillmentAdapter, revalidatePaidProvider } from "../_shared/api-provider-fulfillment.ts";
import Stripe from "https://esm.sh/stripe@14?target=deno";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ARVENT_MIN_ANDROID_VERSION = 31;
const STRIPE_SECRET_KEY = Deno.env.get("STRIPE_SECRET_KEY")!;
const stripe = new Stripe(STRIPE_SECRET_KEY, { apiVersion: "2023-10-16" });

const cors = (req: Request) => ({
  "Access-Control-Allow-Origin": req.headers.get("origin") === "https://ride24.pl" ? "https://ride24.pl" : "https://ride24.pl",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Content-Type": "application/json",
});

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  try {
    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader.startsWith("Bearer ")) return new Response(JSON.stringify({ error: "AUTH_REQUIRED" }), { status: 401, headers: cors(req) });

    const userClient = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: authHeader } } });
    const { data: { user }, error: userError } = await userClient.auth.getUser();
    if (userError || !user) return new Response(JSON.stringify({ error: "AUTH_REQUIRED" }), { status: 401, headers: cors(req) });

    const body = await req.json().catch(() => ({}));
    const bookingId = typeof body.booking_id === "string" ? body.booking_id : "";
    const client = typeof body.client === "string" ? body.client.toLowerCase() : "web";
    if (!bookingId) return new Response(JSON.stringify({ error: "INVALID_BOOKING" }), { status: 400, headers: cors(req) });

    const admin = createClient(SUPABASE_URL, SERVICE_KEY);
    const { data: booking, error } = await admin.from("bookings")
      .select("id,client_id,partner_id,status,online_payment_pln,reservation_code,payment_deadline,provider_type,stripe_session_id,cancelled_at,api_quote_id,caravel_terms_document_id,caravel_terms_content_hash,caravel_supplier_quote_id,partners!bookings_partner_id_fkey(api_provider)")
      .eq("id", bookingId).maybeSingle();
    if (error || !booking) return new Response(JSON.stringify({ error: "BOOKING_NOT_FOUND" }), { status: 404, headers: cors(req) });
    if (booking.client_id !== user.id) return new Response(JSON.stringify({ error: "FORBIDDEN" }), { status: 403, headers: cors(req) });
    // Caravel requires Stripe-first and supplier-second. Until the release gate
    // is open (certified + reviewed terms + partner synced) fail closed BEFORE
    // Stripe can charge the Ride24 booking fee; a Caravel booking without the
    // recorded terms consent (only caravel_commit_pending_booking writes it) never pays.
    if (isCaravelBooking(booking)) {
      const release = await loadCaravelRelease(admin);
      if (!release.open || booking.caravel_terms_document_id !== release.terms.documentId ||
          booking.caravel_terms_content_hash !== release.terms.contentHash || !booking.caravel_supplier_quote_id)
        return new Response(JSON.stringify({error:CARAVEL_PRE_CERTIFICATION_ERROR}),{status:409,headers:cors(req)});
    }
    if (!["accepted", "awaiting_payment"].includes(booking.status)) return new Response(JSON.stringify({ error: "PAYMENT_NOT_ALLOWED" }), { status: 409, headers: cors(req) });

    const amount = Number(booking.online_payment_pln || 0);
    if (!Number.isFinite(amount) || amount <= 0) return new Response(JSON.stringify({ error: "INVALID_AMOUNT" }), { status: 409, headers: cors(req) });

    const isApi=booking.provider_type==='api';
    // Arvent in the Android app needs a build that shows status 0, the 24h
    // countdown and the confirmation/refund states (versionCode >= 31, 1.0.28).
    // Older builds get a clear update message instead of an unsupported payment.
    const appVersion=Number(body.app_version_code);
    if(isApi&&booking.partners?.api_provider==='arvent_kolaycar'&&client==='android'
      &&!(Number.isInteger(appVersion)&&appVersion>=ARVENT_MIN_ANDROID_VERSION))
      return new Response(JSON.stringify({error:'ARVENT_APP_UPDATE_REQUIRED',
        message:'Zaktualizuj aplikację Ride24 w Google Play, aby opłacić rezerwację Arvent.',
        message_en:'Update the Ride24 app from Google Play to pay for this Arvent booking.'}),{status:409,headers:cors(req)});
    if(isApi) {
      if(!await apiPaymentEnabled(admin)||!hasPaidFulfillmentAdapter(booking.partners?.api_provider,booking.partner_id))
        return new Response(JSON.stringify({error:'API_PAYMENT_FLOW_PAUSED'}),{status:503,headers:cors(req)});
      if(booking.cancelled_at||!booking.payment_deadline||Date.parse(booking.payment_deadline)<=Date.now())
        return new Response(JSON.stringify({error:'PAYMENT_DEADLINE_EXPIRED'}),{status:409,headers:cors(req)});
      // Pay-first API bookings: re-check the partner's minimum lead time before Stripe.
      // (Local partners are paid after acceptance and are checked when the request is created.)
      {
        const {data:lead,error:leadError}=await admin.from('bookings')
          .select('start_date,pickup_time,pickup_location,partners!bookings_partner_id_fkey(id,provider_type,min_booking_lead_hours)')
          .eq('id',booking.id).maybeSingle();
        const p=Array.isArray(lead?.partners)?lead.partners[0]:lead?.partners;
        const {data:loc}=p?await admin.from('partner_locations').select('country').eq('partner_id',p.id)
          .eq('location_name',String(lead?.pickup_location||'')).maybeSingle():{data:null};
        // Fail closed: no Stripe session unless the saved pickup can be verified.
        const pickupTime=String(lead?.pickup_time||'').slice(0,5);
        if(leadError||!p||!/^\d{4}-\d{2}-\d{2}$/.test(String(lead?.start_date||''))||!/^\d{2}:\d{2}$/.test(pickupTime))
          return new Response(JSON.stringify({error:'BOOKING_MIN_LEAD_TIME_UNVERIFIED'}),{status:409,headers:cors(req)});
        if(!leadTimeAllowed({provider_type:'api',...p},loc?.country,lead.start_date,pickupTime))
          return new Response(JSON.stringify({error:'BOOKING_MIN_LEAD_TIME'}),{status:409,headers:cors(req)});
      }
      const {data:w,error:we}=await admin.from('api_booking_workflows').select('paid_at,state').eq('booking_id',booking.id).maybeSingle();
      if(we||w?.paid_at||(w&&!['awaiting_payment'].includes(w.state)))
        return new Response(JSON.stringify({error:'PAYMENT_NOT_ALLOWED'}),{status:409,headers:cors(req)});
      const premtimi=booking.partner_id==='510e5ce5-60e7-4c51-82d5-0308bcf9b446';
      const rentACarZone=booking.partner_id==='7fe075ea-60b1-44af-8f83-a18cd269e445';
      // Rent a Car Zone TEST checkout: false unless every TEST gate holds
      // (local/test deployment, Stripe TEST key, explicit flag, TEST supplier key).
      let rczTestCheckout=false;
      if(rentACarZone) {
        // Own per-partner switch + public sales flag, then a fresh supplier
        // quote must still equal the accepted total before any Stripe session.
        // Public sales closed: only the controlled owner admin in LIVE (off by default).
        const {rczTestCheckoutAllowed,rczEnvironment}=await import('../_shared/rentacarzone-environment.mjs');
        const {rczEntryAllowed}=await import('../_shared/rentacarzone-controlled-access.mjs');
        const {data:sales,error:salesError}=await admin.from('partners').select('api_enabled,active').eq('id',booking.partner_id).maybeSingle();
        if(salesError||!sales||!(await rczEntryAllowed(admin,sales,user.id,(k:string)=>Deno.env.get(k))))
          return new Response(JSON.stringify({error:'PAYMENT_NOT_ALLOWED'}),{status:409,headers:cors(req)});
        const {data:cart,error:cartError}=await admin.from('bookings')
          .select('*,partners!bookings_partner_id_fkey(api_provider,rental_terms_url,rental_rules_url)')
          .eq('id',booking.id).eq('client_id',user.id).maybeSingle();
        const {data:quote,error:quoteError}=await admin.from('api_quotes').select('*')
          .eq('id',booking.api_quote_id).eq('booking_id',booking.id).maybeSingle();
        if(cartError||quoteError||!cart||cart.partner_id!==booking.partner_id||!quote||!(Date.parse(quote.expires_at)>Date.now()))
          return new Response(JSON.stringify({error:'ACCEPTED_QUOTE_REQUIRED'}),{status:409,headers:cors(req)});
        try {
          const rczCredentials=await loadPartnerCredentials(admin,cart.partner_id);
          rczTestCheckout=rczTestCheckoutAllowed(rczEnvironment(rczCredentials,(k:string)=>Deno.env.get(k)),(k:string)=>Deno.env.get(k));
          await revalidatePaidProvider(rczCredentials,cart,quote);
        } catch (e) {
          const raw=e instanceof Error?e.message:'';
          const reason=/^(?:PARTNER_API_ERROR:)?([A-Z0-9_:]{3,80})$/.exec(raw)?.[1]||'UNKNOWN';
          console.error('create_checkout_session rentacarzone verify failed',booking.id,reason);
          return new Response(JSON.stringify({error:'RCZ_QUOTE_UNVERIFIED',reason}),{status:409,headers:cors(req)});
        }
      }
      if(premtimi) {
        // Public sales closed: only the server-named owner admin may pay (LIVE).
        const {data:sales,error:salesError}=await admin.from('partners').select('api_enabled').eq('id',booking.partner_id).maybeSingle();
        let allowed=!salesError&&sales?.api_enabled===true;
        if(!allowed&&!salesError) {
          const {premtimiControlledAccess}=await import('../_shared/premtimi-controlled-access.mjs');
          allowed=(await premtimiControlledAccess(admin,user.id)).canBook===true;
        }
        if(!allowed) return new Response(JSON.stringify({error:'PAYMENT_NOT_ALLOWED'}),{status:409,headers:cors(req)});
      }
      if(premtimi || booking.partners?.api_provider==='arvent_kolaycar') {
        // Bind the server-owned SIPP quote before returning even a reused Stripe URL.
        const {data:cart,error:cartError}=await admin.from('bookings')
          .select('*,partners!bookings_partner_id_fkey(api_provider,rental_terms_url,rental_rules_url,api_settings)')
          .eq('id',booking.id).eq('client_id',user.id).maybeSingle();
        const {data:quote,error:quoteError}=await admin.from('api_quotes').select('*')
          .eq('id',booking.api_quote_id).eq('booking_id',booking.id).maybeSingle();
        if(cartError||quoteError||!cart||(premtimi ? cart.partner_id!==booking.partner_id : cart.partners?.api_provider!=='arvent_kolaycar')||!quote
          ||!(Date.parse(quote.expires_at)>Date.now()))
          return new Response(JSON.stringify({error:'ACCEPTED_QUOTE_REQUIRED'}),{status:409,headers:cors(req)});
        try {
          const credentials=await loadPartnerCredentials(admin,cart.partner_id);
          const prepared=await revalidatePaidProvider(credentials,cart,quote);
          if(!premtimi) await arventVerifyCheckout(credentials,prepared);
        } catch (e) {
          // Expose only the stable internal reason code (no supplier payload or PII).
          const raw=e instanceof Error?e.message:'';
          const reason=/^(?:PARTNER_API_ERROR:)?([A-Z0-9_:]{3,80})$/.exec(raw)?.[1]||'UNKNOWN';
          console.error('create_checkout_session arvent verify failed',booking.id,reason);
          return new Response(JSON.stringify({error:premtimi?'PREMTIMI_QUOTE_UNVERIFIED':'ARVENT_QUOTE_UNVERIFIED',reason}),{status:409,headers:cors(req)});
        }
      }
      if(booking.partners?.api_provider==='kayfleet') {
        // KayFleet has a 30-minute quote_reference. Before Stripe can charge
        // even the Ride24 fee, verify the exact accepted v2 total, zero deposit,
        // supplier fleet and full-insurance quote against the LIVE API.
        const {data:cart,error:cartError}=await admin.from('bookings')
          .select('*,partners!bookings_partner_id_fkey(api_provider,rental_terms_url,rental_rules_url)')
          .eq('id',booking.id).eq('client_id',user.id).maybeSingle();
        const {data:accepted,error:quoteError}=await admin.from('api_quotes')
          .select('*').eq('id',booking.api_quote_id).eq('booking_id',booking.id).maybeSingle();
        if(cartError||quoteError||!cart||!accepted||!(Date.parse(accepted.expires_at)>Date.now()))
          return new Response(JSON.stringify({error:'KAYFLEET_QUOTE_EXPIRED'}),{status:409,headers:cors(req)});
        if(!kayfleetLeadTimeAllowed(cart.start_date,cart.pickup_time))
          return new Response(JSON.stringify({error:"KAYFLEET_MIN_LEAD_TIME",error_pl:KAYFLEET_MIN_LEAD_MESSAGE.pl,error_en:KAYFLEET_MIN_LEAD_MESSAGE.en}),{status:409,headers:cors(req)});
        try {
          const credentials=await loadPartnerCredentials(admin,cart.partner_id);
          await revalidatePaidProvider(credentials,cart,accepted);
        } catch(error) {
          const raw=error instanceof Error?error.message:'';
          const reason=/^(?:PARTNER_API_ERROR:)?([A-Z0-9_:]{3,80})$/.exec(raw)?.[1]||'UNVERIFIED';
          console.error('KayFleet pre-Stripe quote verification failed',booking.id,reason);
          return new Response(JSON.stringify({error:'KAYFLEET_QUOTE_UNVERIFIED',reason}),{status:409,headers:cors(req)});
        }
      }
      if(booking.stripe_session_id) {
        const old=await stripe.checkout.sessions.retrieve(booking.stripe_session_id);
        if(old.status==='open'&&old.amount_total===Math.round(amount*100)&&old.currency==='pln')
          return new Response(JSON.stringify({url:old.url}),{status:200,headers:cors(req)});
        return new Response(JSON.stringify({error:'PAYMENT_ALREADY_STARTED_OR_EXPIRED'}),{status:409,headers:cors(req)});
      }
      const {data:q,error:qe}=await admin.from('api_quotes').select('raw_response,booking_id,expires_at').eq('id',booking.api_quote_id).maybeSingle();
      if(q?.expires_at&&Date.parse(q.expires_at)<=Date.now())return new Response(JSON.stringify({error:'QUOTE_EXPIRED'}),{status:409,headers:cors(req)});
      if(Date.parse(booking.payment_deadline)-Date.now()<30*60*1000)return new Response(JSON.stringify({error:'PAYMENT_DEADLINE_TOO_CLOSE'}),{status:409,headers:cors(req)});
      // Caravel quotes carry no Renteon ride24_options/calculated: the accepted
      // Caravel quote must be the one bound to this booking (terms and release
      // were verified above; the paid adapter re-quotes before booking).
      const acceptedQuote=isCaravelBooking(booking)
        ?q?.raw_response?.provider_quote_data?.provider==='caravel'
          &&q.raw_response.provider_quote_data.quote_id===booking.caravel_supplier_quote_id
        :booking.partner_id==='7fe075ea-60b1-44af-8f83-a18cd269e445'
          // Rent a Car Zone. A LIVE quote, or a TEST quote only when every TEST
          // gate holds (never on the production project or with a Stripe LIVE key).
          ?(q?.raw_response?.rentacarzone?.environment==='live'
              &&q.raw_response.provider_quote_data?.environment==='live'
            ||rczTestCheckout===true
              &&q?.raw_response?.rentacarzone?.environment==='test'
              &&q.raw_response.provider_quote_data?.environment==='test')
            &&q.raw_response.provider_quote_data?.provider==='rentacarzone'
            &&!!q.raw_response.ride24_options?.snapshot
        :premtimi
          ?q?.raw_response?.premtimi?.environment==='live'
            &&q.raw_response.provider_quote_data?.environment==='live'
            &&!!q.raw_response.ride24_options?.snapshot
          :booking.partners?.api_provider==='arvent_kolaycar'
          ||(booking.partners?.api_provider==='kayfleet'
            &&q?.raw_response?.provider_quote_data?.kayfleet===true
            &&q?.raw_response?.provider_quote_data?.quote?.deposit_amount===0
            &&q?.raw_response?.provider_quote_data?.quote?.insurance_excess===0
            &&!!q?.raw_response?.ride24_options)
          ||(!!q?.raw_response?.ride24_options&&!!q?.raw_response?.provider_quote_data?.calculated);
      if(qe||q?.booking_id!==booking.id||!acceptedQuote)
        return new Response(JSON.stringify({error:'ACCEPTED_QUOTE_REQUIRED'}),{status:409,headers:cors(req)});
    }

    const session = await stripe.checkout.sessions.create({
      ...(isApi?{expires_at:Math.floor(Date.parse(booking.payment_deadline)/1000)}:{}),
      mode: "payment",
      // Do not pin "card": Stripe dynamically offers eligible methods such as BLIK
      // according to the live payment-method configuration, currency and customer.
      line_items: [{
        price_data: {
          currency: "pln",
          product_data: booking.partners?.api_provider === "arvent_kolaycar"
            ? {
                name: body.language === "en" ? "Ride24 booking fee" : "Opłata rezerwacyjna Ride24",
                description: body.language === "en"
                  ? `Booking: ${booking.reservation_code || booking.id}. Pay the remaining rental balance directly to the rental company according to your offer.`
                  : `Rezerwacja: ${booking.reservation_code || booking.id}. Pozostałą należność za wynajem płacisz bezpośrednio wypożyczalni zgodnie z ofertą.`,
              }
            : {
                name: "Ride24 – Auta z różnych zakątków świata",
                description: `Rezerwacja: ${booking.reservation_code || booking.id}`,
              },
          unit_amount: Math.round(amount * 100),
        },
        quantity: 1,
      }],
      metadata: { booking_id: booking.id, client_id: user.id },
      client_reference_id: booking.id,
      success_url: client === "android"
        ? androidPaymentReturnUrl(SUPABASE_URL, booking.id, "success", body.return_app, body.language)
        : "https://ride24.pl/klient.html?payment=success",
      cancel_url: client === "android"
        ? androidPaymentReturnUrl(SUPABASE_URL, booking.id, "cancel", body.return_app, body.language)
        : "https://ride24.pl/klient.html?payment=cancel",
    },isApi?{idempotencyKey:'ride24-api-checkout:'+booking.id}:undefined);

    if(isApi) {
      const {data:saved,error:saveError}=await admin.from("bookings").update({status:"awaiting_payment",stripe_session_id:session.id,
        stripe_amount_cents:Math.round(amount*100),stripe_currency:'pln',stripe_checkout_created_at:new Date().toISOString()
      }).eq('id',booking.id).eq('status',booking.status).is('cancelled_at',null).select('id');
      if(saveError||!saved?.length)throw Error('PAYMENT_SESSION_NOT_BOUND');
    } else {
      const {error}=await admin.from('bookings').update({status:'awaiting_payment',stripe_session_id:session.id}).eq('id',booking.id);
      if(error)throw Error('PAYMENT_SESSION_NOT_BOUND');
    }
    return new Response(JSON.stringify({ url: session.url }), { status: 200, headers: cors(req) });
  } catch (e) {
    console.error("create_checkout_session secure", e);
    return new Response(JSON.stringify({ error: "PAYMENT_SESSION_FAILED" }), { status: 500, headers: cors(req) });
  }
});
