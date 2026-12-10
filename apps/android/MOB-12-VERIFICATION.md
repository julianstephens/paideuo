# MOB-12 — Native workout heart-rate analysis and component attribution

Implements mockups 13 (recording analysis) and 18 (component attribution) on top of the existing Google Health / Health Connect selection, recording endpoint, and revisioned component-range API. No new workout timer or native HR import engine.

## Included

- Completed workout → **View workout heart rate** opens a native recording inspection screen. Missing/failed recording read offers a retry and link to existing MOB-11 status/import.
- Per-source recording selection, average and peak BPM, a touch-inspectable trace, sample count and source details. Source samples are **never merged**. Plot preserves gaps greater than 5 seconds; bounded point reduction keeps peak/trough samples for dense traces.
- Component attribution derives stats from the source's samples and server-saved nonoverlapping ranges. If no custom range exists, no range is invented; unassigned samples are not implicitly attributed.
- A time-offset range editor with component selection, add/remove/reset, validation, and saved draft state. It uses backend's `basis` and `revision` on PATCH. HTTP 409 is surfaced as a conflict; no silent overwrite. **Attribution edits never mutate the workout timer.**
- The backend range API now selects the same Health Connect-or-Google Health recording as the standard recording API. Previously Health Connect-only recordings were invisible to range editing. `currentRanges` used by aerobic review now follows that same selected recording.
- The existing Google Health cloud and Health Connect collections remain separate; recording provenance is preserved.

## Automated validation

```sh
cd apps/android
./gradlew :app:lintDebug :app:testDebugUnitTest :app:assembleDebug
cd ../..
pnpm test
```

- `HeartRateAnalysisModelsTest`: source separation, window filters, peak-preserving downsampling, nonoverlapping range validation, offset parsing, basis matching and revisioned request generation.
- `PaideuoApiTest`: authenticated GET recording, GET/PATCH component ranges and payload.
- Backend PocketBase integration: Health Connect-only recording can GET/PATCH ranges, incorrect revisions return 409, another owner cannot read the ranges.

## Physical-device acceptance (not yet performed)

1. Save or import a Heart Connect recording for a completed workout. Open **View workout heart rate**, verify average/peak/sample count against the server and the web chart.
2. Tap different sections of the timeline; timestamps and BPM must reflect actual source samples. Check gaps and sparse/empty sources.
3. For two independent sources, switch between them and verify stats and traces do not combine or retain a previous source's selection.
4. Save two ordered, nonoverlapping component windows and verify stats on Android and the web. Reset the windows and verify the original workout timing did not change.
5. Edit the same ranges from the web while a mobile editor is open; the mobile PATCH must return a visible revision conflict. Reload before a new edit.
6. Edit windows with invalid offsets, overlaps, unknown component keys or ranges outside the recording. Nothing should be persisted.
7. Test Health Connect-only recording with Google Health linked and not linked. The component-range GET and PATCH must use the current selected recording.
8. Test stale recording, changed workout completion timing, permission changes, network loss, account switch, rotation, large fonts and TalkBack. Only the authenticated owner's recording is shown.

## Limitations

- The editing controls use precise start/end text fields rather than draggable timeline handles. The chart itself supports touch inspection. Direct drag adjustment is a separate usability enhancement.
- Component summaries use explicit saved ranges. Default timing sections may be available in the web UI but are not synthesized here from incomplete local cache.
- No offline queue for range mutations: saves require an online revision check, with clear errors rather than unsafe local overwrite.
- Real device acceptance, accessibility and backend integration execution must pass before this PR is release-ready.
