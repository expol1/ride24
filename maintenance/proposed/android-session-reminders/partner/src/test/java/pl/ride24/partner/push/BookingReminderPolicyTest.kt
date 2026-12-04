package pl.ride24.partner.push

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Duration
import java.time.Instant
import pl.ride24.partner.push.BookingReminderPolicy.Decision

class BookingReminderPolicyTest {
    private val a = "b2946bd3-c586-4ce5-ab11-d8f3a5a5f9f1"
    private val b = "0f6c1c3e-9d1a-4a7e-8f00-2b1c3d4e5f60"
    private val now = Instant.parse("2026-12-04T08:00:00Z")

    @Test fun requestCodesDifferPerBookingAndStage() {
        // Same request code + FLAG_IMMUTABLE = Android reuses the OLD PendingIntent (old extras).
        assertNotEquals(BookingReminderPolicy.requestCode(a, "2h"), BookingReminderPolicy.requestCode(b, "2h"))
        assertNotEquals(BookingReminderPolicy.requestCode(a, "2h"), BookingReminderPolicy.requestCode(a, "30m"))
        assertEquals(BookingReminderPolicy.requestCode(a, "2h"), BookingReminderPolicy.requestCode(a, "2h"))
        assertTrue(BookingReminderPolicy.requestCode(a, "2h") >= 0)
    }

    @Test fun workNamesAndTagsAreStablePerBookingAndStage() {
        assertEquals("ride24_partner_reminder_${a}_2h", BookingReminderPolicy.workName(a, "2h"))
        assertNotEquals(BookingReminderPolicy.workName(a, "2h"), BookingReminderPolicy.workName(b, "2h"))
        assertEquals("r24-partner-reminder-$a", BookingReminderPolicy.notificationTag(a))
        assertNotEquals(BookingReminderPolicy.notificationId("2h"), BookingReminderPolicy.notificationId("30m"))
        assertTrue(BookingReminderPolicy.notificationId("2h") >= 1_000)
    }

    @Test fun schedulesOnlyFutureStagesForEveryConfiguredStage() {
        val stages = listOf(
            BookingReminderPolicy.Stage("6h", Duration.ofHours(6)),
            BookingReminderPolicy.Stage("2h", Duration.ofHours(2)),
            BookingReminderPolicy.Stage("30m", Duration.ofMinutes(30)),
        )
        val deadline = now.plus(Duration.ofHours(3))
        val planned = BookingReminderPolicy.stagesToSchedule(deadline, now, stages)
        assertEquals(listOf("2h", "30m"), planned.map { it.first.key })
        assertEquals(Instant.parse("2026-12-04T09:00:00Z"), planned[0].second)
        assertTrue(BookingReminderPolicy.stagesToSchedule(now.minusSeconds(1), now, stages).isEmpty())
        assertTrue(BookingReminderPolicy.stagesToSchedule(null, now, stages).isEmpty())
    }

    @Test fun reminderShownOnlyForAPendingRequestOfTheSignedInPartner() {
        val deadline = now.plus(Duration.ofHours(2))
        assertEquals(Decision.SHOW, BookingReminderPolicy.decide(a, "pending", deadline, true, now))
        assertEquals(Decision.SHOW, BookingReminderPolicy.decide(a, null, deadline, true, now)) // offline, unknown
        assertEquals(Decision.SKIP_LOGGED_OUT, BookingReminderPolicy.decide(a, "pending", deadline, false, now))
        assertEquals(Decision.SKIP_INVALID_BOOKING, BookingReminderPolicy.decide("x", "pending", deadline, true, now))
        assertEquals(Decision.SKIP_INVALID_BOOKING, BookingReminderPolicy.decide(null, "pending", deadline, true, now))
        for (s in listOf("accepted", "awaiting_payment", "rejected", "cancelled", "expired", "paid", "payment_expired")) {
            assertEquals(s, Decision.SKIP_ANSWERED_OR_CLOSED, BookingReminderPolicy.decide(a, s, deadline, true, now))
        }
        assertEquals(Decision.SKIP_DEADLINE_PASSED, BookingReminderPolicy.decide(a, "pending", now, true, now))
    }

    @Test fun remindersAreCancelledOnConfirmRejectCancelAndExpiry() {
        for (s in listOf("accepted", "awaiting_payment", "rejected", "cancelled", "expired", "paid")) {
            assertTrue(s, BookingReminderPolicy.shouldCancel(s))
        }
        assertFalse(BookingReminderPolicy.shouldCancel("pending"))
        assertFalse(BookingReminderPolicy.shouldCancel(null))
    }

    @Test fun bookingIdIsValidatedAndNormalised() {
        assertEquals(a, BookingReminderPolicy.safeBookingId(" ${a.uppercase()} "))
        assertEquals(null, BookingReminderPolicy.safeBookingId("$a/../x"))
    }
}
