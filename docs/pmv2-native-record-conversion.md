# Convert a migrated program to native V2

Maintenance command for a single active migrated program. It builds a new
PocketBase data directory, never modifies the source, and uses the normal
native phase authoring, publication and activation authority. It is not a
live database migration or a general-purpose import endpoint.

## Procedure

1. Deploy the schema and application from this change, or stage the same
   release against a stopped backup. Sync every device, resolve offline
   results, and stop all PocketBase writers.
2. Retain a verified, complete stopped backup (database, storage and auxiliary
   files). Use the same PocketBase binary as production and Node 24.
3. From the repository root, run:

       node scripts/pmv2-convert-native.mjs \
         --data-dir /path/to/stopped/pb_data \
         --candidate-dir /path/to/new/pb_data \
         --program hy3s0l4xzxla4u4 \
         --pocketbase /path/to/pocketbase \
         --confirm-stopped-and-synced

   The candidate directory must not exist. The default protected rest interval
   is 2026-12-21 through 2026-12-27; override both dates for another seven-day
   interval. Do not pass the confirmation flag with unsynchronized devices.

4. Review the counts. Start the candidate on an isolated instance with the
   release's ordinary hooks and migrations. Verify the native program editor,
   calendar, historical results, review, and seven protected rest days.
5. With production still stopped, replace the data volume with the verified
   candidate. Retain the original independently for rollback. Restart clients
   with a fresh sync; obsolete planned execution IDs are no longer valid.
   Never roll back after accepting new data without first preserving it.

## Semantics

Program identity is retained. All surviving scheduled prescriptions are
republished by the native fixed-day editor. Compatible consecutive cycles
share a phase and explicit repeat assignments. New execution IDs identify
future prescriptions. Completed and skipped records retain their original IDs,
observations, component results and available physiological data with native
recorded-workout authority. A record of a workout is not a fabricated device
attempt: absent measurements and timing remain absent. The raw source evidence
is stored privately under the immutable native record; it is not a second
program authority. Reviews are remapped by exact cycle dates.

The authorized rest interval has no planned workouts. Any completed result in
that interval stops conversion rather than destroying evidence. Pending device
authority, unresolved composition, invalid prescriptions, mismatched dates and
other unexpected source evidence also stop conversion.

Only the specified program's obsolete graph, schedules and cutover authority
are removed. Collection definitions and unrelated records are not dropped.
The final candidate must pass SQLite integrity and foreign-key checks, native
activation, dated prescription parity, and rest verification. A failed candidate
is not deployable. Retain the source and remove the failed candidate before a
retry. The offline migration journal entry is intentionally irreversible; restore
the stopped backup rather than running a down migration.
