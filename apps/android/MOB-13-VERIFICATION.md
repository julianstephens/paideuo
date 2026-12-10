# MOB-13 — Cross-client workout review, set notes, and sync confirmation

Scope: Android completion/review and web parity for strength sets, observations, partial work and backend confirmation (mockups 02, 03, 16). Reuses the existing Android Room execution/review state, the authenticated calendar execution endpoint, and revision-based sync conflict flow.

## Implemented

- **Individual set notes** from the active strength screen and edit-set sheet through `StrengthSet`/`StrengthSetDraft`, Room progress JSON, completion payload `strengthSets[].notes`, backend validation, and the OpenAPI `StrengthSetResult` schema. No Room schema migration is required. The notes field is optional for existing history. The web completion detail now displays each note.
- **Partial sets versus skipped components:** review displays prescribed sets left unperformed, without inventing completed sets. Short completed strength components need an explicit acknowledgement before saving. Existing `ComponentStatus.Skipped` still means an entirely unfinished component was skipped. Sparse `setNumber` ordinals are preserved.
- **Backend confirmation:** before clearing the locally persisted sync payload, Android validates that the server's successful completion response includes each submitted strength set number and its note. A 2xx response missing details is not treated as synchronized.
- **Concurrent changes:** existing revision-based 409 handling, explicit conflict acceptance, offline persisted sync payload and follow-up edits remain in place. The server remains authoritative; the client does not silently overwrite later web edits.
- **Web completion edits** that omit `strengthSets` continue preserving saved per-set details instead of deleting them.

## Mockup-alignment update (03 — Record set, 16 — Finish workout)

- **Record set:** one screen hierarchy with workout name, workout-wide set progress and exercise name; existing large reps/load targets and 1–10 RPE choices; prescribed post-set rest in the target panel; a compact *Add a note* affordance that expands to a persistable note field. Existing workout header, set tracker, editing sheet and footer remain.
- **Finish workout:** high-level duration + recorded/prescribed sets in one summary panel; per-component *complete/partial/unfinished/skipped* rows; explicit *Mark remaining sets unperformed* rather than misrepresenting an unperformed set as a skipped whole component; session effort RPE selector, completion notes and pinned **Save completed workout**. Detailed set edits, observation history and component actuals are behind **Edit individual results**.
- **Session effort:** optional 1–10 RPE persists in Room progress, survives restart, and is sent as `completion.sessionRpe` through the existing contract.
- The mockup's literal *Mark remaining sets skipped* cannot be implemented honestly without a persisted per-set skip model. No skipped-set markers are fabricated; the UI uses *unperformed* and requires confirmation.

## Automated tests

- `WorkoutCompletionTest`: preserve sparse set ordinals and optional notes in the exact completion request, without representing the unperformed sets as completed.
- `WorkoutSyncTest`: verify the backend echo of set identity and notes; missing, changed or incomplete details must not be acknowledged. Legacy absent notes normalize to empty.
- `component-results.test.cjs`: accept and persist per-set notes, validate 10,000-character cap and types, preserve set notes on web edits that omit set details.
- Existing `WorkoutExecutionTest` / `WorkoutSyncTest` continue exercising offline completion, restart-safe payload retries and revision conflict rebases.

Run:

```sh
cd apps/android
./gradlew :app:lintDebug :app:testDebugUnitTest :app:assembleDebug
cd ../..
pnpm contracts:check
pnpm test
pnpm build
```

## Device and cross-client acceptance (not yet performed)

1. Record two strength sets on Android, each with a different optional note. Leave other prescribed sets unperformed and select **Complete exercise**.
2. On Finish workout, verify the actual set count versus prescription; explicitly confirm the remaining unperformed sets. Do **not** mark the whole component skipped.
3. Edit the first note, delete and restore a set, edit an aerobic observation, and confirm the original set numbers and cue timestamps remain unchanged.
4. Complete while offline. Confirm status remains local/pending. Force-stop and reopen. Sync online; verify the backend has the same recorded set numbers/notes and both the Android result view and web completion history show them.
5. Update session completion in the web app without editing set details; confirm the backend preserves the notes. Open Android and verify that a stale local revision triggers a conflict, not a silent overwrite.
6. After explicitly accepting a conflict, verify the returned revision and server-confirmed set details before the client shows Synced.
7. Test sign-out and sign-in to a different owner with a pending local result. Neither the completed result nor any draft notes may appear across accounts.
8. Test TalkBack and maximum font scaling on the active set-note field, completion review and sync status.

## Known boundaries

- Backend records performed strength sets with their original `setNumber`. It does **not** have a dedicated persisted `skippedSetNumbers` field. The UI derives unperformed prescribed sets by comparing the prescription with recorded sets; it does not claim to persist an explicit per-set skip event. Entire-component skip remains separate.
- The web app displays the returned individual notes but does not add a separate per-set editing UI in this ticket.
- Automatic offline retry scheduling and unattended background sync are out of scope. Existing manual retry and durable local results remain.
- No physical-device verification is claimed. Keep the PR in draft until green CI and an end-to-end device↔web review.
