# Paideuo for Android

Open this directory in Android Studio with JDK 21, Android SDK Platform 36, and Build Tools 36 installed. Put Node.js 24 on the Gradle process's PATH so the build can generate Kotlin models from the repository's OpenAPI contract. The Gradle wrapper also works from a terminal.

```sh
./gradlew :app:lintDebug :app:testDebugUnitTest :app:assembleDebug
```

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

The debug APK includes a separate **HC Probe** launcher entry. It requests only local read permissions for heart-rate and exercise-session records. It does not use Paideuo sign-in, send data to the backend, write to Health Connect, schedule background jobs, or log heart-rate values.

1. Install a debug build on the **same physical Android phone** where Health Connect Toolbox found the Wahoo records: `./gradlew :app:installDebug`.
2. Open **HC Probe** from the launcher. Check the Health Connect availability label, select **Grant read access**, and grant Heart rate and Exercise permissions. If you grant only one, the screen shows the missing permission.
3. The default UTC window covers the known December 5, 2026 activity: `2026-12-05T15:54:00Z` to `2026-12-05T17:00:00Z`. Both boundaries are editable as ISO-8601 instants; the end is exclusive for sample counting.
4. Select **Run probe**. Review HR record count, individual sample count, exercise-session count, first/last in-window timestamps, and sample counts by source package. All pages are read, not just the first page. There is no Wahoo-only filter; record the actual source package.
5. Repeat after a fresh Wahoo workout and compare when data first appears locally with the Google Health API using the same interval. Do not share raw BPM values, tokens, or health records in public issues.

This is deliberately a feasibility probe, not the MOB-10 ingestion bridge. Its UI and permissions are excluded from release builds. The Health Connect permission rationale says the results remain on the device; the feature does not perform network requests.
