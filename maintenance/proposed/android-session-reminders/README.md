# Android: reminder tap + unexpected sign-out (partner 1.0.10 → 1.0.11, client 1.0.32 → 1.0.33)

Status: **proposed, not built.** No APK/AAB was produced (owner is still testing 1.0.10 / 1.0.32).
The app sources are not in this repository; the files below are drop-in Kotlin units plus the
integration hunks to apply once the sources are available. Pure parts have JVM tests
(`./run-tests.sh`, 28 tests, all green on 2026-12-04).

## 1. Unexpected sign-out (partner 1.0.10, same risk in client 1.0.32)

### Root cause (confirmed from production auth logs and `auth.sessions`)

| UTC | Event |
|---|---|
| 2026-12-03 10:25:24 | The partner account was signed in on **another device** (IP 108.177.24.183, Google network — most likely the Google Play pre-launch/review robot using the test credentials) and called `POST /auth/v1/logout` **without `scope`** → GoTrue default scope `global` → **all sessions of the account were revoked**, including the phone's. |
| 2026-12-04 06:27:37 / :38 | The phone refreshed its token **twice in parallel** → `400 refresh_token_not_found` → the app (correctly for this code) cleared the session. |
| 2026-12-04 06:28:24 | The user signed in again. |

Not the cause: network loss, FCM token registration/unregistration, `SecureSessionStore.hasStoredSession()`
or the 1.0.10 logout changes in `MainViewModel` (they only run on an explicit logout on the same device).
1.0.9 had the identical global logout, so this was not introduced by 1.0.10 — it became visible because
another device signed out of the same account. Client 1.0.32 also calls `/auth/v1/logout` without
`scope` (verified in the APK strings), so a customer signing out on a tablet would log out their phone.

### Fixes (`*/auth/`)

1. **Local logout** — `SessionRefreshPolicy.LOGOUT_PATH = "/auth/v1/logout?scope=local"`; replace the
   logout URL in `SupabaseApi`/`AuthApi` of both apps.
2. **Sign out only on a definitive Auth answer** — `SessionRefreshPolicy.classify(status, error_code, msg)`:
   `SIGN_OUT` only for `refresh_token_not_found`, `refresh_token_already_used`, `session_not_found`,
   `session_expired`, `user_not_found`, `user_banned`, `invalid_grant` with "refresh token".
   Everything else (no response, timeout, DNS, 5xx, 408, 429, captive-portal HTML, unknown 4xx) →
   `RETRY_LATER`: keep the stored session, show cached data, retry with `retryDelayMillis` back-off.
3. **Single-flight refresh** — `SingleFlightRefresher` (process singleton, e.g. in `AppGraph`). Parallel
   401s (UI load + FCM registration + worker) share ONE refresh call; the second caller re-reads the
   already-rotated session instead of spending the used refresh token (which on reuse outside the
   reuse interval yields `refresh_token_already_used` → sign-out).
4. **Proactive refresh** — `needsRefresh(expires_at, now, 60 s)` before requests and in `onResume`.

Integration hunk (both apps, wherever the 401/refresh path lives):

```kotlin
// AppGraph
val refresher = SingleFlightRefresher(
    load = { sessionStore.load() },
    accessTokenOf = { it.accessToken },
    refresh = { s -> authApi.refresh(s.refreshToken) },   // throws AuthHttpException(status, code, msg) / IOException
    save = { sessionStore.save(it) },
)

// on 401 or needsRefresh():
val fresh = try {
    refresher.refreshIfStale(staleAccessToken = usedToken)
} catch (e: AuthHttpException) {
    when (SessionRefreshPolicy.classify(e.status, e.errorCode, e.message)) {
        SessionRefreshPolicy.Failure.SIGN_OUT -> { signOutLocally(reason = "session_revoked"); return }
        SessionRefreshPolicy.Failure.RETRY_LATER -> { scheduleRetry(); return }   // session kept
    }
} catch (e: java.io.IOException) { scheduleRetry(); return }                     // offline: session kept
```

`signOutLocally` = the existing 1.0.10 cleanup (clear `SecureSessionStore`, cancel notifications,
cancel reminder work by tag, `FirebaseMessaging.deleteToken()`), **without** a network logout call
(the server session is already gone). Show "Sesja wygasła lub zakończono ją na innym urządzeniu".

### Operational recommendation
Give Google Play Console (App access) a **separate test partner account and a separate test client
account**, never the owner's account. With the local-scope fix the robot can no longer log out the
phone, but sharing one account across devices remains undesirable.

## 2. Reminder tap does not open the booking

Reminders ("zostały 2 godziny na potwierdzenie" in the partner app; decision/payment reminders in the
client app) are **local WorkManager jobs**; the server has no reminder push. FCM banners already open
the booking correctly, so the fix reuses exactly that path. The partner reminder worker source is not
in the 1.0.10 patch; the client `DeadlineWorker` is unchanged in 1.0.32. The most probable defect
(to confirm against the worker source): the reminder `PendingIntent` is a plain launch intent without
`ACTION_OPEN_BOOKING`/`EXTRA_BOOKING_ID`, and/or uses a constant request code, so with
`FLAG_IMMUTABLE` Android reuses an older `PendingIntent` without the booking extras.

### Partner hunk (reminder worker)

```kotlin
// when scheduling (after loading bookings / on new booking push):
BookingReminderPolicy.stagesToSchedule(deadline, Instant.now()).forEach { (stage, fireAt) ->
    val req = OneTimeWorkRequestBuilder<BookingReminderWorker>()
        .setInitialDelay(Duration.between(Instant.now(), fireAt))
        .setInputData(workDataOf(
            BookingReminderPolicy.INPUT_BOOKING_ID to bookingId,
            BookingReminderPolicy.INPUT_STAGE to stage.key,
            BookingReminderPolicy.INPUT_DEADLINE to deadline.toString()))
        .addTag(BookingReminderPolicy.WORK_TAG)
        .build()
    WorkManager.getInstance(ctx).enqueueUniqueWork(
        BookingReminderPolicy.workName(bookingId, stage.key), ExistingWorkPolicy.REPLACE, req)
}

// in the worker:
val bookingId = BookingReminderPolicy.safeBookingId(inputData.getString(INPUT_BOOKING_ID)) ?: return Result.success()
val stage = inputData.getString(INPUT_STAGE) ?: return Result.success()
val decision = BookingReminderPolicy.decide(bookingId, cachedOrFreshStatus(bookingId),
    deadline, sessionStore.hasStoredSession(), Instant.now())
if (decision != BookingReminderPolicy.Decision.SHOW) return Result.success()

val open = Intent(ctx, MainActivity::class.java).apply {
    action = PushNotifications.ACTION_OPEN_BOOKING                  // same as FCM banners
    putExtra(PushNotifications.EXTRA_BOOKING_ID, bookingId)
    flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
}
val pi = PendingIntent.getActivity(ctx, BookingReminderPolicy.requestCode(bookingId, stage), open,
    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
NotificationManagerCompat.from(ctx).notify(
    BookingReminderPolicy.notificationTag(bookingId), BookingReminderPolicy.notificationId(stage),
    builder.setContentIntent(pi).setAutoCancel(true).build())
```

Cancellation (confirm / reject / cancel / expiry / logout):

```kotlin
fun cancelReminders(ctx: Context, bookingId: String) {
    BookingReminderPolicy.DEFAULT_STAGES.forEach {
        WorkManager.getInstance(ctx).cancelUniqueWork(BookingReminderPolicy.workName(bookingId, it.key))
        NotificationManagerCompat.from(ctx).cancel(BookingReminderPolicy.notificationTag(bookingId), BookingReminderPolicy.notificationId(it.key))
    }
}
// MainViewModel: after accept/reject succeeds → cancelReminders(id);
// refreshData(): bookings.filter { BookingReminderPolicy.shouldCancel(it.status) }.forEach { cancelReminders(it.id) };
// FCM booking_cancelled / status push → cancelReminders(id);
// logout / signOutLocally → WorkManager.cancelAllWorkByTag(BookingReminderPolicy.WORK_TAG).
```

App states: `MainActivity.onCreate` and `onNewIntent` must both call the existing `consumePushIntent(intent)`
(1.0.10 already does; keep the `FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY` guard). Closed app → `onCreate`;
background → `onNewIntent` (SINGLE_TOP/CLEAR_TOP); foreground → `onNewIntent`. When the user is signed out,
`handlePushBooking` keeps the id until login (existing behaviour); reminders are not shown then anyway.

### Client hunk (`DeadlineWorker`)
Same pattern with `ClientReminderPolicy`: input data `booking_id`, `kind` (`decision`/`payment`), `stage`;
intent action `ClientReminderPolicy.actionFor(kind)` = `ClientPushNotifications.ACTION_OPEN_BOOKING`
(`OPEN_CLIENT_BOOKING`) or `ACTION_OPEN_PAYMENT` (`OPEN_PAYMENT_BOOKING`), extra `EXTRA_BOOKING_ID`;
request code `ClientReminderPolicy.requestCode(...)`. Cancel with `kindsToCancel(status)` after every bookings
refresh and on each status push; `cancelAllWorkByTag(WORK_TAG)` on logout. Migrate the old
`ride24_booking_deadlines` prefs entries by rescheduling them through the new unique work names once.

**Before integrating, set `DEFAULT_STAGES` to the exact offsets the current workers use** (partner: the
2-hour stage reported; client: early/final). Every stage goes through the same builder, so all reminders
— not only the 2-hour one — get the fix.

## 3. Phone test checklist (after a future build)
1. Partner: booking with deadline in > 2 h; wait for the reminder with the app (a) open, (b) in the background,
   (c) swiped away → tap opens exactly that booking each time.
2. Two pending bookings with reminders at similar times → each banner opens its own booking.
3. Accept / reject a booking before its reminder → no reminder appears; reminder already shown disappears.
4. Client cancels → partner reminder disappears. Logout → no reminders.
5. Airplane mode for > 1 h, reopen app → still signed in, cached data, refresh after connectivity returns.
6. Sign in to the same account on a second device and log out there → **first device stays signed in**.
7. Leave the app unused for > 24 h → still signed in.
8. Client: decision reminder opens the booking; payment reminder opens payment; paying removes reminders.
