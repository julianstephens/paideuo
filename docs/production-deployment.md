# Production deployment

Push a version tag to trigger the existing Build and Release workflow. The
production V2 cutover is complete; it is not part of ordinary releases.
Do not rerun the cutover or replay historical migrations.

## Normal release

The existing PocketBase SSH deployment credentials and container name are used
for every tagged release. No reviewed schema ref, manual import, or candidate
database is required.

The release checks the live migration journal on the PocketBase host before
deploying hooks. A small public Python Alpine helper image, pulled automatically
if absent, reads SQLite through the existing Docker data volume; database
contents and backups never leave the VPS. The production container must expose
its persistent data at `/app/pb_data` and hooks at `/app/pb_hooks`, as in the
existing deployment. The migration process uses the existing container's image,
PocketBase executable and user. No new deployment secrets are required.

- Legacy databases retain the scoped collection merge and the existing
  `PB_SKIP_SCHEMA_SYNC` / `skip_schema_sync` options.
- A database containing the V2 cutover authority collection never uses the
  legacy JSON importer. Native migration synchronization is unconditional,
  including when legacy synchronization is skipped.
- Only committed migration files after the original cutover baseline
  (`1760000074`) are eligible. The live migration journal selects pending files
  regardless of whether they changed since the preceding tag.
- If none are pending, the existing hook change detection and restart behavior
  applies. If there are pending migrations, the workflow stops PocketBase,
  takes a local backup, runs only pending migrations with isolated empty hooks,
  verifies the journal and known schema effects, copies current hooks, and
  starts the existing container.
- Web deployment and APK publication continue to depend on the backend job.

## PocketBase timezone readiness

Native publication previews and commits must resolve the stored IANA timezone
to a verified local civil date. A recognized timezone name can be saved in a
draft even if PocketBase cannot load the corresponding runtime data. Without
tzdata, PocketBase may silently substitute UTC. Publication and review
operations deliberately fail closed with HTTP 503 in that case.

Every release verifies the running PocketBase process using
`GET /api/paideuo/health/timezones` after hooks are deployed and the container
is running. It checks named-zone conversions on both sides of a DST boundary
and in a second region. The endpoint returns only `{"timezoneReady":true}`
(HTTP 200) or `{"timezoneReady":false}` (HTTP 503); it does not access program
data. This is a representative readiness check, not a guarantee that every
individual zone file is installed. Per-program timezone checks remain in
place. The release uses the existing `PB_SCHEMA_URL` and optional Cloudflare
Access credentials; no additional secrets are needed.

If this check fails because timezone data is missing, install the full
IANA tzdata package in your PocketBase image, or mount the Linux host's
installed timezone database read-only. For Docker Compose, retain **all**
existing mounts and add:

```yaml
services:
  pocketbase:
    volumes:
      - /usr/share/zoneinfo:/usr/share/zoneinfo:ro
```

Ensure the host has full tzdata installed, recreate the PocketBase container
with its persistent `/app/pb_data` and hooks configuration unchanged, then rerun
the release/check. A temporary package install inside a running container may
be lost on recreation. Do not switch a program to UTC or bypass date checks.
No database migration or draft rewrite is required. Retry with a fresh
publication preview; if its effective date has passed, save a new draft at a
valid future microcycle boundary.

## Future schema changes

Add a new uniquely named forward migration to `services/backend/pb_migrations`
with a ten-digit prefix greater than the previous migration. Do not modify
applied migrations, use the historical collection export to modify V2, or
remove the migration journal. Ordinary native migrations should operate only
on database schema/data; attachment or external-service transformations require
their own explicit recovery design.

## Failure recovery

The release refuses inconsistent journal/schema state rather than fabricating
authority rows or marking migrations applied. A stopped backup is retained
under the deployment user's home directory (`paideuo-release-backup.*`).
It includes the complete data directory, previous hooks, and a data archive
checksum. Keep these private and manage retention with normal VPS backups.

On migration or post-migration schema verification failure, the stopped original
SQLite database files are restored and the original container is restarted.
If hook copying fails after migrations, the service stays stopped; rerunning
the release can complete the hook copy after verifying the migration journal.
Never automatically restore a snapshot after the service resumes accepting
writes. A failed start must be investigated without discarding new writes.

A production container that cannot be located or a Docker host that cannot pull
the helper image fails before schema changes. The migration and release tests
use disposable fixtures; no production database is used in CI.
