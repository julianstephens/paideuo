# Convert GPP to native V2 in the release pipeline

The normal **Build and Release** workflow applies the journaled migrations
`1760000101_v2_recorded_workouts.js` and
`1760000102_gpp_native_record_conversion.js` against the production volume.
No SQLite commands, SSH session, separate conversion script or database
volume replacement are required.

## Release procedure

1. Sync every training device and resolve offline results before releasing.
   The server cannot detect workouts that have never reached it. Do not
   start a new workout until the release is complete.
2. Publish the release normally (version tag or workflow dispatch). The
   existing PocketBase deployment step detects pending migrations, stops
   PocketBase, makes a verified backup, and applies pending migrations
   using the same PocketBase image and user.
3. The conversion runs transactionally using library modules only; no live
   hook registrations, routes or background jobs run during migration.
   Native publication, dated prescription parity, historical records and
   protected rest are checked before the conversion commits. The stopped
   deployment inspector then verifies the SQLite database and absence of
   obsolete GPP program records before installing current hooks and
   restarting PocketBase.
4. Reopen the clients and sync the updated plan; obsolete planned execution
   IDs are no longer valid. Confirm the native program editor, calendar,
   historical results, weekly review and seven protected rest days.

If migration or stopped verification fails, the existing deployment script
automatically restores the verified pre-release database and restarts the
original service. The release fails rather than deploying incompatible code.
The backup remains on the deployment host; do not attempt a down migration
or roll back after accepting new data without preserving that data first.

## Scope and retry behavior

The data migration targets only program `hy3s0l4xzxla4u4` and the authorized
December 21–27, 2026 rest interval. Installations without this program are
unaffected. A successfully journaled migration is never repeated on subsequent
releases. An already converted stopped-copy candidate is verified and left
alone; an unexpected partially converted target fails closed.

Program identity is retained. Surviving scheduled prescriptions are republished
via the native fixed-day editor. Compatible consecutive cycles share a phase
and explicit repeat assignments. Completed and skipped records retain their
original IDs, observations, component results and available physiological
data under native recorded-workout authority. Absent measurements and timing
remain absent. The raw source evidence is private and immutable, not a
second program authority. Reviews are remapped by exact cycle dates.

Any completed result during the authorized rest interval, pending device
authority, unresolved composition, invalid prescription, mismatched date or
unexpected source evidence stops conversion. Only the specified program's
obsolete schedule, graph and cutover authority are removed. Collection
definitions and unrelated records are retained.

The stopped-copy utility `scripts/pmv2-convert-native.mjs` remains available
for isolated development rehearsals; it is not part of the production runbook.
