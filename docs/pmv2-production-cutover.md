# GPP cutover: offline native migration

The activated GPP program uses sealed V2 prescriptions and completion receipts
in the ordinary calendar, Android Today, and metrics. Merging the consumer
change is not a production activation. Complete the smoke test below before
reopening access. No further synthetic rehearsal or manually
transcribed migration hashes are required. This is the supported operator runbook; earlier staged rehearsal documents are superseded.

## 1. Before the maintenance window

- Deploy/build a compatible backend and Android client in a local disposable
  environment first. Complete the real workout smoke test from
  [pmv2-runtime-smoke.md](pmv2-runtime-smoke.md).
- Ensure every device is online; finish or abandon in-progress workouts and
  retry all pending completions until acknowledged. Inspect the ordinary
  Android workout queue. There is no automatic discovery of offline devices;
  this is an explicit operator assertion, not a claim of server verification.
- Prevent all user access and scheduled/import/Health Connect jobs during
  cutover. Stop PocketBase and any process touching its data or storage.
- Keep a complete, independent, access-controlled backup of the stopped
  production data directory (including configuration and storage). Verify it
  opens in a disposable environment. Keep the original untouched.
- Use the current stopped data directory, not an earlier December rehearsal. If SQLite has uncheckpointed WAL
  data, create a consistent standalone backup first; never delete sidecars to
  bypass a check. Use Node 24 and PocketBase 0.40.1 on PATH.

## 2. Preferred in-place conversion

Run from the repository root with Node 24 and the exact production PocketBase
binary. The default dry run only opens isolated temporary copies; it never
opens the live SQLite database. The apply operation first creates an independent
complete stopped backup and uses a separate working source, so the rollback
copy remains untouched. Leave space for the working copy and the full backup.

```sh
node scripts/pmv2-migrate-in-place.mjs \
  --data-dir /path/to/pb_data --program <program-id> \
  --pocketbase /absolute/path/to/pocketbase --confirm-stopped-and-synced

node scripts/pmv2-migrate-in-place.mjs \
  --data-dir /path/to/pb_data --program <program-id> \
  --pocketbase /absolute/path/to/pocketbase --confirm-stopped-and-synced \
  --apply --backup-dir /path/to/new-stopped-backup
```

In Docker, stop the serving container and mount its data volume exclusively in
a maintenance container with Node 24 and the same PocketBase binary. Mount the
full repository separately and place the backup on persistent host storage.
Verify the backup path is new and outside the data directory. Do not delete
SQLite sidecars; checkpoint and close all writers before proceeding.

The dry run and apply must both pass verification. The apply report must have
`productionDatabaseModified: true`, `productionDatabaseReplaced: false`,
`v2AuthorityPersisted: true`, and `v1WritesFenced: true`. Verify the published and
legacy counts against the current source. Audit hashes from independent runs
need not be identical. If apply fails after backup creation, keep PocketBase
stopped and restore the entire backup before retrying. This command is one-time;
never rerun it on an already activated program. Do not replace the data.db file
when using the in-place path.

### Alternative: generate a stopped candidate (Windows PowerShell)

Run from the repo root. Replace the backup path and program ID if applicable.
The following copies assume the source backup already contains a standalone
data.db without sidecars. Empty storage directories are valid only when the
source truly has no attachments; preserve all attachment paths otherwise.

```powershell
$Backup = 'C:\private\paideuo-stopped-backup'
$Work = 'C:\private\pmv2-cutover'
$Program = 'hy3s0l4xzxla4u4'

New-Item -ItemType Directory -Path $Work -ErrorAction Stop
Copy-Item -Recurse "$Backup\storage" "$Work\source-storage"
Copy-Item -Recurse "$Backup\storage" "$Work\candidate-storage"
Copy-Item "$Backup\data.db" "$Work\source.db"
Copy-Item "$Backup\data.db" "$Work\candidate.db"

node scripts/pmv2-production-cutover.mjs `
  --snapshot "$Work\source.db" `
  --candidate "$Work\candidate.db" `
  --program $Program `
  --source-attachments "$Work\source-storage" `
  --candidate-attachments "$Work\candidate-storage" `
  --output-dir "$Work\activated" `
  --confirm-stopped-and-synced

if ($LASTEXITCODE -ne 0) { throw 'Cutover failed; do not deploy the output.' }
```

The command uses the exact same migration and independent semantic audit as
the prior rehearsals, derives the dependent hashes automatically, and requires
the two source DB files to be byte-identical. It creates a new output directory
and never changes either input. After the semantic audit, it removes empty migration-only observation collections (see below), checks retained records and fields against their pre-cleanup fingerprints, and adds one private program/owner authority
record plus database-level V1 fences in a single transaction. Existing V1
records and immutable publication flags stay unchanged. The compatible consumer selects V2 only for activated programs; other programs retain V1. The result must contain `v2AuthorityPersisted: true` and
`v1WritesFenced: true`, and list `retiredObservationCollections`. Compare published/history counts with the **fresh**
source; do not require the old 154/68 counts.

A failed output is not usable. Fix the reported stage locally and use a new
directory. Do not rerun migration or semantic auditing against an activated
output (its new authority row is intentionally outside the rehearsal's
additive inventory).

### Collection cleanup

The migration commands remove five device-observation collections that were
used to assess migration readiness but never grant real execution authority:

- `paideuo_v2_device_sync_reports`
- `paideuo_v2_device_registry`
- `paideuo_v2_device_lifecycle`
- `paideuo_v2_device_credentials`
- `paideuo_v2_device_roster_assertions`

The separate synthetic `paideuo_v2_rehearsal_results` collection is also
removed if present and empty. The rollback backup remains untouched. The cleanup refuses
to proceed if **any** of these collections contains records (including records
for other programs), or if retained collections depend on them. If this occurs,
stop and reconcile the observation evidence from the backup; do not delete rows
to force activation.

The command retains all V1 historical, nutrition, recovery, measurement and
integration collections, as well as the V2 authoring graph, revision ledger,
staging, reservations, publication seals, identity claims, historical evidence,
actual completion receipts and cutover authority. Empty authoring/staging
tables are not redundant: current draft and publication paths use them.

Observation schemas and historical migrations remain available for disposable
regression tests. On the activated output the observation API returns 403;
the Android app no longer includes interactive synthetic rehearsal panels.
Neither Android installation identity files nor local Room rows are erased.
The retirement migration is recorded only on the stopped output; do not replay
old collection creation migrations or add rehearsal storage to production.

## 3. Local smoke test and final deployment

Use a separate copy of the activated output for local testing, so local smoke
results never enter production. Serve with the current repo hooks, migration
74 applied, and the same isolated backend settings as previous rehearsals.
For a restored collection-import schema, use an empty migrations directory
when serving the already migrated candidate. `--automigrate=false` alone
does not prevent replay of old migration files.

```powershell
# Set this to a separate copy of the activated output.
$TestData = "$Work\activated-test"
$EmptyMigrations = "$Work\serve-migrations"
New-Item -ItemType Directory -Path $EmptyMigrations -ErrorAction Stop
pocketbase serve --http=127.0.0.1:8090 --dir="$TestData" --hooksDir="services/backend/pb_hooks" --migrationsDir="$EmptyMigrations" --automigrate=false
```

For a USB-connected Android dev build targeting the Windows host's local
PocketBase (localhost:8090), run `adb reverse tcp:8090 tcp:8090` before the
smoke test. Keep your existing external integration isolation settings. For
production, likewise do not replay V1 migration history against a restored database.

Remove temporary runtime/observation/completion-rehearsal environment variables.
Sign in as the owner on Android and open Today, navigating to a migrated planned
workout if necessary. Start online, perform a workout, disconnect before
finishing, finish and reconnect, and retry sync. The same completion must be
acknowledged once. Confirm Settings > Published plans shows completion and
that the web calendar shows the actual duration, notes and component results
once. Verify analysis and program compliance/training load include the result,
and retained historical workouts are read only. Runtime must work without
environment opt-in. New V2 starts require a network connection; offline
completion/retry uses the existing local V2 journal. V2 rescheduling, skipping,
editing and HR import are not enabled by this cutover. A V1 attempt to skip, reschedule or complete a migrated
workout must return a conflict. One-off workouts and unrelated programs stay
writable. Verify history, nutrition and recovery records remain present.

For the alternative stopped-candidate path only, after CI and the disposable-copy
client smoke test pass and while production is still stopped, verify the source
backup matches the stopped production data.db hash and storage, and verify no
changes occurred since taking it. Preserve the entire original production
directory. Put the candidate data.db and storage in the appropriate data directory,
preserving other production support files/settings. For the in-place path the
production data is already migrated; do not copy a candidate over it.
Do not copy temporary rehearsal migrations or enable rehearsal variables.

### Deploy with the existing Build and Release workflow

Before creating or pushing the production release tag, set the repository
Actions variable `PB_SKIP_SCHEMA_SYNC` to `true` (Settings > Secrets and
variables > Actions > Variables). The release will still build the signed APK,
build/deploy changed web assets, copy backend hooks and restart PocketBase, but
will skip the collection import. Do not run a release with schema import
against the activated candidate: its schema and SQLite fences were installed
by the stopped-copy conversion, not the V1 collection export.

Keep production access blocked and PocketBase stopped until the chosen
migration path has succeeded. Create the normal GitHub release/tag from the compatible, tested
commit containing this workflow change. Verify that the workflow reports the
explicit schema bypass, synchronizes the hooks, restarts PocketBase, and
successfully deploys the web build and uploads the signed APK. Confirm the
production hooks volume contains the deployed .pb.js files; /api/health alone
only proves the base PocketBase API is alive. Protected program discovery,
V2 published-program discovery and runtime routes must return 401/403 to an
unauthenticated request rather than 404. On an existing
release tag, manual dispatch can also set `skip_schema_sync` (and force the
web and hook deployments if needed); it must target the release tag for the
APK upload. A dispatch checkbox cannot protect an earlier tag-triggered run,
so set the repository variable first.

Leave the variable enabled for subsequent releases until schema changes have
been explicitly reviewed and tested against an activated copy with its fences
intact. This bypass does not apply any new schema changes; do not deploy code
that needs unapplied schema changes. Verify runtime and the client smoke test
before reopening access. Older V1 clients cannot write migrated workouts even
if still cached.

## Rollback

Before accepting new production writes, stop the new backend, restore the
whole pre-cutover backup and the prior compatible app/backend version and
restart. Do not delete the authority record, edit a sealed snapshot, remove
the SQLite fences or run migration down as a substitute for restoring the
backup. Once V2 completions or other new production writes have been accepted,
restoring the old copy loses those writes; stop and reconcile/export those
changes before any rollback. This PR does not automate reverse migration.

V2 runtime authority is deliberately distinct from snapshot flags. The
temporary V2-only smoke-test environment scope still requires no V1 schedule.
The persisted path requires the migrated publication, correctly scoped owner,
verified migration seal, and matching historical partition. Activation is
offline-only and available to a single program per conversion; additional
programs or ongoing published-plan revisions are not covered by this cutover.
