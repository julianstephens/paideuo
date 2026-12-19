# PMV2 offline completion rehearsal (Windows)

This is a **synthetic completion protocol rehearsal**, not an executable workout
or production cutover. It uses real reviewed publication identities, the actual
completion validation and durable receipt logic, Android's Room attempt journal,
and the receipt-only drainer. All results are marked rehearsal evidence and
stored in a separate server collection and local origin namespace. No real
result, V1 history, installation identity, or authority is changed. The
production completion endpoint still rejects V1-backed/disabled publications.

## 1. Prepare a separate stopped copy

Keep the successful observation candidate and its Android journal. Before stopping
PocketBase, record the existing GPP owner's paideuo_users record ID from the
observation dashboard. Stop the observation PocketBase process. Run from the repository root in PowerShell
after merging this PR. Substitute your actual observation directory if it
differs. Do not use the production or audited original database.

```powershell
$Repo = (Get-Location).Path
$Observation = "$Repo\data\pmv2-observation"
$Completion = "$Repo\data\pmv2-completion"
if (!(Test-Path "$Observation\pb_data\data.db")) { throw "Observation database missing" }
if (Test-Path $Completion) { throw "Use a fresh disposable completion directory" }
New-Item -ItemType Directory -Force -Path "$Completion\pb_data", "$Completion\pb_hooks", "$Completion\pb_migrations", "$Completion\empty_hooks" | Out-Null
Copy-Item "$Observation\pb_data\*" "$Completion\pb_data" -Recurse -Force
if ((Get-FileHash "$Observation\pb_data\data.db").Hash -ne (Get-FileHash "$Completion\pb_data\data.db").Hash) { throw "Database copy mismatch" }
Copy-Item "$Repo\services\backend\pb_hooks\*" "$Completion\pb_hooks" -Recurse -Force
Rename-Item "$Completion\pb_hooks\google-health.pb.js" "google-health.pb.js.disabled"
Copy-Item "$Repo\scripts\pmv2-completion-rehearsal-migrations\1760000098_v2_rehearsal_results.js" "$Completion\pb_migrations\"
$Exe = "$Completion\pocketbase-completion.exe"
Copy-Item (Get-Command pocketbase.exe).Source $Exe
$Exe
```

As with observation, review remaining copied external integration/background
hooks and keep outbound network blocked for the dedicated executable. From
administrator PowerShell, use the printed actual executable path (replace placeholder):

```powershell
New-NetFirewallRule -DisplayName "Paideuo PMV2 Completion Isolation" -Direction Outbound -Program "C:\path\to\paideuo\data\pmv2-completion\pocketbase-completion.exe" -Action Block -Profile Any
```

Back in the original terminal apply **only** the dedicated rehearsal migration
with empty hooks. Do not add this migration to normal backend migrations, and
do not copy an active SQLite database.

```powershell
& $Exe migrate up --dir="$Completion\pb_data" --migrationsDir="$Completion\pb_migrations" --hooksDir="$Completion\empty_hooks" --automigrate=false
if ($LASTEXITCODE -ne 0) { throw "Rehearsal migration failed" }
```

Set the two exact hashes previously used for the successful observation
rehearsal, plus the GPP program and original owner record ID (from the observation
PocketBase admin dashboard, not the superuser ID). All four values are required.
The server also checks the actual TCP peer is loopback, not a forwarding header.
Do not run the candidate behind any proxy.

```powershell
$env:PAIDEUO_PMV2_OBSERVATION_PUBLICATION_HASH = "<reviewed migrationPublicationHash>"
$env:PAIDEUO_PMV2_OBSERVATION_HISTORY_HASH = "<reviewed reviewedLegacyHistoryHash>"
$env:PAIDEUO_PMV2_COMPLETION_REHEARSAL_PROGRAM = "hy3s0l4xzxla4u4"
$env:PAIDEUO_PMV2_COMPLETION_REHEARSAL_OWNER = "<paideuo_users record id>"
& $Exe serve --http=127.0.0.1:8090 --dir="$Completion\pb_data" --hooksDir="$Completion\pb_hooks" --migrationsDir="$Completion\pb_migrations" --automigrate=false --hooksWatch=false
```

Leave it running. The existing observation guard verifies the exact candidate,
including zero real V2 results, on every rehearsal request. The separate
rehearsal table is not considered real result evidence. No environment value
changes publication authority.

## 2. Build and install the debug app

In another PowerShell terminal:

```powershell
Invoke-RestMethod http://127.0.0.1:8090/api/health
adb devices
adb reverse tcp:8090 tcp:8090
Set-Location C:\path\to\paideuo\apps\android
.\gradlew.bat :app:assembleDebug "-PpaideuoDebugOrigin=http://127.0.0.1:8090"
adb install -r ".\app\build\outputs\apk\debug\app-debug.apk"
```

Use the same signing key and existing Paideuo Dev installation. Never clear the
local journal or uninstall either app to make counts match. Sign into the
same candidate owner. Settings → Published plans → GPP → Offline completion
rehearsal. The observation panel remains separate. Use only one test
installation for this disposable copy; if there is existing completion
rehearsal evidence, preserve and reconcile it instead of forcing a zero baseline.

## 3. Offline persistence and normal completion

1. **Inspect completion journal**: fresh completion namespace has 0 local attempts.
2. **Prepare next test completion (online)**: selects the first unused sealed
   execution deterministically and prepares a synthetic marker for every
   published member. No local attempt or server receipt is created yet.
3. In PowerShell run `adb reverse --remove tcp:8090`. Keep the app open.
4. **Save prepared completion locally**: expect local 1, pending 1, latest pending.
   Record the payload SHA-256. This writes Room with no network call.
5. **Submit or replay latest completion** while disconnected: expect failure;
   inspect journal, confirm same digest and pending count.
6. Run `adb shell am force-stop cloud.cyborgdev.paideuo.dev`, restore
   `adb reverse tcp:8090 tcp:8090`, reopen and navigate to the same program.
   Inspect journal: local 1, pending 1, same SHA-256.
7. **Submit or replay latest completion**: expect accepted, pending 0.
8. Press it again: expect replayed, same digest, no new attempt.
9. **Inspect completion receipt parity**: server 1, acknowledged 1, pending 0,
   unmatched 0, server-only 0 and unverifiable 0.

## 4. Deterministic acknowledgement-loss and receipt-only drain

1. **Prepare next test completion (online)**, then **Save prepared completion
   locally**. Expect local 2, pending 1; record the new digest.
2. **Submit and discard acknowledgement** with network connected. The normal
   transactional fixture write commits, and the client validates the response
   but intentionally discards it before Room acknowledgement. Expect the
   explicit discarded-acknowledgement message, local 2, pending 1.
   This models acknowledgement loss at the client persistence boundary;
   it is not a TCP response-drop experiment.
3. Force-stop only Paideuo Dev, reopen and inspect; pending 1, same digest.
4. **Inspect completion receipt parity**: server 2, acknowledged 1, matched
   pending 1, unmatched/server-only/unverifiable 0.
5. **Drain matching completion receipts**: newly acknowledged 1, pending 0,
   same digest; server 2, acknowledged 2. Only receipt parity requests are
   made, never a completion POST. Press again: newly acknowledged 0.
6. **Submit or replay latest completion**: replayed, counts and digest unchanged.
7. **Verify conflict rejection**: three HTTP 409 responses (same operation with
   different evidence, stale snapshot hash, foreign execution identity).
   Local journal and server parity must remain unchanged.

## 5. Collect evidence and stop

Record screenshots of baseline, offline save, process restart, accepted/replayed
submission, acknowledgement discard, parity before/after drain, repeated drain,
and conflict rejection. On the candidate admin dashboard verify
`paideuo_v2_rehearsal_results` has 2 receipts for a fresh run and
`paideuo_v2_execution_results` has 0. Ordinary observation reconciliation
must still refer only to the original observation evidence; never count the
synthetic completion namespace as real workout evidence.

Stop PocketBase; remove all four environment variables and ADB forwarding.
Remove the firewall rule **after** stopping the process.

```powershell
Remove-Item Env:\PAIDEUO_PMV2_OBSERVATION_PUBLICATION_HASH, Env:\PAIDEUO_PMV2_OBSERVATION_HISTORY_HASH, Env:\PAIDEUO_PMV2_COMPLETION_REHEARSAL_PROGRAM, Env:\PAIDEUO_PMV2_COMPLETION_REHEARSAL_OWNER -ErrorAction SilentlyContinue
adb reverse --remove tcp:8090
# Administrator PowerShell:
Remove-NetFirewallRule -DisplayName "Paideuo PMV2 Completion Isolation"
```

Preserve the private
disposable candidate and local journal for review; share only sanitized
aggregate evidence. Do not promote the candidate or remove any legacy data.

Passing verifies isolated transport, durable exact completion-receipt handling,
application-level lost acknowledgement and receipt draining using synthetic
component markers. It does not verify real athlete workout recording, actual TCP
response-loss timing, complete device enrollment, semantic parity of arbitrary
workout result types, or production offline sync/cutover authority.
