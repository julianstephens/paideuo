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
