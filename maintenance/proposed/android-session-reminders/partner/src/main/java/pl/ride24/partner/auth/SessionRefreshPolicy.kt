package pl.ride24.partner.auth

/**
 * 1.0.11 — pure session rules (no Android types, unit-tested).
 *
 * Root cause of the 2026-12-04 self-logout (Supabase Auth logs): another device logged in
 * with the same partner account and called POST /auth/v1/logout. Supabase's default logout
 * scope is GLOBAL, so every session of the account — including the phone's — was deleted.
 * The phone kept working on its still-valid access token; at the next refresh Supabase
 * answered 400 refresh_token_not_found and the app had to sign out.
 *
 *  - [LOGOUT_PATH] logs out only THIS device (scope=local).
 *  - [classify] signs out only on a definitive Auth answer; network errors, timeouts,
 *    5xx/429/408 and unknown 4xx keep the session and retry later.
 */
object SessionRefreshPolicy {

    /** Only the current device's session; other phones/tablets stay signed in. */
    const val LOGOUT_PATH = "/auth/v1/logout?scope=local"

    enum class Failure { SIGN_OUT, RETRY_LATER }

    /** Supabase Auth error codes that mean the refresh token can never work again. */
    val TERMINAL_ERROR_CODES: Set<String> = setOf(
        "refresh_token_not_found",
        "refresh_token_already_used",
        "session_not_found",
        "session_expired",
        "user_not_found",
        "user_banned",
    )

    /**
     * @param httpStatus null when the request never got an HTTP answer (offline, DNS, timeout, TLS).
     * @param errorCode Supabase `error_code` (or legacy `error`) from the JSON body, if any.
     * @param errorMessage `msg` / `error_description` from the JSON body, if any.
     */
    fun classify(httpStatus: Int?, errorCode: String?, errorMessage: String?): Failure {
        val status = httpStatus ?: return Failure.RETRY_LATER
        if (status >= 500 || status == 408 || status == 429) return Failure.RETRY_LATER
        val code = errorCode?.trim()?.lowercase().orEmpty()
        if (code in TERMINAL_ERROR_CODES) return Failure.SIGN_OUT
        val message = errorMessage.orEmpty()
        // Older GoTrue: {"error":"invalid_grant","error_description":"Invalid Refresh Token: ..."}
        if (code == "invalid_grant" && message.contains("refresh token", ignoreCase = true)) return Failure.SIGN_OUT
        if (status in 400..403 && message.contains("Invalid Refresh Token", ignoreCase = true)) return Failure.SIGN_OUT
        // Anything else (unexpected 4xx, proxy/captive-portal pages, malformed bodies) is not proof
        // that the session is gone: keep it and retry.
        return Failure.RETRY_LATER
    }

    /** Refresh proactively shortly before the access token expires. */
    fun needsRefresh(expiresAtEpochSeconds: Long?, nowEpochSeconds: Long, skewSeconds: Long = 60): Boolean {
        val expiresAt = expiresAtEpochSeconds ?: return true
        return expiresAt - skewSeconds <= nowEpochSeconds
    }

    /** Backoff for RETRY_LATER: 2 s, 4 s, 8 s … capped at 5 min. */
    fun retryDelayMillis(attempt: Int): Long {
        val n = attempt.coerceIn(0, 20)
        return (2_000L shl n.coerceAtMost(8)).coerceAtMost(300_000L)
    }
}
