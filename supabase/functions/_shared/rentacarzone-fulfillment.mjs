// Rent a Car Zone paid fulfilment: after the separate Ride24 fee is paid,
// re-price with POST /quote and book with POST /bookings. The rental itself
// is paid by the customer to the partner at pick-up.
import {rczClient, RczError} from './rentacarzone-client.mjs';
import {RCZ_PARTNER_ID, rczEnvironment, rczPartnerReference, assertRczPreparedEnvironment} from './rentacarzone-environment.mjs';
import {rczBookingRequest, rczGroups, rczQuoteItems, rczReceipt, rczStaticExtras, rczDriverAge} from './rentacarzone-catalog.mjs';

export const partnerId = RCZ_PARTNER_ID;

export function clientFor(credentials, env, options) {
  const environment = rczEnvironment(credentials, env);
  return {api: rczClient(environment, options), environment};
}

const cents = n => Math.round(Number(n) * 100);

// Fresh search + quote for the accepted group, extras and driver age.
export async function rczFreshQuote(api, accepted, environmentName, env) {
  const offers = (await api.offers(accepted.query)).data;
  const group = rczGroups(offers, {environment: environmentName, env, query: accepted.query})
    .find(g => g.external_id === accepted.group);
  if (!group) throw Error('RCZ_PROVIDER_UNAVAILABLE');
  const offerId = group.provider_quote_data.offer_id;
  const quote = (await api.quote({offerId, extras: accepted.extras, ...(accepted.driverAge ? {driverAge: accepted.driverAge} : {})})).data;
  // Extras are not read per quote (the supplier asks for at most one
  // catalogue read a day). The quote itself proves each extra is still free.
  const catalogue = rczStaticExtras();
  const priced = rczQuoteItems(quote, catalogue);
  return {offerId, quote, priced, group, catalogue};
}

export async function prepareRcz(api, booking, q, environment, env) {
  if (!environment?.provider || !environment.referencePrefix) throw Error('RCZ_ENVIRONMENT_REQUIRED');
  const accepted = q?.raw_response?.rentacarzone;
  const snapshot = q?.raw_response?.ride24_options?.snapshot;
  if (accepted?.environment !== environment.name) throw Error('ACCEPTED_QUOTE_MISMATCH');
  if (!accepted || !snapshot || booking.partner_id !== partnerId || q.partner_id !== partnerId ||
    q.booking_id !== booking.id || q.id !== booking.api_quote_id || q.car_class_id !== booking.car_class_id ||
    q.external_group_id !== accepted.group || q.currency !== 'EUR' || booking.partner_currency !== 'EUR' ||
    booking.partner_terms_snapshot !== booking.partners?.rental_terms_url ||
    booking.partner_rules_snapshot !== booking.partners?.rental_rules_url ||
    cents(booking.partner_net_price_snapshot) !== snapshot.partner_cents ||
    cents(booking.online_payment_pln) !== snapshot.online_pln_cents || booking.cancelled_at)
    throw Error('ACCEPTED_QUOTE_MISMATCH');
  if (['cancelled', 'rejected', 'expired', 'payment_expired'].includes(booking.status)) throw Error('CANCELLED_BEFORE_DISPATCH');
  const mainAge = rczDriverAge(Number(booking.main_driver_age));
  if (accepted.driverAge !== null && accepted.driverAge !== undefined && accepted.driverAge !== mainAge) throw Error('ACCEPTED_QUOTE_MISMATCH');
  const saved = accepted.additionalDriver ?? null;
  const second = saved ? {firstName: saved.firstName, lastName: saved.lastName, age: saved.driverAge} : null;
  if (second ? (booking.add_driver_age === null || Number(booking.add_driver_age) !== second.age ||
      String(booking.add_driver_name ?? '').trim() !== `${second.firstName} ${second.lastName}`.trim()) : booking.add_driver_name)
    throw Error('ACCEPTED_QUOTE_MISMATCH');
  const fresh = await rczFreshQuote(api, {...accepted, driverAge: mainAge}, environment.name, env);
  if (fresh.priced.totalCents !== snapshot.partner_cents) throw Error('RCZ_PRICE_CHANGED');
  const partnerReference = rczPartnerReference(environment, booking.id);
  // Ages come from the Ride24 booking (saved profile/driver ages, bound into
  // the accepted price); no date of birth is read or sent.
  const request = rczBookingRequest({offerId: fresh.offerId, partnerReference, expectedTotal: snapshot.partner_cents / 100,
    driver: {name: booking.main_driver_name, email: booking.client_email, phone: booking.client_phone, age: mainAge},
    extras: accepted.extras, reservationCode: booking.reservation_code,
    language: accepted.lang ?? 'en', flightNumber: booking.flight_number ?? null,
    additionalDriver: second});
  // TEST bookings never carry a real customer's contact details.
  if (environment.name === 'test' && !/@example\.invalid$/i.test(request.driver.email)) throw Error('RCZ_TEST_DRIVER_REQUIRED');
  return {provider: environment.provider, environment: environment.name, ride24_booking_id: booking.id,
    ride24_client_id: booking.client_id ?? null, group: accepted.group, query: accepted.query,
    driver_age: mainAge, request};
}

const DEFINITIVE = new Set(['sold_out', 'price_changed', 'driver_too_young', 'booking_refused', 'rental_too_short',
  'rental_too_long', 'pickup_in_past', 'location_not_offered', 'unknown_extra']);

// Create (or recover) the supplier booking. Always the same partnerReference:
// the supplier returns the first booking for a reference it has seen, even
// when the offerId has since expired (verified with the TEST key).
export async function createRcz(api, prepared, env) {
  const expected = {...prepared.request, environment: prepared.environment, query: prepared.query};
  const book = async request => rczReceipt((await api.createBooking(request)).data, expected);
  try {
    return await book(prepared.request);
  } catch (error) {
    if (!(error instanceof RczError)) throw error;
    if (error.status === 409 && error.code === 'offer_expired') {
      // The accepted price still has to hold exactly; never a higher total.
      const accepted = {group: prepared.group, query: prepared.query, extras: prepared.request.extras, driverAge: prepared.driver_age};
      let fresh;
      try { fresh = await rczFreshQuote(api, accepted, prepared.environment, env); }
      catch (e) { if (e instanceof Error && e.message === 'RCZ_PROVIDER_UNAVAILABLE') return rejected('sold_out'); throw e; }
      if (fresh.priced.totalCents !== cents(prepared.request.expectedTotal)) return rejected('price_changed');
      try { return await book({...prepared.request, offerId: fresh.offerId}); }
      catch (again) { if (again instanceof RczError && again.status < 500 && DEFINITIVE.has(again.code)) return rejected(again.code); throw again; }
    }
    if (error.status >= 400 && error.status < 500 && DEFINITIVE.has(error.code)) return rejected(error.code);
    throw error;
  }
}
function rejected(reason) { return {status: 'rejected', definitive_rejection: true, supplier_reason: reason}; }

export async function readRcz(api, reference, prepared) {
  const expected = {...prepared.request, environment: prepared.environment, query: prepared.query};
  return rczReceipt((await api.booking(reference)).data, expected);
}

// Cancellation by Ride24 (customer request or admin). Verifies the booking
// belongs to this environment's reference before cancelling.
export async function cancelRcz(api, environment, reference) {
  const current = (await api.booking(reference)).data;
  if (current?.bookingNumber !== reference || !String(current.partnerReference ?? '').startsWith(environment.referencePrefix))
    throw Error('RCZ_REFERENCE_MISMATCH');
  if (current.status === 'cancelled') return {reference, status: 'cancelled', already: true};
  if (current.canCancel !== true) throw Error('RCZ_CANCELLATION_NOT_ALLOWED');
  try {
    const row = (await api.cancel(reference)).data;
    return {reference: row.bookingNumber, status: row.status};
  } catch (error) {
    if (error instanceof RczError && error.code === 'cancellation_not_allowed') throw Error('RCZ_CANCELLATION_NOT_ALLOWED');
    throw error;
  }
}

export {assertRczPreparedEnvironment};
