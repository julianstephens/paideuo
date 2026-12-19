# Real V2 workout execution (Windows)

This is the first production-shaped Android execution path, not a new synthetic
rehearsal. It uses the existing timer, set recording, aerobic samples, completion
review, Room storage and normal V2 result endpoint.

Runtime access is explicitly scoped to **one owner and one V2-only program**.
The server checks that the program has no V1 schedule, verifies the sealed
publication, and checks authorization again on every completion POST. It never
rewrites sealed snapshot flags. GPP still has a V1 schedule and is intentionally
blocked until the separate cutover PR. Do not delete its schedule to work around
this guard. No change to production deployment configuration is required now.

## Test once with a disposable V2-only program

Use a local dev backend or disposable database copy, not the production DB.
Use the PocketBase admin to create a new active `paideuo_programs` record with
the test athlete as its owner. Do not create a V1 schedule. Note the program
record ID. If you already have a V2-only published program with complete
executable snapshots, use it and skip the authoring calls below.

From PowerShell, with the local backend running:

```powershell
$Base = "http://127.0.0.1:8090"
$Program = "<new V2-only program record ID>"
$Email = Read-Host "Test athlete email"
$Password = Read-Host "Test athlete password" -AsSecureString
$Plain = [System.Net.NetworkCredential]::new("", $Password).Password
$Auth = Invoke-RestMethod -Method Post -Uri "$Base/api/collections/paideuo_users/auth-with-password" -ContentType "application/json" -Body (@{identity=$Email; password=$Plain} | ConvertTo-Json)
Remove-Variable Plain, Password
$Owner = $Auth.record.id
$Headers = @{ Authorization = $Auth.token }
$V2 = "$Base/api/paideuo/programs/$Program/v2"
function Call-V2($Method, $Path, $Body) {
    if ($null -eq $Body) { return Invoke-RestMethod -Method $Method -Uri "$V2$Path" -Headers $Headers }
    Invoke-RestMethod -Method $Method -Uri "$V2$Path" -Headers $Headers -ContentType "application/json" -Body ($Body | ConvertTo-Json -Depth 30)
}
$Prescription = @{
    title="V2 strength workout"; sessionType="strength"; description=""; notes=""
    plannedDurationMin=30; plannedIntensity=$null
    components=@(@{key="strength-a"; name="Pull up"; instructions=""; durationMin=$null; classification="strength"; targets=@{sets=2; reps="5"}})
}
$Model = @{
    modelVersion=2; programKey=$Program; timezone="America/New_York"
    cycles=@(@{key="micro";kind="micro";durationDays=9;position=1})
    instances=@(@{key="micro:1";cycleKey="micro";ordinal=1;startRelativeDay=1;endRelativeDayExclusive=10})
    relativeDays=@()
    tracks=@(@{key="single";temporalBasis="absolute_date";recurrence=@{kind="dates";dates=@("2027-01-06")};prescriptionRules=@(@{key="session";version=1;when=@{date="2027-01-06"};snapshot=$Prescription})})
    contributions=@(@{trackKey="single";ruleKey="session";ordinal=1;prescriptionVersion=1;prescriptionSnapshot=$Prescription})
}
Call-V2 Post "/draft" @{operationId="runtime-draft";model=$Model}
Call-V2 Post "/anchor" @{operationId="runtime-anchor";startLocalDate="2027-01-01";endLocalDate="2027-01-09";timezone="America/New_York"}
Call-V2 Put "/availability" @{operationId="runtime-availability";expectedRevision=0;spec=@{timezone="America/New_York";weekly=@(@{weekday=3;windows=@(@{key="wed";start="17:00";end="20:00";capacityMinutes=120;equipment=@("wall")})});exceptions=@()}}
Call-V2 Put "/composition-bindings" @{operationId="runtime-bindings";expectedRevision=0;bindings=@(@{contributionIdentity="single:session:1";mode="standalone";windowKey="wed";order=0;durationMinutes=90;equipment=@("wall")})}
$Preview = Call-V2 Post "/preview" @{}
if (!$Preview.publication.ready) { throw "Publication not ready" }
Call-V2 Post "/publication/stage-draft" @{operationId="runtime-stage";revisionHash=$Preview.revisionHash}
$Reserve = Call-V2 Get "/execution-reservations/preview" $null
Call-V2 Post "/execution-reservations/reserve" @{operationId="runtime-reserve";expectedStagingHash=$Reserve.stagingHash}
$Publish = Call-V2 Get "/publication/preview-commit" $null
Call-V2 Post "/publication/commit" @{operationId="runtime-publish";expectedFingerprint=$Publish.fingerprint}
Call-V2 Get "/runtime" $null
```

Initially `enabled` must be false. Stop the local backend. In the terminal
that will launch it, set the owner/program IDs recorded above:

```powershell
$env:PAIDEUO_PMV2_RUNTIME_PROGRAM = "<V2-only program record ID>"
$env:PAIDEUO_PMV2_RUNTIME_OWNER = "<test athlete record ID>"
```

Restart the same local backend on loopback using your existing isolation and
data directory. Rebuild Paideuo Dev from this branch and use the same debug
signing key:

```powershell
adb reverse tcp:8090 tcp:8090
Set-Location apps\android
.\gradlew.bat :app:assembleDebug "-PpaideuoDebugOrigin=http://127.0.0.1:8090"
adb install -r ".\app\build\outputs\apk\debug\app-debug.apk"
```

1. Sign in as the test athlete. Settings → Published plans → V2 strength
   program → Start or resume workout. The existing timer opens.
2. Log two actual sets (reps, load where applicable, RPE); review the recorded
   results. Remove the ADB reverse connection before saving.
3. Save the review. It should remain finished and unsynced, with all real sets.
4. Force-stop only Paideuo Dev, restore ADB forwarding, reopen and navigate to
   Today on January 6, 2027. Open the saved workout and press Retry sync.
5. Verify Synced. In PocketBase, inspect the new
   `paideuo_v2_execution_results` row: the real member evidence contains the
   recorded sets, timestamps, and component keys. No V1 completion is created.
6. Reopen the workout and confirm the results. Stop the local backend and
   remove the two runtime environment variables.

This first pass does not support result edits after save, automatic background
completion retries, V2 Health Connect import, server-side result display on a
second device, or V2 Today schedule discovery before a workout is started.
The cutover and consumer PRs will address the GPP authority transition and
ordinary schedule/analysis integration. Do not deploy or activate GPP yet.
