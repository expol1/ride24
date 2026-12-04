package pl.ride24.client.work

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import pl.ride24.client.work.ClientReminderPolicy.Decision
import pl.ride24.client.work.ClientReminderPolicy.Kind
import java.time.Duration
import java.time.Instant

class ClientReminderPolicyTest {
    private val a = "b2946bd3-c586-4ce5-ab11-d8f3a5a5f9f1"
    private val b = "0f6c1c3e-9d1a-4a7e-8f00-2b1c3d4e5f60"
    private val now = Instant.parse("2026-12-04T08:00:00Z")

    @Test fun tapUsesTheExistingDeepLinkActions() {
        assertEquals("OPEN_CLIENT_BOOKING", ClientReminderPolicy.actionFor(Kind.PARTNER_DECISION))
        assertEquals("OPEN_PAYMENT_BOOKING", ClientReminderPolicy.actionFor(Kind.PAYMENT))
    }

    @Test fun identifiersAreUniquePerBookingKindAndStage() {
        val codes = setOf(
            ClientReminderPolicy.requestCode(a, Kind.PARTNER_DECISION, "early"),
            ClientReminderPolicy.requestCode(a, Kind.PARTNER_DECISION, "final"),
            ClientReminderPolicy.requestCode(a, Kind.PAYMENT, "early"),
            ClientReminderPolicy.requestCode(b, Kind.PARTNER_DECISION, "early"),
        )
        assertEquals(4, codes.size)
        assertTrue(codes.all { it >= 0 })
        assertNotEquals(ClientReminderPolicy.workName(a, Kind.PAYMENT, "early"), ClientReminderPolicy.workName(a, Kind.PARTNER_DECISION, "early"))
        assertNotEquals(ClientReminderPolicy.notificationId(Kind.PAYMENT, "final"), ClientReminderPolicy.notificationId(Kind.PARTNER_DECISION, "final"))
    }

    @Test fun schedulesOnlyFutureStages() {
        val planned = ClientReminderPolicy.stagesToSchedule(now.plus(Duration.ofHours(1)), now)
        assertEquals(listOf("final"), planned.map { it.first.key })
        assertTrue(ClientReminderPolicy.stagesToSchedule(now, now).isEmpty())
    }

    @Test fun decisionReminderStopsOncePartnerAnswered() {
        val d = now.plus(Duration.ofHours(2))
        assertEquals(Decision.SHOW, ClientReminderPolicy.decide(a, Kind.PARTNER_DECISION, "pending", d, true, now))
        for (s in listOf("accepted", "awaiting_payment", "rejected", "cancelled", "expired", "paid")) {
            assertEquals(s, Decision.SKIP_STATUS_CHANGED, ClientReminderPolicy.decide(a, Kind.PARTNER_DECISION, s, d, true, now))
        }
    }

    @Test fun paymentReminderStopsAfterPaymentOrCancellation() {
        val d = now.plus(Duration.ofHours(2))
        assertEquals(Decision.SHOW, ClientReminderPolicy.decide(a, Kind.PAYMENT, "accepted", d, true, now))
        assertEquals(Decision.SHOW, ClientReminderPolicy.decide(a, Kind.PAYMENT, "awaiting_payment", d, true, now))
        for (s in listOf("paid", "confirmed", "cancelled", "rejected", "payment_expired")) {
            assertEquals(s, Decision.SKIP_STATUS_CHANGED, ClientReminderPolicy.decide(a, Kind.PAYMENT, s, d, true, now))
        }
        assertEquals(Decision.SKIP_LOGGED_OUT, ClientReminderPolicy.decide(a, Kind.PAYMENT, "accepted", d, false, now))
        assertEquals(Decision.SKIP_INVALID_BOOKING, ClientReminderPolicy.decide(a, null, "accepted", d, true, now))
        assertEquals(Decision.SKIP_DEADLINE_PASSED, ClientReminderPolicy.decide(a, Kind.PAYMENT, "accepted", now, true, now))
    }

    @Test fun cancellationSetFollowsStatus() {
        assertEquals(setOf(Kind.PAYMENT), ClientReminderPolicy.kindsToCancel("pending"))
        assertEquals(setOf(Kind.PARTNER_DECISION), ClientReminderPolicy.kindsToCancel("accepted"))
        assertEquals(Kind.values().toSet(), ClientReminderPolicy.kindsToCancel("paid"))
        assertEquals(Kind.values().toSet(), ClientReminderPolicy.kindsToCancel("cancelled"))
        assertTrue(ClientReminderPolicy.kindsToCancel(null).isEmpty())
    }
}
