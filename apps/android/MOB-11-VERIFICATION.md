# MOB-11 — Heart-rate sync status, retry and diagnostics

MOB-11 complements the **manual** Health Connect import delivered in MOB-10. It reuses the existing Google Health `GET/POST /api/paideuo/v1/google-health/workouts/{id}/check` contract and does not add a timer, polling service, new storage, or automatic local import.

## Delivered

- Open **Heart-rate sync and diagnostics** from a completed and synchronized workout overview.
- Load the server's authoritative cloud check, saved recording metadata, original last attempt outcome, and optional next automatic cloud retry time. **Refresh status** uses GET; **Check Google Health again** uses POST only after the user taps it.
- Keep the no-samples/waiting outcome separate from connection failures, revoked/denied permissions, incomplete pagination, oversized recordings, missing/invalid workout timing, provider configuration problems, and existing/stale saved recordings.
- Display the saved provider, sample count, source packages and stale flag; a cloud failure does not imply the saved Health Connect recording was deleted or that Wahoo never recorded.
- Report local Health Connect SDK availability and Heart Rate permission separately from the Google Health cloud connection. Local Exercise permission remains optional. The existing import screen provides consent, preview, and explicit upload.
- Prevent cloud retry when the server reports no connection, missing eligibility, unavailable service, or a current saved recording. Both actions are account-scoped and require the existing session.

## Verification

```sh
cd apps/android
./gradlew :app:lintDebug :app:testDebugUnitTest :app:assembleDebug
```

Automated coverage:
- `HeartRateSyncStatusTest`: waiting versus permission failure, unavailable provider, incomplete/failed requests, stale/fresh recording, source information, and no previous attempt.
- `PaideuoApiTest`: authenticated GET for status and explicit POST for retry.

Device acceptance (not yet run):
1. Open a **synced** completed workout and select **Heart-rate sync and diagnostics**. Refresh; inspect the saved source, sample count and last attempt.
2. A workout with **empty** cloud check should say data not yet available; no zero-valued chart or permanently absent conclusion.
3. Tap **Check Google Health again** and confirm exactly one POST, disable while the request is in flight and display the returned outcome. Verify offline request errors can be retried manually, without silently clearing a saved recording.
4. Exercise cloud permission denial, disconnected OAuth, unavailable service, incomplete request, and oversized response. The screen must distinguish these from normal waiting.
5. Check an existing fresh Health Connect recording with an empty/stale Google Health check. Ensure the saved local recording remains visible and no destructive cloud retry is prompted.
6. Open Health Connect import from diagnostics, grant/deny/revoke Heart Rate permission, and return using Android Back. Check that cloud connection status is not treated as local permission status.
7. Validate TalkBack, large fonts, activity recreation, account switch, and foreground/background transitions. Ensure status is fetched for the signed-in owner only.

## Deliberate boundaries

- No native heart-rate chart, component attribution/range editor, or timeline editing (MOB-12).
- No background Health Connect import, remote permission management, or automatic cross-provider reconciliation.
- The cloud API does **not** expose a definitive unsupported-data-type indicator. Neither an empty response nor missing samples are labeled as unsupported; the Android UI reports SDK availability/permission independently, and the import screen lets the athlete inspect available data.
- A Google Health reconnect action remains in **web Settings**. Android cannot grant server-side OAuth access directly in this ticket.
- The device acceptance matrix is not a claim of successful hands-on testing.
