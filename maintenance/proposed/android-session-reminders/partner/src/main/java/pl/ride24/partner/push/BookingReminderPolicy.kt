package pl.ride24.partner.push

import java.time.Duration
import java.time.Instant

/**
 * 1.0.11 — pure rules of the LOCAL deadline reminders ("2 hours left to answer" etc.).
 *
 * The reminders are not sent by the server (no cron / DB function / push type exists for
 * them); the app schedules them itself. Defect fixed: the reminder banner did not open the
 * booking. Fix: every reminder carries the booking id and opens it with the SAME intent the
 * working FCM banners use (PushNotifications.ACTION_OPEN_BOOKING + EXTRA_BOOKING_ID →
 * MainActivity.consumePushIntent → MainViewModel.handlePushBooking).
 *
 * All identifiers are derived from (bookingId, stage), so a reminder can be scheduled,
 * replaced and cancelled deterministically, for every stage, not only the 2-hour one.
 */
object BookingReminderPolicy {

    /** One reminder before the partner's response deadline. */
    data class Stage(val key: String, val before: Duration)

    /**
     * Stages of the partner app. KEEP IN SYNC with the stages the existing reminder worker
     * schedules (the "2h" stage is the one reported on 2026-12-04).
     */
    val DEFAULT_STAGES: List<Stage> = listOf(
        Stage("2h", Duration.ofHours(2)),
    )

    /** WorkManager tag shared by all reminders (cancel everything on logout). */
    const val WORK_TAG = "ride24_partner_booking_reminder"
    const val INPUT_BOOKING_ID = "booking_id"
    const val INPUT_STAGE = "stage"
    const val INPUT_DEADLINE = "response_deadline"

    private val UUID = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")

    fun safeBookingId(raw: String?): String? = raw?.trim()?.takeIf { UUID.matches(it) }?.lowercase()

    /** Unique WorkManager name: rescheduling the same stage REPLACEs, never duplicates. */
    fun workName(bookingId: String, stageKey: String): String = "ride24_partner_reminder_${bookingId}_$stageKey"

    /** Notification tag + id: one banner per booking and stage; cancelled by (tag, id). */
    fun notificationTag(bookingId: String): String = "r24-partner-reminder-$bookingId"
    fun notificationId(stageKey: String): Int = (stageKey.hashCode() and 0x7fffffff) % 100_000 + 1_000

    /**
     * PendingIntent request code: distinct per (booking, stage). With the same request code
     * and FLAG_IMMUTABLE, Android would hand back an older PendingIntent with ANOTHER
     * booking's extras — the classic "tap opens nothing / the wrong booking" defect.
     */
    fun requestCode(bookingId: String, stageKey: String): Int = ("reminder|$bookingId|$stageKey").hashCode() and 0x7fffffff

    /** Stages still in the future; nothing when the deadline is unknown or already passed. */
    fun stagesToSchedule(deadline: Instant?, now: Instant, stages: List<Stage> = DEFAULT_STAGES): List<Pair<Stage, Instant>> {
        if (deadline == null || !deadline.isAfter(now)) return emptyList()
        return stages.map { it to deadline.minus(it.before) }.filter { (_, fireAt) -> fireAt.isAfter(now) }
    }

    enum class Decision { SHOW, SKIP_LOGGED_OUT, SKIP_INVALID_BOOKING, SKIP_ANSWERED_OR_CLOSED, SKIP_DEADLINE_PASSED }

    /**
     * Re-checked when the reminder fires.
     * @param status latest known booking status (fresh from the server, or the cached list when
     *   offline); null = unknown (offline and not cached) → still shown, the partner must answer.
     */
    fun decide(bookingId: String?, status: String?, deadline: Instant?, loggedIn: Boolean, now: Instant): Decision {
        if (!loggedIn) return Decision.SKIP_LOGGED_OUT
        if (safeBookingId(bookingId) == null) return Decision.SKIP_INVALID_BOOKING
        if (status != null && status != "pending") return Decision.SKIP_ANSWERED_OR_CLOSED
        if (deadline != null && !deadline.isAfter(now)) return Decision.SKIP_DEADLINE_PASSED
        return Decision.SHOW
    }

    /** Any status other than pending (accepted, awaiting_payment, rejected, cancelled, expired, paid …) ends the reminders. */
    fun shouldCancel(status: String?): Boolean = status != null && status != "pending"
}
