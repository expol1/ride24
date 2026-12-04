package pl.ride24.partner.auth

import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import pl.ride24.partner.auth.SessionRefreshPolicy.Failure
import java.util.concurrent.atomic.AtomicInteger

class SessionRefreshPolicyTest {

    @Test fun logoutIsLocalToThisDevice() {
        assertEquals("/auth/v1/logout?scope=local", SessionRefreshPolicy.LOGOUT_PATH)
    }

    @Test fun networkProblemsNeverSignOut() {
        assertEquals(Failure.RETRY_LATER, SessionRefreshPolicy.classify(null, null, null)) // offline / timeout / DNS
        for (s in listOf(500, 502, 503, 504, 408, 429)) {
            assertEquals("$s", Failure.RETRY_LATER, SessionRefreshPolicy.classify(s, null, null))
        }
        // captive portal / proxy page / unexpected 4xx without an Auth error code
        assertEquals(Failure.RETRY_LATER, SessionRefreshPolicy.classify(403, null, "<html>Login to Wi-Fi</html>"))
        assertEquals(Failure.RETRY_LATER, SessionRefreshPolicy.classify(400, "validation_failed", "bad request"))
    }

    @Test fun definitiveAuthAnswersSignOut() {
        // exactly what production returned on 2026-12-04 06:27 UTC
        assertEquals(Failure.SIGN_OUT, SessionRefreshPolicy.classify(400, "refresh_token_not_found", "Invalid Refresh Token: Refresh Token Not Found"))
        assertEquals(Failure.SIGN_OUT, SessionRefreshPolicy.classify(400, "refresh_token_already_used", null))
        assertEquals(Failure.SIGN_OUT, SessionRefreshPolicy.classify(403, "session_not_found", null))
        assertEquals(Failure.SIGN_OUT, SessionRefreshPolicy.classify(400, "invalid_grant", "Invalid Refresh Token: Already Used"))
        assertEquals(Failure.SIGN_OUT, SessionRefreshPolicy.classify(400, null, "Invalid Refresh Token: Refresh Token Not Found"))
        assertEquals(Failure.SIGN_OUT, SessionRefreshPolicy.classify(403, "USER_BANNED", null))
    }

    @Test fun refreshIsProactiveBeforeExpiry() {
        assertTrue(SessionRefreshPolicy.needsRefresh(1_000, 950))
        assertFalse(SessionRefreshPolicy.needsRefresh(1_000, 900))
        assertTrue(SessionRefreshPolicy.needsRefresh(null, 0))
    }

    @Test fun backoffGrowsAndIsCapped() {
        assertEquals(2_000, SessionRefreshPolicy.retryDelayMillis(0))
        assertEquals(4_000, SessionRefreshPolicy.retryDelayMillis(1))
        assertEquals(300_000, SessionRefreshPolicy.retryDelayMillis(50))
    }

    private data class S(val access: String, val refresh: String)

    @Test fun concurrentCallersShareOneRefresh() = runBlocking {
        var stored: S? = S("a1", "r1")
        val calls = AtomicInteger()
        val refresher = SingleFlightRefresher(
            load = { stored },
            accessTokenOf = { it.access },
            refresh = { s -> calls.incrementAndGet(); delay(50); assertEquals("r1", s.refresh); S("a2", "r2") },
            save = { stored = it },
        )
        // UI load, FCM registration and a worker all hit 401 with the same old access token
        val results = (1..5).map { async { refresher.refreshIfStale("a1") } }.awaitAll()
        assertEquals(1, calls.get())                 // the old refresh token is spent exactly once
        assertTrue(results.all { it == S("a2", "r2") })
        assertEquals(S("a2", "r2"), stored)
    }

    @Test fun failedRefreshKeepsTheStoredSession() = runBlocking {
        var stored: S? = S("a1", "r1")
        val refresher = SingleFlightRefresher<S>(
            load = { stored },
            accessTokenOf = { it.access },
            refresh = { throw java.io.IOException("offline") },
            save = { stored = it },
        )
        val error = runCatching { refresher.refreshIfStale("a1") }.exceptionOrNull()
        assertTrue(error is java.io.IOException)
        assertEquals(S("a1", "r1"), stored)   // nothing cleared on a network error
        assertEquals(Failure.RETRY_LATER, SessionRefreshPolicy.classify(null, null, error?.message))
    }

    @Test fun noStoredSessionMeansNoRefresh() = runBlocking {
        val refresher = SingleFlightRefresher<S>({ null }, { it.access }, { error("must not refresh") }, { })
        assertNull(refresher.refreshIfStale("a1"))
    }
}
