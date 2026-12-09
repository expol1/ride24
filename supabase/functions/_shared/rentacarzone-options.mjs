// Rent a Car Zone booking options: fresh search + POST /quote for the chosen
// group, free extras and driver age. The customer must accept the returned
// total (fingerprint); a changed price is reported, never hidden.
import {apiPriceTotals, assertApiQuoteContext, assertApiPricingCompatible} from './api-quote-contract.mjs';
import {BookingOptionsError, priceFingerprint} from './booking-options.mjs';
import {arventOptionsSnapshot} from './arvent-extras-pricing.mjs';
import {rczFreshQuote} from './rentacarzone-fulfillment.mjs';
import {RCZ_AGREED_TERMS, RCZ_INSURANCE_TEXT, RCZ_SELLABLE_EXTRAS, RCZ_UNCONFIRMED_ONLY, rczLocalTime, rczComplianceIssues} from './rentacarzone-catalog.mjs';
import {RczError} from './rentacarzone-client.mjs';

const invalid = () => new BookingOptionsError('QUOTE_CHANGED', 'Oferta uległa zmianie. Sprawdź aktualną cenę.',
  'The offer has changed. Please review the current price.', 409);
const unavailable = () => new BookingOptionsError('RCZ_OFFER_UNAVAILABLE', 'Ten samochód nie jest już dostępny. Wyszukaj ponownie.',
  'This car is no longer available. Please search again.', 409);

export async function rentacarzoneOptions({admin, user, car, body, ages, api, exchangeRate, environment = 'test', env}) {
  await assertApiPricingCompatible(admin, car.partner_id);
  const {data: q, error} = await admin.from('api_quotes').select('*').eq('id', body.api_quote_id)
    .eq('partner_id', car.partner_id).eq('car_class_id', car.id).maybeSingle();
  if (error || !q || q.booking_id || q.used_at || q.raw_response?.ride24_options || q.currency !== 'EUR' ||
    !(Date.parse(q.expires_at) > Date.now()) || q.start_date !== body.start_date || q.end_date !== body.end_date ||
    Number(q.partner_discount_percent) !== 0) throw invalid();
  const original = q.raw_response?.provider_quote_data;
  if (original?.provider !== 'rentacarzone' || original.environment !== environment || original.group !== q.external_group_id)
    throw invalid();
  assertApiQuoteContext(q.raw_response, body);
  const query = {...original.query, pickupAt: rczLocalTime(q.start_date, body.pickup_time), returnAt: rczLocalTime(q.end_date, body.return_time)};
  if (query.pickupLocation !== q.pickup_location_external_id || query.returnLocation !== q.dropoff_location_external_id) throw invalid();
  const selections = body.extras ?? [];
  if (!Array.isArray(selections) || selections.length > Object.keys(RCZ_SELLABLE_EXTRAS).length) throw invalid();
  // The second driver is free (agreed): it is not an extra and never changes
  // the price. It is chosen from the customer's saved drivers (create-booking-request);
  // only saved ages are sent to the partner, never a date of birth.
  const extras = selections.map(x => ({code: x?.id, quantity: x?.quantity}));
  if (new Set(extras.map(x => x.code)).size !== extras.length ||
      extras.some(x => !Object.hasOwn(RCZ_SELLABLE_EXTRAS, x.code) || !Number.isInteger(x.quantity) || x.quantity < 1 || x.quantity > 3))
    throw invalid();
  const driverAge = Number.isInteger(ages?.[0]) ? ages[0] : undefined;
  let fresh;
  try {
    fresh = await rczFreshQuote(api, {group: q.external_group_id, query, extras, driverAge}, environment, env);
  } catch (e) {
    if (e instanceof Error && e.message === 'RCZ_PROVIDER_UNAVAILABLE') throw unavailable();
    if (e instanceof RczError && ['sold_out', 'offer_expired'].includes(e.code)) throw unavailable();
    if (e instanceof RczError && e.code === 'driver_too_young')
      throw new BookingOptionsError('DRIVER_AGE_NOT_ALLOWED', 'Minimalny wiek kierowcy to 25 lat.', 'The minimum driver age is 25.', 400);
    throw e;
  }
  const {quote, priced} = fresh;
  // A quote that does not confirm the agreed deposit/CDW cannot be sold,
  // unless the TEST-only tolerance already let the search result through.
  if (rczComplianceIssues({...quote, insurance: fresh.group.provider_quote_data.insurance,
      mileageLimitKmPerDay: fresh.group.provider_quote_data.mileage_limit_km_per_day,
      minDriverAge: fresh.group.provider_quote_data.min_driver_age,
      includedExtras: quote.includedExtras ?? fresh.group.provider_quote_data.included_extras}).some(i => !RCZ_UNCONFIRMED_ONLY.has(i)))
    throw unavailable();
  const catalog = fresh.catalogue;
  const [loyalty, rate] = await Promise.all([admin.rpc('calculate_loyalty_discount', {p_user_id: user.id}), exchangeRate('EUR', true)]);
  if (loyalty.error) throw invalid();
  const days = quote.days;
  const totals = apiPriceTotals({public_price: quote.rental / days, price_is_total: true, public_price_total: quote.rental},
    days, 0, Number(q.platform_margin_percent));
  let snapshot = arventOptionsSnapshot({rentalCents: priced.rentalCents, ride24FeeCents: Math.round(totals.commissionTotal * 100),
    days, extraQuote: {items: priced.items, total_cents: priced.totalCents - priced.rentalCents},
    loyaltyPercent: Number(Array.isArray(loyalty.data) ? loyalty.data[0] : loyalty.data), nbpRate: rate});
  for (const item of snapshot.items.filter(i => i.kind === 'extra' && Object.hasOwn(RCZ_SELLABLE_EXTRAS, i.code)))
    [item.name_pl, item.name_en] = RCZ_SELLABLE_EXTRAS[item.code];
  // Free choices the supplier quote does not list as priced lines are still shown
  // on the customer's breakdown at 0.00 (only when chosen); totals do not change.
  for (const x of extras) if (!snapshot.items.some(i => i.code === x.code)) {
    const [name_pl, name_en] = RCZ_SELLABLE_EXTRAS[x.code];
    snapshot.items.push({kind: 'extra', id: x.code, code: x.code, name_pl, name_en, quantity: x.quantity, days: 1,
      billing: 'rental', partner_cents: 0, customer_cents: 0});
  }
  if (body.additional_driver_id) snapshot.items.push({kind: 'additional_driver', id: 'rcz:additional_driver',
    code: 'rcz:additional_driver', name_pl: 'Dodatkowy kierowca', name_en: 'Additional driver', quantity: 1, days: 1,
    billing: 'rental', partner_cents: 0, customer_cents: 0});
  const previousCents = Math.round(Number(q.partner_net_total) * 100);
  const priceChanged = quote.priceChanged === true || priced.rentalCents !== previousCents;
  const binding = {user_id: user.id, driver_id: body.driver_id || null, additional_driver_id: body.additional_driver_id || null,
    ages, selections};
  const fingerprint = await priceFingerprint(snapshot, binding);
  const {id, created_at, used_at, booking_id, ...originalRow} = q;
  const {data: saved, error: saveError} = await admin.from('api_quotes').insert({...originalRow,
    partner_net_total: priced.totalCents / 100, commission_total: snapshot.commission_cents / 100,
    final_total: snapshot.gross_cents / 100, public_price_per_day: quote.rental / days,
    external_quote_reference: fresh.offerId.slice(0, 500),
    raw_response: {...q.raw_response, ride24_options: {binding, snapshot, fingerprint},
      rentacarzone: {environment, group: q.external_group_id, query, extras, driverAge: driverAge ?? null,
        lang: body.lang === 'pl' ? 'pl' : 'en', quote_total: quote.total, terms_confirmed: original.terms_confirmed === true}}})
    .select('id').single();
  if (saveError || !saved?.id) throw invalid();
  return {enabled: true, api_quote_id: saved.id, fingerprint, catalog,
    rentacarzone: {birth_date_required: false, price_changed: priceChanged,
      additional_driver: {allowed: true, price_cents: 0, min_age: RCZ_AGREED_TERMS.minDriverAge, birth_date_required: false,
        free: RCZ_AGREED_TERMS.additionalDriverFree},
      previous_partner_cents: priceChanged ? previousCents : null,
      insurance: original.terms_confirmed === true ? RCZ_INSURANCE_TEXT : null,
      pay_at_pickup: true, deposit: quote.deposit ?? null},
    pricing: {...snapshot, pickup_payment_cents: snapshot.partner_cents}};
}
