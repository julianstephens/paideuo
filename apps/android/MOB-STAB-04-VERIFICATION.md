# MOB-STAB-04 — Cross-client and Android lifecycle verification

The automated tests cover Android HTTP payloads to canonical Plan/Train endpoints and Room persistence after database reopen. They use MockWebServer and Robolectric, **not** a live PocketBase instance or a physical Android phone. Run this matrix against a disposable account and backend before closing the stabilization milestone.

| Flow | Steps | Expected result |
| --- | --- | --- |
| Plan → Android measurement | Create and publish a custom protocol with number, duration, enum, and text fields in web Plan. Refresh Android Train → Measure. | Definition, version, fields, and choices match Plan. |
| Android → Plan measurement | Record it on Android; simulate a timeout and retry with the original operation ID. Open its history in Plan. | Exactly one record is visible, with all values and the correct local date. |
| Android workout → web | Complete a session with strength sets and aerobic observations on Android. Sync and refresh web calendar/metrics. | Completed status and component results agree. No duplicate measurements on retry. |
| Android nutrition → web | Log a meal offline, restart Android, retry online, then inspect web nutrition. | Meal appears under **consumed**, not planned; no duplicate or lost entry. |
| Active workout recovery | Start a timed workout, record a set and an aerobic sample; lock phone, then force-stop/relaunch. | Timer state, completed sets, samples, and navigation recover. No reset or duplicate event. |
| Check-in recovery | Save offline; force-stop/relaunch; switch dates and then back. | Pending write appears on its original date only; status is locally saved until server confirms. |
| Account isolation | Stage a check-in, measurement, and meal offline. Sign out and sign in as another account, then switch backend origin if configured. | No private cached or pending data from the first account is visible. |
| Health recording source | Import HR with Health Rate read permission granted but Exercise permission denied. Compare stale and fresh provider recordings. | HR import works and a fresh recording is selected without merging or double-counting sources. |

## Automated checks

- `cd apps/android && ./gradlew :app:lintDebug :app:testDebugUnitTest :app:assembleDebug`
- `pnpm contracts:check && pnpm test`
- `CrossClientContractTest`: Android wire serialization for Plan-authored performance definitions and consumed nutrition.
- `LogWriteLifecycleTest`: on-disk Room persistence, retry payload stability, and account/backend isolation.
- Existing `WorkoutExecutionTest`, `TrainSavedStateTest`, and `NutritionRepositoryTest`: execution/navigation restoration and offline meal retries.

The simulated server in the cross-client test does **not** independently prove that a web client can read a real backend write. The live web/Android checks above are a release gate, not a claim of automated E2E coverage.
