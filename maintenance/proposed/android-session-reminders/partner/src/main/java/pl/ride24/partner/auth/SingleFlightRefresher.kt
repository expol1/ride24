package pl.ride24.partner.auth

import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * 1.0.11 — one refresh at a time per process.
 *
 * Supabase rotates the refresh token on every refresh. Two callers (UI data load, FCM
 * token registration, a worker) refreshing at the same moment with the same stored token
 * race each other (seen in production: two refresh calls 1 s apart). Every caller goes
 * through [refreshIfStale]; a caller that waited while another refreshed gets the already
 * refreshed session instead of spending the old refresh token again.
 *
 * Must be a process-wide singleton (e.g. in AppGraph next to the session store).
 */
class SingleFlightRefresher<S : Any>(
    private val load: suspend () -> S?,
    private val accessTokenOf: (S) -> String,
    private val refresh: suspend (S) -> S,
    private val save: suspend (S) -> Unit,
) {
    private val mutex = Mutex()

    /**
     * @param staleAccessToken the access token the caller found expired/rejected (null = force).
     * @return the current valid session, or null when no session is stored.
     * Exceptions of [refresh] propagate unchanged; the stored session is NOT cleared here —
     * the caller decides with [SessionRefreshPolicy.classify].
     */
    suspend fun refreshIfStale(staleAccessToken: String?): S? = mutex.withLock {
        val current = load() ?: return@withLock null
        if (staleAccessToken != null && accessTokenOf(current) != staleAccessToken) {
            return@withLock current // another caller refreshed while we waited
        }
        val fresh = refresh(current)
        save(fresh)
        fresh
    }
}
