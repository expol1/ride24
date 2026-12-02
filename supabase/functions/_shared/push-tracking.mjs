// Delivery ledger access for client-push / partner-push (public.push_deliveries
// through the service-role RPCs ride24_push_claim / ride24_push_finish).
//
// Fail-open on ledger errors: if the ledger is unavailable the push is still
// attempted (a missed booking notice is worse than a rare duplicate, and the
// on-device collapse key/tag still merges duplicates). Every such case is
// logged as "push-ledger".

/**
 * @param {any} admin
 * @param {{dedupKey: string, audience: "client" | "partner", notificationId?: string | null, bookingId?: string | null, type: string}} input
 * @returns {Promise<{claimed: boolean, tracked: boolean}>}
 */
export async function claimDelivery(admin, { dedupKey, audience, notificationId = null, bookingId = null, type }) {
  try {
    const { data, error } = await admin.rpc("ride24_push_claim", {
      p_dedup_key: dedupKey,
      p_audience: audience,
      p_notification_id: notificationId,
      p_booking_id: bookingId,
      p_type: type,
    });
    if (error) throw error;
    return { claimed: data === true, tracked: true };
  } catch (error) {
    console.error("push-ledger claim unavailable", audience, String(error?.message ?? error).slice(0, 120));
    return { claimed: true, tracked: false };
  }
}

/**
 * @param {any} admin
 * @param {boolean} tracked
 * @param {string} dedupKey
 * @param {{status: string, devices?: number, sent?: number, failed?: number, removed?: number, ttl?: number | null, reason?: string | null, error?: string | null}} outcome
 */
export async function finishDelivery(admin, tracked, dedupKey, outcome) {
  if (!tracked) return;
  try {
    const { error } = await admin.rpc("ride24_push_finish", {
      p_dedup_key: dedupKey,
      p_status: outcome.status,
      p_devices: outcome.devices ?? 0,
      p_sent: outcome.sent ?? 0,
      p_failed: outcome.failed ?? 0,
      p_removed: outcome.removed ?? 0,
      p_ttl: outcome.ttl ?? null,
      p_reason: outcome.reason ?? null,
      p_error: outcome.error ?? null,
    });
    if (error) throw error;
  } catch (error) {
    console.error("push-ledger finish unavailable", String(error?.message ?? error).slice(0, 120));
  }
}
