# MOB-STAB-05 — Android navigation, accessibility and recovery audit

This is a **physical-device acceptance plan**, not a report of tests already performed. Use a debug build on a physical Android phone against a disposable account with rest days, workouts, meals, measurements and at least one completed workout. Record device, Android version, display/text scaling and failures in the PR before marking ready.

## Findings addressed by this PR

- The Today schedule failure panel could only be recovered through an overflow-menu refresh; it now has an inline retry action and a polite screen-reader announcement.
- A successfully loaded **empty** schedule gave no direction; it now explains that another date can be selected and offers an explicit refresh action.
- A restored workout route with no available prescription had a non-actionable "Workout unavailable" state; it now offers schedule refresh.
- A missing rest-day/recovery entry had no inline recovery action and used the global schedule loading flag even for a different date. The missing state now offers date-scoped refresh.
- Android Back from the Health Connect import overlay could pop the entire workout route rather than dismissing the overlay. Back now dismisses the import screen first.
- The recovery route now has a navigation state restoration regression test.

## Device acceptance matrix

| Area | Procedure | Pass criteria |
| --- | --- | --- |
| Today — empty | Select a date with no planned workouts and a successful schedule response. | Empty message offers refresh; week picker and Measure/Log meal shortcuts remain accessible. |
| Today — offline error | Disconnect networking; refresh a date with/without cached workouts; reconnect and tap **Retry schedule**. | Error is visible and spoken by TalkBack; cached workouts remain visible if available; retry recovers without changing date. |
| Workout — missing | Enter a workout then clear the server schedule/cache for that entry (on disposable data); reopen via saved navigation. | "Workout unavailable" is actionable; refresh gives a consistent state, and Back works. |
| Rest day — missing | Open a rest-day detail then remove its scheduled entry on test backend; reopen. | No blank screen; refresh and Back to Today available. |
| Health Connect Back | Open a completed workout > Import heart rate; press device Back. | Returns to the workout rather than leaving the workout route. Repeat after rotation. |
| Active workout recovery | Start workout; record strength sets and aerobic samples; lock, rotate, background, force-stop and relaunch. | Open workout is offered on Today; timeline/sets survive; timer has defensible resumed/paused state. |
| Review and sync | Finish while offline, close/relaunch, then sync online. | Review remains available; no duplicated sets or samples; success only after backend acknowledgement. |
| Account boundary | Leave a pending check-in, performance observation and meal; sign out and sign into another test account. | Previous account data, drafts and pending writes never display. |
| TalkBack | Navigate all four tabs, week dates, open-workout card, menus, review actions, measurement input and Health Connect permissions. | Each action has a discernible name, selected states are announced, focus follows overlays and Back returns to the correct level. |
| Font/display scale | Test default and largest supported system font size (including 200% where available), display size and landscape. | Essential buttons are reachable; no unscrollable or clipped Save/Retry/Back controls. |
| Input/recovery | Leave a partially filled meal and performance form using rotation and app backgrounding; restore and retry an offline save. | Expected drafts survive without duplicate writes; rejected and pending statuses are distinguishable. |

## Automated checks

```sh
cd apps/android
./gradlew :app:lintDebug :app:testDebugUnitTest :app:assembleDebug
```

The added navigation test covers saved recovery-route state and returning to Today. The existing `TrainNavigationTest`, `TrainSavedStateTest`, `WorkoutExecutionTest`, `LogWriteLifecycleTest`, and `NutritionRepositoryTest` cover other state boundaries.

**Limits:** No Compose instrumentation, TalkBack, screenshot, foreground-service or real Android process-death acceptance was run by this change. A Robolectric navigator test is not a substitute for device validation. Do not treat this checklist as passed until physical checks are recorded.
