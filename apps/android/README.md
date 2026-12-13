# Paideuo for Android

Open this directory in Android Studio with JDK 21, Android SDK Platform 36, and Build Tools 36 installed. Put Node.js 24 on the Gradle process's PATH so the build can generate Kotlin models from the repository's OpenAPI contract. The Gradle wrapper also works from a terminal.

```sh
./gradlew :app:lintDebug :app:testDebugUnitTest :app:assembleDebug
```

## Side-by-side development installation

Debug builds install as **Paideuo Dev** (`cloud.cyborgdev.paideuo.dev`), with a DEV launcher icon and `-dev` version suffix. Release builds retain **Paideuo** (`cloud.cyborgdev.paideuo`) and their existing signing identity. Run `./gradlew :app:installDebug` to install or update development without uninstalling production. The apps have separate local data and permissions, including Health Connect. Debug still defaults to the hosted production backend unless `paideuoDebugOrigin` is overridden; server data is not isolated by application ID.

## Local smoke test

1. Use a fresh checkout or a disposable PocketBase instance so the test uses an isolated database. Install the repository dependencies with `pnpm install --frozen-lockfile`, then run `pnpm run dev:backend` and `pnpm run dev` from the repository root.
2. In the local PocketBase admin UI, create a disposable record in `paideuo_users`. Sign into the web app with that account and create a one-off workout on a known date. Give it a title, duration, and notes.
3. Start an Android emulator with API 26 or later. From this directory run `./gradlew :app:installDebug -PpaideuoDebugOrigin=http://10.0.2.2:8090`.
4. Open Paideuo, sign in with the disposable account, select the workout date, and open the workout. Compare the title, date, status, duration, and notes with the web app.
5. Relaunch the app and confirm it restores the session. Load a date with a workout, disconnect the emulator, and tap Refresh. Confirm the app labels the saved workout as stale. Reconnect, sign out, and confirm the schedule is no longer accessible.

## Hosted smoke test

Install with `./gradlew :app:installDebug` to use the hosted HTTPS origin. On a device that can reach the service, sign in with an existing account, select a date with a scheduled workout, and compare the list and detail with the same workout on the web. Use your own account credentials at sign-in.

## Workout execution smoke test

1. Create a workout with a strength component and a timed interval component on the disposable backend. Record sets, time the intervals, save the completion review, and compare the timing and component results in the web calendar.
2. Repeat with the device offline at review save. Relaunch, reconnect, and retry from the saved workout. Confirm the web shows one completion and one result per recorded component. Complete a matching session differently on the web and check that Android asks for confirmation before replacing it.
3. On API 26 and API 36, start a timer and open the notification drawer. Tap the notification to return to the timer and use its Pause action. Check that the notification goes away on pause, review, reset, and sign-out. On API 36, repeat with notifications denied and verify that the timer remains usable.
4. On a physical device, lock the screen with an interval or strength rest timer running and check for the tone and vibration. Check that **Keep screen awake** persists across relaunch and applies only on the active timer screen. Stop the app through Android’s Active apps controls, then reopen it and verify that the recorded workout is recoverable.

## Health Connect feasibility probe (debug only)

The debug APK includes a diagnostic **HC Probe** activity, but it does not register a launcher icon. The normal **Paideuo Dev** icon always opens `MainActivity`. It requests only local read permissions for heart-rate and exercise-session records. It does not use Paideuo sign-in, send data to the backend, write to Health Connect, schedule background jobs, or log heart-rate values.

1. Install a debug build on the **same physical Android phone** where Health Connect Toolbox found the Wahoo records: `./gradlew :app:installDebug`.
2. Launch the debug-only probe explicitly using `adb shell am start -n cloud.cyborgdev.paideuo.dev/cloud.cyborgdev.paideuo.HealthConnectProbeActivity`. Check the Health Connect availability label, select **Grant read access**, and grant Heart rate and Exercise permissions. If you grant only one, the screen shows the missing permission.
3. The default UTC window covers the known December 5, 2026 activity: `2026-12-05T15:54:00Z` to `2026-12-05T17:00:00Z`. Both boundaries are editable as ISO-8601 instants; the end is exclusive for sample counting.
4. Select **Run probe**. Review HR record count, individual sample count, exercise-session count, first/last in-window timestamps, and sample counts by source package. All pages are read, not just the first page. There is no Wahoo-only filter; record the actual source package.
5. Repeat after a fresh Wahoo workout and compare when data first appears locally with the Google Health API using the same interval. Do not share raw BPM values, tokens, or health records in public issues.

The HC Probe activity remains debug-only; the production workout import uses the same read permissions and explicitly offers to upload selected samples to the authenticated Paideuo backend. Only the debug probe itself makes no network requests.

## MOB-10: Import heart rate into a completed workout

1. Complete and **synchronize** a workout with actual timer start/stop timestamps. Refresh the schedule if needed.
2. From the completed workout overview, select **Import heart rate from Health Connect**.
3. Grant Heart rate and Exercise read access when requested. No Health Connect write or background access is requested.
4. Select **Preview on-device recording**. Compare the returned source packages, timestamp coverage, sample counts, and overlapping exercise sessions against the workout's server-supplied timing window. A matching exercise-session record is useful but is not required when heart-rate samples overlap the timed workout.
5. Select **Import** only after inspecting the preview. Samples are then sent over the authenticated Paideuo HTTPS connection and stored in an owner-scoped collection. This is a deliberate upload, not background synchronization.
6. The existing workout-recording read endpoint resolves a saved Health Connect recording first, falling back to the previous Google Health recording if none is present. Each provider keeps its own stored recording and samples are **not** concatenated across providers. Retries of identical samples are idempotent; changed imports cannot silently remove previously stored samples.
7. Verify the recording through `GET /api/paideuo/v1/google-health/workouts/{id}/recording` and check the `provider` field (`health-connect`). Re-importing the same payload must be reported as `unchanged`.

The new backend migration `1760000050_health_connect_recordings.js` is required **before** deploying the updated hooks. The `paideuo_health_connect_recordings` collection is also included in the checked-in collections export. The API contract describes `GET /api/paideuo/v1/health-connect/workouts/{id}/window` and `POST /api/paideuo/v1/health-connect/workouts/{id}/recording`.

**Limits:** A single import accepts at most 15,000 unique samples across up to 16 source origins and must match a completed workout of at most 6 hours. Missing/denied permissions, absent samples, over-limit payloads, and stale workout timing are errors, not zero-value recordings.

**Remaining future work:** background imports, automatic pairing of multiple provider recordings, and a dedicated provenance/range-review interface (MOB-11/12). The current implementation is intentionally manual and user-initiated.
