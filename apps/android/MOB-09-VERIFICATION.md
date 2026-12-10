# MOB-09 — Aerobic and mobility execution refinement

Scope: mockups **10 Cycling intervals**, **11 Log observation**, **12 Run–walk**, **15 Observation history**, **17 Hip mobility** and **19 Cycling benchmark**. The existing Room-backed execution clock, sections, workout completion and aerobic backend API remain authoritative. There is no second timing engine.

## Implemented

- Correct the primary interval clock to show the **remaining current phase time**, not the whole phase duration; retain prescribed phase labels, progress and next phase. All progress comes from persisted section elapsed time.
- Provide a dedicated observation history reachable from any aerobic component, including manually captured cycling data.
- Read saved observations from the account-scoped Room flow, expose editable numeric/talk fields using the existing review editor, and submit corrections through a transactional repository action. Original cue time, section and component are immutable. Corrected records remain pending for normal completion sync.
- Show missed scheduled cues derived from persisted timing sections and canonical event IDs (including legacy 4×4 aliases). Late entry uses the original event ID and cue timing; blanks stay missing, not zero.
- Add a typed local `BenchmarkResult` (bike/station, resistance, target cadence, console power/cadence, elapsed seconds, RPE). Persist in the existing workout progress JSON; **no Room schema migration**.
- Add a benchmark setup/result editor using the existing workout action state; show saved benchmark details in the active workout and completion review.
- Serialize benchmark fields in the existing `completion.aerobicMeasurements` payload, including when there are no periodic observation samples. The backend already accepts `benchmark`, `consoleWatts`, `consoleRpm`, `benchmarkSeconds`, and `benchmarkRpe`.
- Add regression tests for persisted/owner-scoped correction, immutable cue fields, and benchmark completion payload serialization.

## Regression and device acceptance

```sh
cd apps/android
./gradlew :app:lintDebug :app:testDebugUnitTest :app:assembleDebug
```

On a physical Android device with a disposable account:

1. **Cycling 4×2:** start component, verify current-phase countdown/next phase at work→recovery boundaries; pause/resume, rotate, background and reopen without resetting phase time.
2. **Run–walk:** verify modality labels and the next phase; ensure countdown follows the server prescription rather than visual mockup defaults.
3. **Cue recovery:** miss an interval-minute prompt; open Observation history and save a late entry; reopen and check that the cue is no longer outstanding.
4. **Corrections:** save power/cadence/talk; reopen history, change a value; verify changed values after process restart and after web sync. Try invalid/empty values and verify no save.
5. **4×4 compatibility:** open a workout with a legacy interval ID and confirm already captured cues are not offered twice.
6. **Benchmark:** save bike, resistance, target cadence, console result and duration; restart Android, finish, inspect backend aerobic log and web workout review. Test benchmark with zero periodic samples.
7. **Mobility:** complete timed and untimed movements, record duration/rounds, restart and finish; check completion review and component status.
8. **Offline:** lose connectivity during a workout and during local correction; finish offline, reconnect and confirm idempotent completion sync.

## Known boundaries

- Interval progression is **time-driven**. The mockup's explicit "Complete interval" button is not implemented as a way to skip persisted timer phases; adding that requires an intentional domain operation.
- The benchmark uses the existing aerobic completion contract; it does not add a new benchmark comparison/history endpoint.
- Saved observations can be corrected while an execution is open. Post-completion corrections remain handled by the existing workout review flow.
- The existing mobility timer and completion mechanics were reused, not replaced by a second UI engine.
- Mockups are interaction references, not pixel-perfect screenshots. Typography and colors remain those of the shared Train shell.
- The physical-device checks above are **not** claimed as complete merely because this file exists. Record test results before release.
