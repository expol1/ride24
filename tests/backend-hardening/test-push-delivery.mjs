// Pure push delivery rules: freshness, TTL, sandbox isolation, dedup keys,
// deep links, FCM error classification. No network, no database.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as p from '../../supabase/functions/_shared/push-delivery.mjs';

const NOW = Date.parse('2026-12-02T12:00:00Z');
const B = '30000000-0000-4000-8000-000000000001';
const C = '10000000-0000-4000-8000-000000000001';
const P = '20000000-0000-4000-8000-000000000001';
const iso = (minutes) => new Date(NOW + minutes * 60_000).toISOString();

test('TTL is bounded by the deadline and never uses the FCM 28-day default', () => {
  assert.equal(p.ttlSeconds({ now: NOW }), p.INFO_TTL_SECONDS);
  assert.equal(p.ttlSeconds({ now: NOW, deadlineMs: NOW + 30 * 60_000, cap: p.MAX_TTL_SECONDS }), 1800);
  assert.equal(p.ttlSeconds({ now: NOW, deadlineMs: NOW + 5 * 86400_000, cap: p.MAX_TTL_SECONDS }), 86400);
  assert.equal(p.ttlSeconds({ now: NOW, deadlineMs: NOW - 1000 }), 0);
  assert.equal(p.ttlSeconds({ now: NOW, deadlineMs: NOW + 20_000 }), 20, 'never extends past a near deadline');
  assert.ok(p.ttlSeconds({ now: NOW, cap: 10 * 86400 }) <= 86400);
  assert.equal(p.earliestDeadline(iso(30), null, 'garbage', iso(10)), NOW + 10 * 60_000);
});

test('client payment_required: only while awaiting payment, before the deadline, for the owner', () => {
  const b = { client_id: C, status: 'awaiting_payment', payment_deadline: iso(45), expires_at: iso(90), reservation_code: 'R24-AAAA' };
  const ok = p.clientFreshness('payment_required', b, { clientId: C, now: NOW });
  assert.deepEqual(ok, { ok: true, ttl: 2700 });
  assert.equal(p.clientFreshness('payment_required', { ...b, status: 'accepted' }, { clientId: C, now: NOW }).ok, true);
  for (const status of ['paid', 'cancelled', 'payment_expired', 'expired', 'pending'])
    assert.equal(p.clientFreshness('payment_required', { ...b, status }, { clientId: C, now: NOW }).reason, 'STALE_STATUS');
  assert.equal(p.clientFreshness('payment_required', { ...b, payment_deadline: iso(-1) }, { clientId: C, now: NOW }).reason, 'PAYMENT_DEADLINE_PASSED');
  assert.equal(p.clientFreshness('payment_required', { ...b, payment_deadline: null, expires_at: iso(-5) }, { clientId: C, now: NOW }).reason, 'PAYMENT_DEADLINE_PASSED');
  assert.equal(p.clientFreshness('payment_required', b, { clientId: 'someone-else', now: NOW }).reason, 'CLIENT_MISMATCH');
});

test('client terminal types re-check their status', () => {
  const base = { client_id: C, reservation_code: 'R24-AAAA' };
  assert.equal(p.clientFreshness('booking_rejected', { ...base, status: 'rejected' }, { clientId: C, now: NOW }).ok, true);
  assert.equal(p.clientFreshness('booking_rejected', { ...base, status: 'awaiting_payment' }, { clientId: C, now: NOW }).reason, 'STALE_STATUS');
  assert.equal(p.clientFreshness('booking_confirmed', { ...base, status: 'paid' }, { clientId: C, now: NOW }).ok, true);
  assert.equal(p.clientFreshness('booking_confirmed', { ...base, status: 'paid', cancelled_at: iso(-1) }, { clientId: C, now: NOW }).reason, 'STALE_STATUS');
  assert.equal(p.clientFreshness('booking_cancelled', { ...base, status: 'cancelled' }, { clientId: C, now: NOW }).ok, true);
  assert.equal(p.clientFreshness('unknown', { ...base, status: 'paid' }, { clientId: C }).reason, 'TYPE');
  assert.equal(p.clientFreshness('booking_rejected', null, { clientId: C }).reason, 'BOOKING_NOT_FOUND');
});

test('partner new_booking: only pending, only for the notified partner, before the response deadline', () => {
  const b = { partner_id: P, status: 'pending', partner_response_deadline: iso(20), reservation_code: 'R24-BBBB' };
  assert.deepEqual(p.partnerFreshness('new_booking', b, { partnerId: P, now: NOW }), { ok: true, ttl: 1200 });
  assert.equal(p.partnerFreshness('new_booking', b, { partnerId: 'other', now: NOW }).reason, 'PARTNER_MISMATCH');
  assert.equal(p.partnerFreshness('new_booking', { ...b, status: 'accepted' }, { partnerId: P, now: NOW }).reason, 'STALE_STATUS');
  assert.equal(p.partnerFreshness('new_booking', { ...b, partner_response_deadline: iso(-1) }, { partnerId: P, now: NOW }).reason, 'RESPONSE_DEADLINE_PASSED');
  assert.equal(p.partnerFreshness('paid', { ...b, status: 'paid' }, { partnerId: P, now: NOW }).ok, true);
  assert.equal(p.partnerFreshness('cancelled', { ...b, status: 'paid' }, { partnerId: P, now: NOW }).reason, 'STALE_STATUS');
  assert.equal(p.partnerFreshness('bogus', b, { partnerId: P }).reason, 'TYPE');
});

test('sandbox / certification bookings never notify', () => {
  assert.equal(p.isSandboxBooking({ reservation_code: 'R24-SBX-CERT200-confirm' }), true);
  assert.equal(p.isSandboxBooking({ reservation_code: 'R24-1A2B3C', client_email: 'driver@example.invalid' }), true);
  assert.equal(p.isSandboxBooking({ reservation_code: 'R24-1A2B3C' }, { prepared_quote: { environment: 'sandbox' } }), true);
  assert.equal(p.isSandboxBooking({ reservation_code: 'R24-1A2B3C' }, { prepared_quote: { provider_quote_data: { environment: 'sandbox' } } }), true);
  assert.equal(p.isSandboxBooking({ reservation_code: 'R24-1A2B3C', client_email: 'jan@gmail.com' }, { prepared_quote: { environment: 'live' } }), false);
  assert.equal(p.clientFreshness('booking_rejected', { client_id: C, status: 'rejected', reservation_code: 'R24-SBX-1' }, { clientId: C }).reason, 'SANDBOX');
  assert.equal(p.partnerFreshness('new_booking', { partner_id: P, status: 'pending', client_email: 'a@example.invalid' }, { partnerId: P }).reason, 'SANDBOX');
});

test('optional partner types are opt-in; new_booking always enabled', () => {
  assert.equal(p.partnerTypeEnabled('new_booking', ''), true);
  assert.equal(p.partnerTypeEnabled('paid', ''), false);
  assert.equal(p.partnerTypeEnabled('paid', 'paid, cancelled'), true);
  assert.equal(p.partnerTypeEnabled('expired', 'paid,cancelled'), false);
  assert.equal(p.partnerTypeEnabled('payment_expired', 'ALL'), true);
});

test('dedup identifiers and deep links are stable and bounded', () => {
  assert.equal(p.collapseKey('payment_required', B), `payment_required:${B}`);
  assert.ok(p.collapseKey('x'.repeat(80), B).length <= 64);
  assert.equal(p.notificationTag('booking_cancelled', B), `r24-booking_cancelled-${B}`.slice(0, 64));
  assert.deepEqual(p.deepLinkData('client', B), { screen: 'booking_details', deep_link: `ride24://client/bookings/${B}`, web_url: 'https://ride24.pl/klient.html' });
  assert.deepEqual(p.deepLinkData('partner', B), { screen: 'partner_booking_details', deep_link: `ride24://partner/bookings/${B}` });
  assert.equal(p.deepLinkData('client', 'not-a-uuid"><script>').deep_link, 'ride24://client/bookings');
});

test('FCM errors: dead tokens removed, config errors never delete tokens, transient errors retried', () => {
  const unreg = p.classifyFcmError(404, { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } });
  assert.deepEqual(unreg, { code: 'UNREGISTERED', invalidToken: true, retryable: false, uncertain: false });
  const badToken = p.classifyFcmError(400, { error: { status: 'INVALID_ARGUMENT', message: 'The registration token is not a valid FCM registration token', details: [{ errorCode: 'INVALID_ARGUMENT' }] } });
  assert.equal(badToken.invalidToken, true);
  const badPayload = p.classifyFcmError(400, { error: { status: 'INVALID_ARGUMENT', message: 'Invalid value at message.android.ttl', details: [{ errorCode: 'INVALID_ARGUMENT' }] } });
  assert.equal(badPayload.invalidToken, false, 'a payload bug must not wipe the device table');
  const sender = p.classifyFcmError(403, { error: { details: [{ errorCode: 'SENDER_ID_MISMATCH' }] } });
  assert.equal(sender.invalidToken, false);
  assert.equal(p.classifyFcmError(503, { error: { status: 'UNAVAILABLE' } }).retryable, true);
  assert.equal(p.classifyFcmError(429, null).retryable, true);
  assert.equal(p.classifyFcmError(500, null).code, 'HTTP_500');
});

test('ambiguous FCM outcomes are never resent; only "not accepted" (429/503) is retried', () => {
  for (const [status, body] of [[429, { error: { status: 'RESOURCE_EXHAUSTED', details: [{ errorCode: 'QUOTA_EXCEEDED' }] } }], [503, { error: { status: 'UNAVAILABLE' } }]]) {
    const c = p.classifyFcmError(status, body);
    assert.equal(c.retryable, true, `${status} retryable`); assert.equal(c.uncertain, false);
  }
  for (const status of [500, 502, 504]) {
    const c = p.classifyFcmError(status, status === 500 ? { error: { status: 'INTERNAL' } } : null);
    assert.equal(c.retryable, false, `${status} must not be retried`); assert.equal(c.uncertain, true);
  }
  for (const status of [400, 401, 403]) assert.equal(p.classifyFcmError(status, null).uncertain, false);
  const timeout = Object.assign(new Error('t'), { name: 'TimeoutError' });
  assert.deepEqual(p.classifySendException(timeout), { code: 'TIMEOUT', invalidToken: false, retryable: false, uncertain: true });
  assert.equal(p.classifySendException(new TypeError('connection reset')).code, 'NETWORK_ERROR');
  assert.equal(p.deliveryStatus({ devices: 2, sent: 1, failed: 1, uncertain: 1 }), 'uncertain');
  assert.equal(p.deliveryStatus({ devices: 1, sent: 0, failed: 1, uncertain: 1 }), 'uncertain');
  assert.equal(p.deliveryStatus({ devices: 1, sent: 0, failed: 1, uncertain: 0 }), 'failed');
  assert.ok(p.FCM_REQUEST_TIMEOUT_MS > 0 && p.FCM_REQUEST_TIMEOUT_MS <= 15_000, 'below the pg_net timeout');
});

test('delivery status and token de-duplication', () => {
  assert.equal(p.deliveryStatus({ devices: 0, sent: 0, failed: 0 }), 'no_devices');
  assert.equal(p.deliveryStatus({ devices: 2, sent: 2, failed: 0 }), 'sent');
  assert.equal(p.deliveryStatus({ devices: 2, sent: 1, failed: 1 }), 'partial');
  assert.equal(p.deliveryStatus({ devices: 2, sent: 0, failed: 2 }), 'failed');
  assert.deepEqual(p.uniqueTokens([{ fcm_token: ' a ' }, { fcm_token: 'a' }, { fcm_token: '' }, { fcm_token: null }, { fcm_token: 'b' }]).map((d) => d.fcm_token), ['a', 'b']);
});

// ---- 2026-12-02 (2): scoped booking_confirmed, test partner path ----
const FAST = '776e8e67-0d41-4349-801c-f48fecfdc1d5';
const paidLocal = { id: B, client_id: C, partner_id: P, status: 'paid', provider_type: 'local', reservation_code: 'R24-ABC' };
const localPartner = { id: P, provider_type: 'local', api_enabled: false };
const apiPartner = { id: P, provider_type: 'api', api_enabled: true };
const apiBooking = { ...paidLocal, provider_type: 'api', api_status: 'confirmed', api_booking_reference: 'REF' };
const wf = { state: 'confirmed', paid_at: '2026-12-01', provider_reference: 'REF', prepared_quote: { provider: 'caravel' } };

test('confirmed scope: default FAST only, "all", explicit partner list', () => {
  assert.equal(p.confirmedScopeAllows(FAST, '', FAST), true);
  assert.equal(p.confirmedScopeAllows(P, '', FAST), false);
  assert.equal(p.confirmedScopeAllows(P, 'all', FAST), true);
  assert.equal(p.confirmedScopeAllows(P, ` ${P.toUpperCase()} , x`, FAST), true);
  assert.equal(p.confirmedScopeAllows('', 'x', FAST), false);
});

test('confirmationEligible: local and API rules, Premtimi-like draft partner, sandbox, voucher', () => {
  const ok = (x) => assert.deepEqual(x, { ok: true });
  const no = (x, reason) => assert.deepEqual(x, { ok: false, reason });
  ok(p.confirmationEligible({ booking: paidLocal, partner: localPartner, clientId: C, voucherReady: true }));
  no(p.confirmationEligible({ booking: paidLocal, partner: localPartner, clientId: C, voucherReady: false }), 'VOUCHER_NOT_READY');
  no(p.confirmationEligible({ booking: paidLocal, partner: localPartner, clientId: 'other', voucherReady: true }), 'CLIENT_MISMATCH');
  for (const b of [{ status: 'accepted' }, { cancelled_at: 'x' }, { manual_review: true }]) {
    no(p.confirmationEligible({ booking: { ...paidLocal, ...b }, partner: localPartner, clientId: C, voucherReady: true }), 'BOOKING_NOT_CONFIRMED');
  }
  no(p.confirmationEligible({ booking: paidLocal, partner: null, clientId: C, voucherReady: true }), 'PARTNER_NOT_FOUND');
  ok(p.confirmationEligible({ booking: apiBooking, workflow: wf, partner: apiPartner, clientId: C, voucherReady: true }));
  no(p.confirmationEligible({ booking: apiBooking, workflow: wf, partner: { ...apiPartner, api_enabled: false }, clientId: C, voucherReady: true }), 'PARTNER_NOT_ACTIVE');
  for (const w of [null, { ...wf, state: 'provider_pending' }, { ...wf, paid_at: null }, { ...wf, provider_reference: 'X' }]) {
    no(p.confirmationEligible({ booking: apiBooking, workflow: w, partner: apiPartner, clientId: C, voucherReady: true }), 'WORKFLOW_NOT_CONFIRMED');
  }
  no(p.confirmationEligible({ booking: { ...apiBooking, api_status: 'pending' }, workflow: wf, partner: apiPartner, clientId: C, voucherReady: true }), 'WORKFLOW_NOT_CONFIRMED');
  const sbx = { ...paidLocal, reservation_code: 'R24-SBX-1' };
  no(p.confirmationEligible({ booking: sbx, partner: localPartner, clientId: C, voucherReady: true }), 'SANDBOX');
  ok(p.confirmationEligible({ booking: sbx, partner: localPartner, clientId: C, voucherReady: true, testAllowlist: `partner:${P},client:${C}` }));
});

test('test allowlist: sandbox exception only for listed partner (+ client for client pushes); default blocks', () => {
  const sbx = { client_id: C, partner_id: P, status: 'rejected', reservation_code: 'R24-SBX-T' };
  assert.equal(p.testBookingAllowed(sbx, '', 'client'), false);
  assert.equal(p.testBookingAllowed(sbx, `partner:${P}`, 'client'), false);
  assert.equal(p.testBookingAllowed(sbx, `partner:${P}`, 'partner'), true);
  assert.equal(p.testBookingAllowed(sbx, `client:${C}`, 'client'), false);
  assert.equal(p.testBookingAllowed(sbx, `partner:${P},client:${C}`, 'client'), true);
  assert.equal(p.testBookingAllowed(sbx, `partner:not-a-uuid,client:${C}`, 'client'), false);
  assert.equal(p.clientFreshness('booking_rejected', sbx, { clientId: C, now: NOW }).reason, 'SANDBOX');
  assert.equal(p.clientFreshness('booking_rejected', sbx, { clientId: C, now: NOW, testAllowlist: `partner:${P},client:${C}` }).ok, true);
  const pending = { ...sbx, status: 'pending', partner_response_deadline: iso(30) };
  assert.equal(p.partnerFreshness('new_booking', pending, { partnerId: P, now: NOW }).reason, 'SANDBOX');
  assert.equal(p.partnerFreshness('new_booking', pending, { partnerId: P, now: NOW, testAllowlist: `partner:${P}` }).ok, true);
});

test('partner status types: global setting unchanged, test partners only when listed', () => {
  assert.equal(p.partnerTypeEnabled('new_booking', ''), true);
  assert.equal(p.partnerTypeEnabled('paid', ''), false);
  assert.equal(p.partnerTypeEnabled('paid', 'paid'), true);
  assert.equal(p.partnerTypeEnabled('paid', '', { partnerId: P, testPartnerIds: P }), true);
  assert.equal(p.partnerTypeEnabled('paid', '', { partnerId: P, testPartnerIds: '' }), false);
  assert.equal(p.partnerTypeEnabled('paid', '', { partnerId: C, testPartnerIds: P }), false);
  assert.equal(p.partnerTypeEnabled('bogus', '', { partnerId: P, testPartnerIds: P }), false);
});

test('partner reminder types: enabled, pending only, deadline-bound TTL', () => {
  assert.equal(p.partnerTypeEnabled('response_reminder_2h', ''), true);
  assert.equal(p.partnerTypeEnabled('response_reminder_30m', ''), true);
  assert.equal(p.partnerTypeEnabled('paid', ''), false, 'status types stay opt-in');
  const b = { partner_id: P, status: 'pending', reservation_code: 'R24-X', partner_response_deadline: iso(100) };
  const ok = p.partnerFreshness('response_reminder_2h', b, { partnerId: P, now: NOW });
  assert.equal(ok.ok, true); assert.ok(ok.ttl > 0 && ok.ttl <= 100 * 60);
  assert.equal(p.partnerFreshness('response_reminder_30m', { ...b, status: 'awaiting_payment' }, { partnerId: P, now: NOW }).reason, 'STALE_STATUS');
  assert.equal(p.partnerFreshness('response_reminder_30m', { ...b, partner_response_deadline: iso(-1) }, { partnerId: P, now: NOW }).reason, 'RESPONSE_DEADLINE_PASSED');
  assert.equal(p.partnerFreshness('response_reminder_2h', { ...b, partner_id: C }, { partnerId: P, now: NOW }).reason, 'PARTNER_MISMATCH');
});

test('partner reminder scope and 2 h stage cut-off (checked at every delivery)', () => {
  assert.equal(p.reminderScopeAllows(P, 'all'), true);
  assert.equal(p.reminderScopeAllows(P, ` ${P.toUpperCase()} `), true);
  assert.equal(p.reminderScopeAllows(P, `${C}`), false);
  for (const v of ['off', '', null, undefined]) assert.equal(p.reminderScopeAllows(P, v), false, String(v));
  const b = { partner_id: P, status: 'pending', reservation_code: 'R24-X' };
  const two = p.partnerFreshness('response_reminder_2h', { ...b, partner_response_deadline: iso(100) }, { partnerId: P, now: NOW });
  assert.equal(two.ok, true); assert.ok(two.ttl <= 70 * 60, 'TTL ends when the 30 min stage starts');
  assert.equal(p.partnerFreshness('response_reminder_2h', { ...b, partner_response_deadline: iso(25) }, { partnerId: P, now: NOW }).reason, 'REMINDER_STAGE_PASSED');
  assert.equal(p.partnerFreshness('response_reminder_30m', { ...b, partner_response_deadline: iso(25) }, { partnerId: P, now: NOW }).ok, true);
});
