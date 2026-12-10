# Gym execution UX — Android acceptance

This changes the workout execution **interaction**, not the server result schema.

## Expected behavior

1. The active exercise/component is always the primary, large heading at the top (strength, aerobic, and mobility). The workout title remains secondary. Rest mode keeps this identity visible.
2. The set editor emphasizes reps. **Load is not shown** for a component with no prescribed load and no currently entered load; an *Add load (optional)* action reveals it. **Per-set RPE is not shown** unless prescribed or already recorded; *Add set RPE (optional)* reveals it. Session-level RPE remains on workout review.
3. Each set is saved only through the primary **Log set N** action. The button immediately changes to **Saving set…** and is disabled against repeat taps. After persistence, the header and set tracker reflect the new recorded count. The last prescribed set is labeled **Log final set · Next**.
4. When the last prescribed set is persisted, the same atomic Room transaction marks the component complete and selects the next unfinished component, without requiring another action or inventing any missing sets.
5. **Finish exercise** is separate from **Log set**. If there are fewer recorded sets than prescribed, a confirmation explicitly says that missing sets will **not** be logged. Confirming marks only the component complete and navigates to the next unfinished component.
6. When no unfinished components remain, the UI opens workout review. Repeated set event IDs are idempotent at the repository layer. Existing offline journal and completion-review semantics remain.

## Device test matrix

- Bodyweight pull-ups: 2 × 5, no prescribed load or RPE. Confirm no load/RPE tiles; log two sets, verify immediate visible progress and automatic navigation to next exercise.
- Loaded squat: 3 × 5 at 100 lb and prescribed RPE. Confirm load and RPE remain visible and the lb/kg choice works.
- Bodyweight movement with optional added load: tap *Add load*, enter and save a weighted set; verify the load is persisted and survives navigation.
- Log one of two prescribed sets, then tap *Finish exercise*. Confirm the dialog says the second set will not be created; cancel then finish, verify one recorded set and next-component navigation.
- Rapidly tap the primary Log set button on a slow device. Only one set should be recorded; the button should show Saving until Room confirmation or error.
- Finish the last component; confirm review opens without an extra navigation action. Review recorded sets and incomplete work before saving.
- Return to a completed component to edit or delete sets. Existing recorded ordinals and local progress must remain consistent.
- Test rest timer, keyboard open, long exercise names, TalkBack, large text, rotation, pause/resume, and offline mode.
- Confirm error on failed write clears the submission lock and retains the draft so the user can retry.

## Automated checks

```sh
cd apps/android
./gradlew :app:lintDebug :app:testDebugUnitTest :app:assembleDebug
```

`WorkoutExecutionTest` covers final-set automatic progression, set idempotency, and partial-component completion without creating phantom sets. Physical gym usability and accessible touch/announcement feedback still require device verification.
