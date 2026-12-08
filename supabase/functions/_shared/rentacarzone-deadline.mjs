// Rent a Car Zone only: optional deadline for a paid booking the supplier
// leaves "pending". Modelled on the Arvent/KayFleet approval deadline in
// api-payment-flow.mjs, without changing it.
//
// OFF unless configured:
//  * RENTACARZONE_PENDING_DEADLINE_HOURS   1..72 (unset/invalid = no deadline),
//  * RENTACARZONE_PENDING_PICKUP_MARGIN_HOURS  0..48, default 2 (never later than
//    this many hours before pick-up),
//  * outside a local/test deployment additionally
//    RENTACARZONE_PENDING_DEADLINE_APPROVED=true (owner approval after the
//    partner has answered).
//
// Safety rules:
//  * a status read that fails never leads to a cancellation;
//  * the cancellation is CLAIMED with a compare-and-set (provider_pending ->
//    unknown/RCZ_TIMEOUT_CANCELLING), so no parallel run can confirm while
//    this one cancels, and only one run cancels;
//  * a confirmation seen before the supplier shows "cancelled" wins
//    (voucher, no refund), also while the cancellation is in progress;
//  * a Stripe refund starts only after GET /bookings shows the booking
//    cancelled with exactly this Ride24 reference;
//  * anything unexpected goes to manual review (no cancellation, no refund).
import {rczTestDeployment} from './rentacarzone-environment.mjs';

export const RCZ_DEADLINE_PROVIDERS = Object.freeze(['rentacarzone_test', 'rentacarzone_live']);
export const RCZ_TIMEOUT_STATES = Object.freeze(['RCZ_TIMEOUT_CANCELLING', 'RCZ_TIMEOUT_CANCEL_UNCONFIRMED']);
const HOUR = 3600000;

export function rczPendingConfig(env) {
  const raw = String(env('RENTACARZONE_PENDING_DEADLINE_HOURS') ?? '').trim();
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(raw)) return null;
  const hours = Number(raw);
  if (!(hours >= 1 && hours <= 72)) return null;
  const marginRaw = String(env('RENTACARZONE_PENDING_PICKUP_MARGIN_HOURS') ?? '').trim();
  const margin = marginRaw === '' ? 2 : (/^\d{1,2}(\.\d{1,2})?$/.test(marginRaw) ? Number(marginRaw) : NaN);
  if (!(margin >= 0 && margin <= 48)) return null;
  if (!rczTestDeployment(env) && env('RENTACARZONE_PENDING_DEADLINE_APPROVED') !== 'true') return null;
  return {hours, marginHours: margin};
}

// Pick-up time from the prepared request ("YYYY-MM-DDTHH:mm", local North Cyprus
// time). Read as UTC+3: the earlier of the island's two offsets, so the deadline
// is never later than intended.
export function rczPickupMs(prepared) {
  const at = String(prepared?.query?.pickupAt ?? prepared?.request?.pickupAt ?? '');
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(at) ? Date.parse(at + ':00+03:00') : NaN;
}

export function rczPendingDeadline(w, config) {
  if (!config || !RCZ_DEADLINE_PROVIDERS.includes(w?.prepared_quote?.provider)) return null;
  const paid = Date.parse(w.paid_at);
  if (!Number.isFinite(paid)) return null;
  let deadline = paid + config.hours * HOUR;
  const pickup = rczPickupMs(w.prepared_quote);
  if (Number.isFinite(pickup)) deadline = Math.min(deadline, pickup - config.marginHours * HOUR);
  return deadline;
}

const sameReference = (result, w) => (result?.booking_reference ?? result?.reference) === w.provider_reference;

// Returns a workflow result when it handled the run, or null to let the
// normal flow continue. helpers: {move, acceptResult} from advanceApiPayment;
// ops: {status(w), cancel(w)} (cancel = supplier cancellation, idempotent).
export async function advanceRczPendingTimeout({w, config, now = Date.now(), ops, helpers}) {
  if (!RCZ_DEADLINE_PROVIDERS.includes(w?.prepared_quote?.provider) || !w.provider_reference) return null;
  const {move, acceptResult} = helpers;
  // Manual reconciliation is held (like ARVENT_RECONCILIATION_REQUIRED): never
  // read back into provider_pending, so it can never be cancelled again automatically.
  if (w.state === 'unknown' && w.last_error === 'RCZ_RECONCILIATION_REQUIRED') return {state: 'unknown', manual_review: true};
  const inProgress = w.state === 'unknown' && RCZ_TIMEOUT_STATES.includes(w.last_error);
  if (!inProgress) {
    if (w.state !== 'provider_pending') return null;
    const deadline = rczPendingDeadline(w, config);
    if (deadline === null || now < deadline) return null;
    // Deadline passed: read once more. A confirmation at the deadline still confirms.
    const current = await ops.status(w).catch(() => null);
    if (!current) return {state: 'provider_pending', retry: true};
    if (current.needs_manual_review === true || !sameReference(current, w)) {
      await move('provider_pending', 'unknown', {last_error: 'RCZ_RECONCILIATION_REQUIRED'});
      return {state: 'unknown'};
    }
    if (current.status === 'confirmed' || (current.status === 'rejected' && current.definitive_rejection === true))
      return await acceptResult(current, 'provider_pending');
    if (current.status !== 'pending') {
      await move('provider_pending', 'unknown', {last_error: 'RCZ_RECONCILIATION_REQUIRED'});
      return {state: 'unknown'};
    }
    w = await move('provider_pending', 'unknown', {last_error: 'RCZ_TIMEOUT_CANCELLING'});
    if (!w) return {skipped: true};
  }
  // Claimed. Read first: a confirmation during the cancellation wins, and an
  // earlier successful cancellation is never sent again.
  const before = await ops.status(w).catch(() => null);
  if (before && (before.needs_manual_review === true || !sameReference(before, w))) {
    await move('unknown', 'unknown', {last_error: 'RCZ_RECONCILIATION_REQUIRED'});
    return {state: 'unknown'};
  }
  if (before?.status === 'confirmed') return await acceptResult(before, 'unknown');
  if (before?.status === 'rejected' && before.definitive_rejection === true) {
    await move('unknown', 'refund_pending', {last_error: 'RCZ_CONFIRMATION_TIMEOUT', provider_response: before});
    return {state: 'refund_pending'};
  }
  if (before?.status === 'pending') {
    const cancelled = await ops.cancel(w).catch(error => ({error: error instanceof Error ? error.message : 'error'}));
    if (cancelled?.error === 'RCZ_CANCELLATION_NOT_ALLOWED') {
      // The supplier no longer allows a cancellation: never refund on our own.
      await move('unknown', 'unknown', {last_error: 'RCZ_RECONCILIATION_REQUIRED'});
      return {state: 'unknown'};
    }
    // Refund only on the supplier's own read-back, never on the cancel answer alone.
    const after = await ops.status(w).catch(() => null);
    if (after?.status === 'rejected' && after.definitive_rejection === true && sameReference(after, w) && after.needs_manual_review !== true) {
      await move('unknown', 'refund_pending', {last_error: 'RCZ_CONFIRMATION_TIMEOUT', provider_response: after});
      return {state: 'refund_pending'};
    }
    if (after?.status === 'confirmed' && sameReference(after, w) && after.needs_manual_review !== true)
      return await acceptResult(after, 'unknown');
  }
  if (w.last_error !== 'RCZ_TIMEOUT_CANCEL_UNCONFIRMED')
    await move('unknown', 'unknown', {last_error: 'RCZ_TIMEOUT_CANCEL_UNCONFIRMED'});
  return {state: 'unknown'};
}
