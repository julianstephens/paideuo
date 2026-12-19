# PMV2 migration observation rehearsal

This is an evidence-only development path for a migrated program that still has its V1 calendar. It does not grant execution, completion, offline sync authority, or cutover readiness.

Prerequisites:

- A successful stopped-copy candidate history rehearsal and semantic parity audit, with no blockers.
- A separate disposable copy of that candidate (including storage). Preserve the audited original unchanged.
- An isolated development instance. Do not configure this on production; isolate network access and disable external integrations/background sync so copied credentials cannot contact production services. Use a separate test device/app installation and account credentials.

Set these server-process environment variables to the reviewed values from the candidate audit:

```sh
export PAIDEUO_PMV2_OBSERVATION_PUBLICATION_HASH='<migrationPublicationHash>'
export PAIDEUO_PMV2_OBSERVATION_HISTORY_HASH='<reviewedLegacyHistoryHash>'
```

Absent both variables, the existing V1-schedule rejection remains. Incorrect or partial configuration fails closed. With both configured, device declaration and queue observation contexts can operate only on the scoped, complete, rederived migration publication and history/claim partition. The guard compares dated legacy workout fields and snapshots to archived source rows and rejects unexpected V2 execution results. It does not replace the stopped-copy semantic audit or detect every change to arbitrary legacy evidence.

Use existing device diagnostic routes on the isolated copy to declare the test device, retrieve the publication fingerprint, and report its observed queue. Verify replay and stale fingerprint rejection, and verify that all relevant readiness/execution/completion flags remain false and offline authority remains unverified. The queue fingerprint is the existing device inventory fingerprint, not the migration publication hash configured above. Do not fabricate device evidence to clear the queue. Remove the environment variables and restart the instance to restore the default V1-schedule rejection; discard the observation copy when finished.

No database migration, new execution attempt, result, or legacy calendar mutation is introduced by the guard. Device observations themselves persist on the disposable copy. Consumer parity, arbitrary JSON/cue semantics, real Android offline reconciliation, and cutover/rollback remain separate gates.

## Android device observation runbook

Use a separate stopped copy of the audited candidate, never the audited original or a production database. Configure the two reviewed environment hashes above in the disposable PocketBase process only. Run PocketBase on loopback port 8090 with automigration disabled, using the current hooks and a separate empty migrations directory. Disable external integration cron/hooks (including `google-health.pb.js`) in a copied hooks directory and block outbound access from the candidate server. Do not expose the server to the LAN. Use test-only credentials on the copied server, and preserve the installed production app and its data.

From the repository root, on a USB-debugging-authorized test phone:

```sh
adb reverse tcp:8090 tcp:8090
cd apps/android
./gradlew :app:assembleDebug -PpaideuoDebugOrigin=http://127.0.0.1:8090
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

For native Windows PowerShell, the equivalent build/install commands are:

```powershell
adb reverse tcp:8090 tcp:8090
Set-Location apps/android
.\gradlew.bat :app:assembleDebug "-PpaideuoDebugOrigin=http://127.0.0.1:8090"
adb install -r ".\app\build\outputs\apk\debug\app-debug.apk"
```

An emulator can use `http://10.0.2.2:8090` instead. The rehearsal controls are absent in release builds and hosted-origin debug builds. The debug app has a separate application ID; do not uninstall or clear a device with outstanding evidence.

Sign into the disposable candidate in Paideuo Dev. Open Settings → Published plans and select the migrated program.

1. Inspect local journal. Confirm and record the actual pending V2 attempts and account-wide legacy workout/measurement/nutrition/log inventory; do not clear or manufacture evidence.
2. Declare this installation twice. The second receipt should report replay, without creating another identity. Inspect server reconciliation and record the declared/reported counts and issue codes.
3. Save queue observation. A fresh installation should show sequence 1, acknowledged false. The save performs an online preflight but no observation POST.
4. Stop only the disposable server (or remove the ADB reverse mapping), leaving the app open. Send or replay saved observation; it should fail. Inspect local journal without network: same sequence, still unacknowledged. Do not advance the sequence or wipe local data.
5. Restore connectivity. Reopen the debug app after a process stop if needed, select the same program and inspect the local journal again. The installation and sequence must persist. Send the saved observation. It must now be acknowledged with the original sequence.
6. Send or replay again, without saving a new observation. The server should report replay and the local sequence/count must remain unchanged. Inspect server reconciliation: one matched acknowledged report, no unmatched or server-only reports for a fresh candidate/test installation. Existing observations must be accounted for rather than discarded.
7. Save again: sequence advances by exactly one and is unacknowledged. Send and inspect again. Check that both reports match their receipts. Record the exact counts, any observed failures, and reconciliation issue codes. The complete-device-enrollment blocker must remain visible.

This tests real installation identity, durable observation persistence, interrupted transport, exact replay and read-only receipt comparison. It does not simulate a pending workout completion, verify all installations, prove a server-commit/client-ack interruption, or exercise the receipt-only drainer. Those are separate gates. Do not infer offline authority from an empty local queue. All execution/completion/cutover flags remain disabled. Stop the disposable server and remove the observation environment variables afterward; retain only the reviewed, non-sensitive evidence needed for the next gate.

## Troubleshooting a failed declaration

Rehearsal actions show the action name, HTTP status and an allowlisted protocol error when available, or a fixed local/network/validation failure category. Raw response bodies, exception text, credentials and journal identifiers are not displayed. If declaration returns HTTP 400, inspect the PocketBase request log and record the action and status. Older Android builds omitted required V2 request discriminators; rebuild the fixed debug APK with the same signing key and install it with `adb install -r`. Retry the same declaration, without clearing data, regenerating identity, editing the candidate or bypassing the migration guard. If a signature mismatch prevents an in-place update, stop and preserve the existing installation evidence before proceeding.

After the observation rehearsal succeeds, preserve its evidence and follow the separate [offline completion rehearsal (Windows)](pmv2-offline-completion-rehearsal.md). It uses isolated synthetic receipt storage and does not enable real V2 completion.
