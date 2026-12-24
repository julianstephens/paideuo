# Production deployment and forward schema upgrades

The production GPP program is already activated. The one-time V2 cutover is
not part of an ordinary release. Do not rerun the cutover, recreate retired
observation collections, remove SQLite V1 fences, or replay all historical
migrations against the restored production database.

## Normal releases

Keep the repository Actions variable `PB_SKIP_SCHEMA_SYNC=true` for the
activated database. Manual release dispatch may also set `skip_schema_sync`.
The legacy collection importer refuses any database containing the V2 cutover
authority collection, even if it has no records. Collection imports can rebuild
tables and cannot preserve the database-level authority fences by assumption.

Every Build and Release run compares the committed schema sources (the export
and all backend migration files) against a reviewed full commit SHA. The
initial default is the source revision used for the original production V2
conversion. The optional `PB_REVIEWED_SCHEMA_REF` Actions variable advances
this baseline after a separately reviewed schema upgrade. This gate runs
before building or publishing release artifacts, even when schema import is
skipped. It is a source comparison, not proof of the live database schema.

Hooks are copied to the existing writable `/app/pb_hooks` volume when changed
or forced. Every shipped file is hashed and checked in the container before
restart. Existing unrelated files are not deleted. The release verifies
PocketBase health and protected program, calendar, attention, V2 discovery,
runtime and Measurements routes using anonymous JSON responses. A base health
response or an HTML 403 from an edge proxy is not enough. These checks also
run when no hooks changed. Web deploy and signed APK release wait for
successful hook/route verification. These anonymous checks are route
registration guards, not authenticated functional smoke tests.

## Future schema changes

Use forward-only, explicitly reviewed PocketBase migrations. Never edit an
already applied migration. A changed schema source blocks the release until
reviewed and applied; a code-only PR should not advance the baseline.

1. Identify the previously deployed schema source commit and the exact intended
   release commit. Review the diff in
   `services/backend/pb_migrations` and `services/backend/paideuo-collections.json`.
   Use new migration files for the actual native change; do not use the export
   to update an activated database.
2. Make and verify a complete independent stopped production backup (database,
   attachments, settings). Resolve pending device writes first. Use the same
   PocketBase version as production and isolate any rehearsals from external
   integrations. Preserve the backup unchanged.
3. Restore another disposable copy. Apply **only the explicitly reviewed new
   migration files**, copied into a fresh migration directory, with matching
   dependency helpers if required. For example, with paths already verified:

   ```sh
   /path/to/production-compatible/pocketbase migrate up \
     --dir=/path/to/disposable/pb_data \
     --migrationsDir=/path/to/new-reviewed-migrations \
     --hooksDir=/path/to/reviewed-migration-helpers \
     --automigrate=false
   ```

   Do not point the command at the repository's complete historical migration
   directory. The example assumes the new migrations and helpers have been
   specifically reviewed and copied; it is not a general migration runner.

4. Verify SQLite integrity, collection/field changes, persisted authority, V1
   trigger fences, history, unrelated applications and unchanged retained
   evidence. Confirm retired observation collections are still absent. Smoke
   test real program reads and offline completion receipt retry with compatible
   clients. Record the verification and exact reviewed release commit.
5. Stop production and all writers, take a fresh rollback backup, and repeat
   the reviewed native upgrade using the production-compatible binary and
   migration set. Verify before restarting; on failure restore the entire
   stopped backup instead of retrying partially applied state.
6. Only after the live upgrade has been verified, set the repository Actions
   variable `PB_REVIEWED_SCHEMA_REF` to the full reviewed source commit and
   run the release for that commit or a descendant with identical schema
   sources. Keep the legacy schema sync bypass enabled. Verify release
   manifest, API route checks and an authenticated client smoke test.
   If the upgrade requires maintenance, keep the application inaccessible
   until compatible hooks and clients are deployed.

The source-baseline variable is an operator assertion of completed review and
application; it is not automatic database attestation. Do not advance it just
to bypass a release failure. A rollback after accepting new writes requires
reconciliation of those writes; restoring an old backup alone loses data.

## V2.0 reviewed forward upgrade

The release now requires the native-schema bypass and verifies the live
collection schema over the authenticated PocketBase API before building or
deploying release artifacts. It does not perform a collection import. The API
check cannot inspect raw SQLite indexes or fences; the stopped-copy rehearsal
is required independently. It also cannot prove that the public origin and
SSH target are the same server; verify that mapping in the deployment record.

For this release, the reviewed forward sequence is 0075–0079, 0099 and 0100.
The following helper accepts only those exact migration file hashes, requires
an activated V2 database and consistent forward migration journal, stages only
the pending suffix, and checks existing records, schema objects, authority
fences, retired observation storage and publication uniqueness indexes:

```sh
node scripts/pmv2-forward-upgrade.mjs --disposable-stopped-copy \
  /path/to/restored/pb_data /path/to/production-compatible/pocketbase
```

Run this only on a disposable, independently restored and stopped copy, never
on the only production data directory. The flag is an operator assertion, not
proof the directory is disposable or that all writers are stopped. Preserve
the backup. An interrupted or failed run may leave partially applied changes:
discard the copy. Capture the successful output, review the listed migration
hashes, and retain the exact release SHA. Once rehearsed, follow the stopped
production upgrade and rollback steps above with the identical reviewed
migration set; the helper is deliberately not invoked by the deployment job.

## V2.0 release acceptance record

Record the release SHA, backup and rehearsal result, deployed hook manifest,
live-schema and protected-route result, web version, Android APK version and
device/OS. The following checks require a signed-in test account and a physical
Android device; automated CI is not a substitute.

- Web: create or reuse a native draft, publish and activate, verify selected
  revision, calendar and full-day prescription; check retained migrated history.
- Android: verify Today and Training Menu agree with the selected day and AM/PM
  ordering, download a native session, go offline, complete and restart the app.
- Reconnect: synchronize exactly once, retry the receipt, verify completed
  prescription and execution evidence in Android and web. Confirm no duplicates.
- Verify supported heart-rate capture/import and review, including missing-data
  behavior; verify a standalone workout and migrated workout remain readable.
- Review native workload/analysis and history with the correct program scope;
  do not treat deferred native aerobic benchmark history, advanced workload
  attribution or explicit recovery outcomes as implemented acceptance criteria.
- Confirm no legacy collection import or retired storage resurrection occurred,
  and keep rollback backup until sign-off.

Any failure in existing V1 functionality or device execution is a release
blocker. Record deferred capabilities separately; do not close production or
physical-device acceptance issues solely because the PR checks passed.
