package pl.ride24.client.work

import java.time.Duration
import java.time.Instant

/**
 * 1.0.33 — pure rules of the client's LOCAL deadline reminders (DeadlineWorker, prefs
 * "ride24_booking_deadlines"). DeadlineWorker was not changed in 1.0.32, so it has the same
 * defect as the partner reminder: the banner must open the booking with the SAME intent the
 * working FCM banners use (ClientPushNotifications.ACTION_OPEN_BOOKING / ACTION_OPEN_PAYMENT +
 * EXTRA_BOOKING_ID → MainActivity).
 *
 * Two reminder kinds exist in 1.0.32 (notification channels "Reminders while the partner is
 * deciding on your booking" and "Reminders before the payment deadline"), each with an early
 * and a final stage ("Early reminder so you have time to act", "Final reminder before the deadline").
 */
object ClientReminderPolicy {

    enum class Kind(val key: String, val pendingStatuses: Set<String>) {
        /** Waiting for the partner's answer → opens the booking. */
        PARTNER_DECISION("decision", setOf("pending")),
        /** Accepted, waiting for the client's payment → opens the payment screen. */
        PAYMENT("payment", setOf("accepted", "awaiting_payment")),
    }

    data class Stage(val key: String, val before: Duration)

    /** KEEP IN SYNC with the offsets DeadlineWorker currently uses. */
    val DEFAULT_STAGES: List<Stage> = listOf(
        Stage("early", Duration.ofHours(2)),
        Stage("final", Duration.ofMinutes(30)),
    )

    const val WORK_TAG = "ride24_client_booking_reminder"
    const val INPUT_BOOKING_ID = "booking_id"
    const val INPUT_KIND = "kind"
    const val INPUT_STAGE = "stage"
    const val INPUT_DEADLINE = "deadline"

    /** Values of ClientPushNotifications.ACTION_OPEN_BOOKING / ACTION_OPEN_PAYMENT (1.0.32). */
    const val ACTION_OPEN_BOOKING = "OPEN_CLIENT_BOOKING"
    const val ACTION_OPEN_PAYMENT = "OPEN_PAYMENT_BOOKING"

    private val UUID = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")

    fun safeBookingId(raw: String?): String? = raw?.trim()?.takeIf { UUID.matches(it) }?.lowercase()

    fun kindOf(raw: String?): Kind? = Kind.values().firstOrNull { it.key == raw }

    /** Which existing deep-link action the reminder tap uses. */
    fun actionFor(kind: Kind): String = if (kind == Kind.PAYMENT) ACTION_OPEN_PAYMENT else ACTION_OPEN_BOOKING

    fun workName(bookingId: String, kind: Kind, stageKey: String) = "ride24_client_reminder_${bookingId}_${kind.key}_$stageKey"
    fun notificationTag(bookingId: String) = "r24-client-reminder-$bookingId"
    fun notificationId(kind: Kind, stageKey: String): Int = ("${kind.key}|$stageKey".hashCode() and 0x7fffffff) % 100_000 + 2_000
    fun requestCode(bookingId: String, kind: Kind, stageKey: String): Int =
        ("reminder|$bookingId|${kind.key}|$stageKey").hashCode() and 0x7fffffff

    fun stagesToSchedule(deadline: Instant?, now: Instant, stages: List<Stage> = DEFAULT_STAGES): List<Pair<Stage, Instant>> {
        if (deadline == null || !deadline.isAfter(now)) return emptyList()
        return stages.map { it to deadline.minus(it.before) }.filter { (_, at) -> at.isAfter(now) }
    }

    enum class Decision { SHOW, SKIP_LOGGED_OUT, SKIP_INVALID_BOOKING, SKIP_STATUS_CHANGED, SKIP_DEADLINE_PASSED }

    /** @param status latest known status; null = unknown (offline, not cached) → shown. */
    fun decide(bookingId: String?, kind: Kind?, status: String?, deadline: Instant?, loggedIn: Boolean, now: Instant): Decision {
        if (!loggedIn) return Decision.SKIP_LOGGED_OUT
        if (safeBookingId(bookingId) == null || kind == null) return Decision.SKIP_INVALID_BOOKING
        if (status != null && status !in kind.pendingStatuses) return Decision.SKIP_STATUS_CHANGED
        if (deadline != null && !deadline.isAfter(now)) return Decision.SKIP_DEADLINE_PASSED
        return Decision.SHOW
    }

    /** Kinds whose reminders must be cancelled for the given status (paid / rejected / cancelled … → all). */
    fun kindsToCancel(status: String?): Set<Kind> {
        if (status == null) return emptySet()
        return Kind.values().filter { status !in it.pendingStatuses }.toSet()
    }
}
