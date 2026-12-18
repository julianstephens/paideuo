# GPP V2 migration: read-only inventory preflight

**Issue:** [#139](https://github.com/julianstephens/paideuo/issues/139)  
**Status:** Baseline tooling only — no conversion, parity certification or production cutover.

The one-time GPP migration requires an inventory of the **actual database at
cutover time**, not the 2026-12-14 application observation (7 blocks, 15 weeks,
229 dated sessions, 38 planned and 132 consumed GPP-linked food entries).
These earlier counts are context and are **not** hardcoded acceptance values.

## Read-only snapshot procedure

1. Create and separately preserve a consistent backup of PocketBase
   `data.db`, its associated attachments and any WAL state. Stop PocketBase
   for the copy or use a supported SQLite/PocketBase backup mechanism;
   copying only a live `data.db` while it is actively writing is **not**
   a consistent snapshot.
2. Verify the backup can open in a disposable environment. Never run a V2
   schema migration against the only backup or the production database.
3. On a copied, self-contained SQLite database, run from the repository root:

   ```sh
   node scripts/pmv2-inventory.mjs \
     --snapshot /secure/backup-copy/data.db \
     --program hy3s0l4xzxla4u4 \\
     --attachments /secure/backup-copy/storage > /secure/backup-copy/gpp-inventory.json
   ```

   The script opens SQLite with `readOnly: true`, reads the complete
   `paideuo_%` table inventory in a single read transaction and prints
   only aggregate record counts and SHA-256 row/identity hashes. It never
   writes to the PocketBase database or mutates training evidence.

4. Store this JSON privately with the backup. A manifest hash ties the
   report to the observed table contents, but **does not prove** backup
   consistency, authenticity, or completeness. Repeat the inventory after
   any source changes; the report has no timestamp and is deterministic
   for unchanged data.

## What the first baseline covers

- Counts and deterministic field-content and record-ID hashes for every
  existing `paideuo_%` table, including current V1 and V2 records.
- Counts/hashes for tables with an explicit `program` relation.
- All sessions belonging to the GPP via the actual schedule relation,
  with status counts for completed, planned, and skipped sessions.
- Orphaned scheduled sessions and duplicate schedule/source-prescription
  identity anomalies, including records **not** attributable to the GPP.

A whole-database scan is intentional. Application-wide retirement could
affect pre-GPP or unrelated sessions and unlinked food entries; these
cannot be discarded merely because they are outside the active program.
The report contains only hashes/aggregates, not raw session or food records.

## Known blockers; never treat this as a passing migration report

- Attachment bytes, heart-rate source files and any file-backed medical/
  exercise evidence have not been hashed or inventoried.
- Android Room offline attempts and other device-only records are not
  included. Every known, lost or replaced installation needs reconciliation.
- Nutrition planned/consumed data.programId associations and explicit
  program plan → target relations are now counted and hashed; malformed,
  unlinked and other-program nutrition rows are reported separately. This
  does not verify every JSON-embedded relation, recipe, or food reference.
- Tables with an explicit single-session relation are now joined to the
  GPP's scheduled-session identities; orphan session references are counted.
  Relations using other column names or nested JSON remain unclassified.
- A restored database rehearsal, identity mapping, historical field-level
  parity, result snapshot integrity and V2 shadow conversion are unperformed.
- Counts alone cannot establish retention of prescription revisions,
  component sets, measurements or heart-rate samples.

**Every output explicitly contains `parityVerified: false` and
`productionCutoverAllowed: false`.** The next PRs must add provenance
mapping, attachment/offline inventory and source-versus-shadow field-level
comparison before there can be any cutover decision. No GPP V1 data is
deleted or rewritten by this utility.

## Indirect evidence coverage (second inventory slice)

The manifest now includes `gppSessionLinkedTables` for any `paideuo_%`
record type with an explicit `session` field. This includes, when present,
Google Health recordings and other measurement or result records. The tool
uses the actual GPP schedule → session IDs and reports missing references
under `orphanedSessionReferences`; it does not infer membership from dates.

For nutrition, `nutritionProgramAttribution` separates planned and consumed
entries into **linked to GPP, unlinked, linked to other programs, and
malformed/invalid** categories, with stable ID and full-record hashes.
`nutritionPlanTargets` separately traverses the database's explicit
`program` and `plan` relations and counts orphaned targets. No personal
food details or recording payloads are emitted into the JSON manifest.

These counts are necessary for parity analysis, not proof of it. File-backed
attachment inventory, Android Room offline queues, record-level identity
mapping, and backup restoration remain mandatory independent gates.


## Attachment backup manifest (third inventory slice)

Pass `--attachments` with a **copied** PocketBase `pb_data/storage`
directory to inventory file bytes alongside the SQLite snapshot. The scanner
reads files in fixed-size chunks and computes deterministic SHA-256 hashes of
file contents and relative path identities. It emits **only** aggregate file
count, total byte size and combined digests; names, paths, raw contents and
per-record attachment details are not exported. Empty storage is reported
explicitly rather than silently treated as missing.

The scanner rejects symbolic links, hard links and unsupported filesystem
entries instead of following potentially unsafe paths. It also rejects
files whose size, modification time or inode changes during scanning. These
checks mitigate but cannot prove absence of concurrent writes; obtain a
consistent backup before running the tool.

When `--attachments` is omitted, the manifest sets
`attachmentCopy: null` and explicitly retains
`attachment_file_bytes_not_scanned`. When present it still sets
`attachmentFileFieldsReconciled: false` and identifies the unresolved
database-file-field reconciliation gate. This first byte-level inventory
cannot establish that every file referenced in PocketBase's schema exists,
that there are no unreferenced uploads, or that any particular recording
belongs to the GPP. Those comparisons and Android offline journals remain
separate tasks. No files are altered.

## Declared file-reference parity (fourth inventory slice)

When a copied PocketBase `_collections` schema is available, the inventory
now reads its explicit `file` fields and enumerates expected storage paths
(`<collection-id>/<record-id>/<filename>`) from the copied SQLite records.
It compares them against scanned backup files, reporting counts of declared,
matched, missing, and unreferenced files, plus unresolved schema definitions.

The manifest never discloses filenames or record IDs. Malformed file values
and unsafe relative paths fail closed. Missing `_collections` metadata means
the result is **unverified**, not an empty successful inventory. An unreferenced
file may be a thumbnail or another legitimate PocketBase artifact: it must be
investigated, never removed automatically.

`attachmentFileFieldsReconciled` can be true only when the schema is present,
its file fields are inspectable, and the copied storage tree contains exactly
those references. Even a successful result does not prove backup consistency,
metadata outside the scanner's known file-field schema, Android offline
evidence, historical field-level parity, or authorization for cutover.


## Disposable shadow conversion (dated identity slice)

After the read-only inventory, generate a **private** shadow artifact from the
same copied database:

```sh
umask 077
node scripts/pmv2-shadow.mjs \
  --snapshot /secure/backup-copy/data.db \
  --program hy3s0l4xzxla4u4 > /secure/backup-copy/gpp-shadow.json
```

Unlike the aggregate inventory, this file contains **raw target-program source
rows and prescription snapshots**. Treat it as private training data, keep it
with the restricted backup, and do not commit, upload, or share it. The copied
SQLite database is opened read-only in one transaction; there is no production
API call or database write. Exit 0 means the conversion completed without
reported source conflicts (not that migration passed); exit 2 emits a shadow
with unresolved conflicts; exit 1 means conversion failed, for example because
the schema or canonical graph is invalid. Never import a partial output.

The shadow builds a validated V2 macro/meso/micro hierarchy from the actual
program, ordered blocks, and defined weeks, preserving fixed boundaries and
gaps rather than inferring rest days. Source IDs, original source rows and
per-row content hashes include the program, schedule, blocks, weeks, slots,
prescriptions, components and every scheduled session in that program.
The complete shadow and source each have deterministic hashes.

Each scheduled row retains its exact legacy ID **as the proposed execution
identity**; this is not yet an allocated V2 execution record. The ledger
retains original, program and scheduled dates separately, along with raw
snapshots, status, manual overrides, source removal and soft-deletion fields.
Deleted and skipped occurrences are retained in the ledger but excluded from
the draft projection. Completed occurrences are historical snapshots, not new
workouts or fabricated completion attempts. Source attribution is read from
explicit historical fields, not inferred from dates or current definitions.

The canonical graph uses an absolute-date archival track per retained dated
session, so a later insertion cannot renumber prior contribution identities.
It deliberately does **not** turn this into reusable contemporary authoring
rules; the raw slot, prescription and component definitions are retained for
the separate authoring/reconciliation slice. Version 1 identifies the
migration-local snapshot, not a claim that the legacy prescription never
changed. The artifact is not compatible with the normal import contract and
must not be passed to draft creation/staging; doing so would lose historical
state because those paths create draft contributions.

This slice is a deterministic source-to-shadow mapping, not application-wide
parity. It has not converted the live GPP, allocated V2 records, reconciled
actual-date/completion, nutrition, health or Android journals, or rehearsed a
restore. Missing historical attribution, unacknowledged missing prescriptions
and invalid dated rows are explicit conflicts. No session is replaced,
created, retired or synced. Every shadow reports `importable: false`,
`parityVerified: false`, `productionCutoverAllowed: false`, and disabled
execution and completion. The next slice must reconcile the shadow against
the copied source and design the separate authoring/identity persistence
path before field-level parity or activation is considered.


## Reconcile the source and persist the disposable identity ledger

Use the same immutable copied source database and the private shadow JSON:

```sh
umask 077
node scripts/pmv2-shadow-reconcile.mjs \
  --snapshot /secure/backup-copy/data.db \
  --program hy3s0l4xzxla4u4 \
  --shadow /secure/backup-copy/gpp-shadow.json \
  --write-ledger /secure/backup-copy/gpp-identity-ledger.db
```

The reconciler regenerates the expected shadow from a fresh read-only SQLite
transaction. It compares every source row and field, exact identity sets and
the entire supplied artifact against the regenerated version. A caller cannot
repair a changed mapping or row by recomputing its self-reported hash. Reports
include changed field names rather than their private values. A source change
requires generating a new inventory and shadow from the new consistent backup.

The current authoring projection is deliberately separate from the archival
dated projection. It uses each defined week's existing slot weekday and
position, the actual current prescription fields and stable component keys;
the existing V1 component presenter is reused. Workout prescriptions bind
explicitly to cycle-relative rules; explicit rest remains rest (or mixed when
work coincides), without assuming protected rest or inferring it from blank
days. The source mapping includes original prescription/slot/week/component
identities and migration-local rule/relative-day keys. This authoring graph
contains no published contributions; it is never merged with archival tracks
or imported into production. Historical, skipped and deleted rows and
manual prescription overrides retain their stored snapshot. A planned
non-manual divergence, unexplained planned placement drift, missing dated row
or unresolved/ambiguous source mapping blocks ledger eligibility rather than
regenerating sessions.

The ledger is **a new private SQLite sidecar, not PocketBase data**. The tool
uses exclusive file creation (0600 on systems supporting POSIX file modes),
one write transaction and read-only reopening. Existing files or links,
including the copied source database, cannot be overwritten. Keep the source,
shadow and ledger private. Ledger records contain the full scoped source
rows, block/week/session mappings, current authoring mappings, dated source
relations, and both distinct validated model projections. Legacy execution
IDs are proposed identities, not server reservations. The manifest seals
exact record count, payloads and identities. The sidecar is not a live schema
migration, and it cannot establish whether an identity conflicts with existing
server V2 reservations.

Reopen and verify against the same source and shadow with
`--verify-ledger /secure/backup-copy/gpp-identity-ledger.db` in place of
`--write-ledger`. Without either option the tool only reports reconciliation.
Exit 0 means the scoped reconciliation passed (and, if requested, the sidecar
reopened and matched the expected records); exit 2 means blocked reconciliation
and no ledger creation; exit 1 indicates invalid input, failed conversion,
persistence or verification. Never reuse a file left by a failed write; inspect
the error and create a different output file. All flags for production cutover,
execution, completion, offline authority, import and full parity remain disabled.

This establishes a durable, independently reread migration artifact on a
disposable fixture only. The actual GPP backup, complete historical and
pre-GPP evidence, nutrition, health/attachments, Android offline queues,
server-side V2 identity allocation/collision checks, restoration and activation
remain separate mandatory gates.


## Whole-database historical evidence retention comparison

On the actual GPP backup, the user verified 222 of 222 scheduled sessions and
a reopened 2,270-record identity ledger with no conflicts. The optional
maximum-duration and RPE fields needed V1-compatible handling of absent
legacy values; regression tests now cover sparse session/component rows,
explicitly specified zero, and invalid flags/values. These are observed
snapshot counts, not fixed migration expectations.

With the source, shadow and verified ledger from that same immutable
backup, compare an **independent restored copy** of the database and storage.
Stop the disposable PocketBase instance before comparing; do not use
production paths or a live database. For example (run from repository root):

```sh
umask 077
node scripts/pmv2-evidence-parity.mjs \
  --snapshot /secure/backup-copy/data.db \
  --candidate /secure/restore-rehearsal/data.db \
  --program hy3s0l4xzxla4u4 \
  --shadow /secure/backup-copy/gpp-shadow.json \
  --ledger /secure/backup-copy/gpp-identity-ledger.db \
  --source-attachments /secure/backup-copy/storage \
  --candidate-attachments /secure/restore-rehearsal/storage \
  > /secure/backup-copy/gpp-evidence-parity.json
```

The comparison opens both SQLite inputs read-only and uses independent
read transactions. It regenerates the shadow inside the source read
transaction and verifies the existing private ledger before comparing
historical evidence. Source and candidate cannot be the same file, including
hard-linked aliases. It does not create or modify either database. Keep the
report private: it includes opaque source record IDs, changed field names,
counts and digests, **not raw field values, attachment names, or file contents**.

Scope and rules:

- Compare every existing `paideuo_*` table across the whole database (not
  just GPP), including pre-GPP workouts, historical result and measurement
  rows, nutrition plans/logs/recipes, user records, health evidence and
  existing V2 receipts. Preserve exact record IDs and SQLite field values,
  including nulls, 64-bit integers and binary fields without coercion.
- Missing or changed rows, unexpected V1 additions, changed table/collection
  schemas and tables without verifiable record identities are blockers.
  Changes in JSON serialization are flagged rather than assumed equivalent.
- New V2 rows and collections are counted as additions; their presence does
  **not** verify canonical allocation or authorization. An ID already used
  by a source V2 reservation is an explicit collision. The candidate's count
  of reservations matching proposed IDs is observational, not proof of a
  valid mapping or permission to create an execution.
- Traverse declared PocketBase relation fields using collection metadata,
  detect orphaned, malformed and missing required relations, and separately
  validate known nutrition `data.programId` references (including owner
  attribution); valid unlinked food entries stay unlinked. Compare existing
  collection field declarations so a removed relation cannot hide evidence.
  Arbitrary application-specific JSON links are not implicitly certified.
- Compare both independent storage trees by exact path/byte hashes and
  reconcile both against schema-declared file fields. If storage copies are
  unavailable, both attachment arguments can be omitted for row and relation
  diagnostics, but retention verification remains false.

Exit 0 means the **scoped evidence retention checks** passed, exit 2 reports
blocked retention, and exit 1 indicates invalid input, invalid ledger, or a
failed scan. `rowParity`, `relationParity`, `attachments.matches` and
`retentionEvidenceVerified` are separate from `parityVerified` and
`productionCutoverAllowed`, which remain false regardless of the result.

A successful comparison against an unchanged restored copy establishes a
retention baseline only. Repeat it after the actual disposable V2 conversion.
This script does not implement that conversion, actual server-level V2
identity/receipt linkage, arbitrary embedded reference validation, offline
Android closure, end-to-end consumer acceptance, or rollback after activation.
Do not infer full migration parity from identical copies or new V2 row counts.


## Offline candidate draft conversion rehearsal

This is a **disposable** conversion, not activation or an in-place import.
Use a stopped, standalone SQLite backup and an independent restored
candidate (no SQLite WAL, SHM, or journal sidecars). If production storage
was empty, create two distinct empty directories; this still verifies
that the database contains no unresolved declared file references. If any
attachments are referenced, obtain their actual copies instead.

PocketBase databases commonly retain WAL mode even after shutdown. An
earlier read-only scan can also create SQLite sidecars. If the rehearsal
rejects a stopped backup because of sidecars, create *new*, standalone
copies with SQLite's backup command and change the journal mode on those
copies only (never delete a WAL file or change the source database):

```sh
sqlite3 data/data.db ".backup 'data/source-standalone.db'"
sqlite3 data/source-standalone.db "PRAGMA journal_mode=DELETE;"
sqlite3 data/candidate.db ".backup 'data/candidate-standalone.db'"
sqlite3 data/candidate-standalone.db "PRAGMA journal_mode=DELETE;"
```

Use previously nonexistent destination files, substitute those new paths
in the command below, and keep the same shadow and ledger. The rehearsal
re-verifies their exact logical evidence against the ledger.

Run from repository root with the same PocketBase binary as CI/production:

```sh
umask 077
mkdir -p data/source-storage data/candidate-storage
node scripts/pmv2-candidate-migrate.mjs \
  --snapshot data/data.db \
  --candidate data/candidate.db \
  --program hy3s0l4xzxla4u4 \
  --shadow data/shadow.json \
  --ledger data/gpp-identity-ledger.db \
  --source-attachments data/source-storage \
  --candidate-attachments data/candidate-storage \
  --output-dir data/gpp-v2-rehearsal
```

The last directory must not exist. The script checks the ledger and whole
database/storage retention baseline and copies the candidate to the new
private directory. It invokes PocketBase's offline migration command
against this output only, using a transient private migration file and
no HTTP routes or scheduled hooks. Normal schema migrations are applied
in a separate offline invocation first. For a database with `paideuo_users` but
without `1760000001_prefix_collections.js` in its `_migrations` journal (as
with production collection-import deployments), the runner preserves the restored
V1 schema and applies only the explicitly reviewed V2 migrations. Replaying
legacy renames on that schema would collide with existing collections. It never
inserts synthetic migration history or changes either input. A successful report
identifies `schemaMigrationMode` as `restored_schema_v2_only` or
`repository_history`. This is not certification that unrelated V1 schema changes
are deployed; the normal retention and V2 readback gates still apply.
The final transactional migration uses the existing V2 draft writer,
and writes one locked legacy occurrence evidence record for every V1
scheduled identity (including skipped and deleted occurrences).
The legacy session ID in that archive is **not** a reservation or an
execution ID with authority. No anchor, composition, staged execution,
reservation, publication, result or completion is created. V1 rows still
exist and are authoritative; no archived snapshot is added as an executable
authoring rule.

The runner reopens the actual output database, checks the complete authoring
graph, its revision receipt and dated archive payloads against the verified
ledger, and compares both original input databases and storage against the
output. All unrelated V1 and existing V2 evidence must be preserved.
Normal migrations that modify source schemas or existing evidence intentionally
fail these checks; review such drift rather than forcing a pass.

Look for `draftPersisted`, `currentAuthoringReadbackVerified`,
`datedEvidenceReadbackVerified`, and `retentionEvidenceVerified` all true,
and `legacyOccurrenceCount` equal to the source session count (222 for the
specific GPP backup previously tested). All cutover flags remain disabled.
The output directory contains private data, is never reusable as an input
to the same rehearsal, and must not be deployed or served. Discard it and
use a new directory if any step fails. Error output suppresses raw
PocketBase logs to avoid exposing source data. The error includes a safe JSON
object with the phase (`schema` or `draft`), failure reason, exit status and
signal. A matching binary version does not rule out schema migration failures.
Check `pocketbase --version` (CI pins 0.40.1) and use a fresh output directory.
If more detail is needed, append `--private-log` to the rehearsal command.
Only on a child-process failure this writes `pocketbase-failure.private.log`
inside the failed output directory (exclusive creation, mode 0600 on POSIX).
It may contain private data: inspect it locally, share only a manually sanitized
error category, and never upload, commit, or serve it. Delete it with the failed
output after diagnosis. The default does not save or print raw subprocess logs.
Never use live database or storage paths. This is not a backup of PocketBase auxiliary/system
databases or external storage configuration.

Remaining gates include actual execution identity adoption and history/result
linkage, application consumer parity, offline Android queue reconciliation,
and a cutover/rollback rehearsal. No cutover is authorized by this script.

## Offline legacy identity claim rehearsal

After the draft-only rehearsal passes, preserve that output privately and rerun the
original command against the original independent V1 input copies and ledger, with
an unused output directory and `--adopt-identities`. Do not use the previous V2
output as either input. The opt-in creates one server-only identity claim whose
primary key is the original legacy session ID, linked to its dated archive and
original session. Completed, skipped, deleted and planned states are distinct;
a planned occurrence is not assumed to be in the future. The claim includes a
deterministically sorted index of direct schema-declared V1 relations to that
session (completion, workout result, health references, etc.). Original evidence
rows remain authoritative and unchanged; no guessed or transitive joins are made.
Cross-owner evidence, duplicate claims or reservation collisions fail closed.
The existing reservation allocator rejects IDs already claimed, in its transaction,
and blocks ordinary reservations for a program with legacy claims until explicit
execution reconciliation exists.

Look for `identityClaimsPersisted: true`, `identityClaimCount` equal to the
legacy occurrence count, `legacyEvidenceLinkReadbackVerified: true`, and a
stable `identityClaimHash` on fresh repeat runs over the same originals. The
links are rederived from the actual output database and checked; the count is
not expected to equal the number of occurrences. Default draft-only mode
creates no claims. An existing output is still rejected, not updated in place.
No staging, reservation, publication, completion/result authority or offline
sync rights are created. Adoption into authoritative publication and actual
result protocol/consumer parity remain separate gates.

## Read-only legacy publication reconciliation

After a successful `--adopt-identities` rehearsal, use the **adopted output** as
the candidate in this new read-only command (never as input to the conversion
runner). Stop any local instance using either database. No migration, schema
change, publication, or result write runs here.

```sh
node scripts/pmv2-publication-reconcile.mjs \
  --snapshot data/data.db \
  --candidate data/gpp-v2-rehearsal-05/data.db \
  --program hy3s0l4xzxla4u4 \
  --shadow data/shadow.json \
  --ledger data/gpp-identity-ledger.db \
  --source-attachments data/source-storage \
  --candidate-attachments data/gpp-v2-rehearsal-05/storage \
  --write-plan data/gpp-v2-publication-plan.json
```

Use the original standalone source path if different. The optional plan is a
private, exclusively created JSON file outside both attachment roots (mode 0600
on POSIX); it contains source identifiers and prescription snapshots. Do not
share or commit it. The stdout report contains counts, hashes and diagnostic
codes, not raw plan contents.

The command re-verifies the ledger, exact adopted identity and archive readback,
authoring graph, direct evidence links, whole-database additions and storage
retention. It runs the real V2 projection over the original program span and
matches only exact source track/rule coordinates. Completed histories, explicit
rest and skipped/deleted entries are never proposed for ordinary publication.
Planned entries with moved/edited snapshots, different dates, missing sources,
rest-type changes or existing evidence require review; unmatched projections are
reported rather than generated. The exact matched planned workouts are passed
through real composition/publication preflight as hypothetical standalone
bindings (V1 sessions were independent). No authoritative anchor, availability,
composition revision, staging ID or receipt is fabricated. It also inventories
dated component keys as preparation for result mapping without converting results.
`publicationReady`, execution/completion/cutover and all authority flags stay
disabled, including in normal publication preflight if legacy claims exist.
Successful reconciliation means the plan is reproducible, not that review
items or publication blockers have been resolved.

## Disposable legacy publication preparation

After the read-only reconciliation gives zero unmatched projections, no
unresolved component inventory, and only matched/preserved/suppressed
dispositions, and at least one matched planned workout, rerun conversion from the **original independent V1 inputs**
in a new output directory. Pass the exact `reconciliationPlanHash` from the
reviewed report; do not pass the private JSON plan or use an adopted output as
the candidate input.

```sh
node scripts/pmv2-candidate-migrate.mjs \
  --snapshot data/data.db \
  --candidate data/candidate.db \
  --program hy3s0l4xzxla4u4 \
  --shadow data/shadow.json \
  --ledger data/gpp-identity-ledger.db \
  --source-attachments data/source-storage \
  --candidate-attachments data/candidate-storage \
  --output-dir data/gpp-v2-rehearsal-prepared \
  --adopt-identities \
  --prepare-publication REVIEWED_RECONCILIATION_PLAN_HASH
```

Replace the placeholder with the 64-character hash and reuse the original
input paths from the successful identity adoption. The plan is regenerated
from current source and ledger evidence; any mismatch or unresolved
disposition fails before the copy is created. The offline migration persists
the exact source start date/timezone and cycle horizon as revision-one
schedule anchor, and version-one standalone composition bindings only for
matched planned workouts. The composition-edit receipt records the ledger,
claim and reconciliation hashes and exact legacy-to-projection mappings.
Completed, rest, skipped and deleted occurrences remain archived and claimed;
they are not newly composed. No window, capacity, equipment or availability
is fabricated. Ordinary full-model composition remains incomplete when
historical projected contributions are unbound.

Readback rederives and verifies both records, the receipt and its evidence
against the source, alongside the original draft, identity and retention
checks. The aggregate `migrationCompositionDiagnostics` and
`preflightDiagnostics` are for the reconciled matched subset only, not a
claim of readiness for the full program. For the GPP report with 154 matched
planned workouts, expect `scheduleAnchorPersisted`,
`compositionBindingsPersisted`, `publicationPreparationReadbackVerified`
and `retentionEvidenceVerified` true, `compositionBindingCount: 154`,
the same reconciliation/identity claim hashes, and no
`authoritative_anchor_required` or `composition_revision_required` blocker.
`availability_unconfigured` is still reported; existing calendar schedule
and legacy identity claims independently block ordinary publication.
All permission and cutover flags remain disabled, including
`publicationReady`. The report's retention hash can change because more
V2 rows are present. The prepared output is for offline inspection only:
do not deploy, serve, or feed it back into the conversion.

## Disposable legacy execution identity materialization

Once publication preparation readback passes, supply both reviewed hashes
and rerun conversion from the original independent V1 database/storage
copies, with another unused output directory:

```sh
node scripts/pmv2-candidate-migrate.mjs \
  --snapshot data/data.db \
  --candidate data/candidate.db \
  --program hy3s0l4xzxla4u4 \
  --shadow data/shadow.json \
  --ledger data/gpp-identity-ledger.db \
  --source-attachments data/source-storage \
  --candidate-attachments data/candidate-storage \
  --output-dir data/gpp-v2-rehearsal-materialized \
  --adopt-identities \
  --prepare-publication REVIEWED_RECONCILIATION_PLAN_HASH \
  --materialize-executions REVIEWED_PUBLICATION_PREPARATION_HASH
```

Use the `reconciliationPlanHash` and `publicationPreparationHash` from the
successful report, not its retention hash. Both are recomputed before
copying, and the preparation, staging, reservation and receipt fields are
independently rederived and verified after migration. Every exact matched
planned workout obtains a deterministic non-executable staging row and a
reservation with the original V1 scheduled-session ID. The claim is retained,
not removed or replaced; global identity and reservation-key collisions
fail closed. Completed, rest, skipped and deleted IDs stay claimed/archived
without staging or reservation. The receipt records the exact logical/member
mapping, snapshot hashes and nested prescription component keys (unchanged,
scoped by execution and member). The rehearsal validates the eventual
published snapshot contract without writing a publication or result.

The migration-only `stage` revision contains `migrationMaterialization`,
not the standard authoritative staging or reservation receipt payload.
Existing V1 calendar and legacy claims still independently block ordinary
publication/reservation. The ordinary API allocator and commit paths are
unchanged. The preparation diagnostics are unchanged and availability remains
unverified. Do not serve or deploy this disposable output. No execution,
completion, import or offline-sync authority is granted.

For the reported GPP data, expect `executionIdentityMaterializationReadbackVerified`
true, `materializedStagingCount: 154`, `materializedExecutionIdentityCount: 154`,
`preservedUnmaterializedLegacyIdentityCount: 68`, and unchanged claim,
reconciliation and preparation hashes. `materializedComponentMappingCount`
counts nested component keys across the matched workouts. All 222 original
identities and original V1 evidence must survive. The new
`executionIdentityMaterializationHash` fingerprints the materialized records
and migration receipt (not authority); retention evidence must still pass,
with a new retention hash due to additive V2 rows.

## Disposable immutable legacy publication

After materialization readback passes, repeat the conversion from the
original independent V1 inputs in a fresh output directory. Pass all
three reviewed hashes, including the materialization hash:

```sh
node scripts/pmv2-candidate-migrate.mjs \
  --snapshot data/data.db \
  --candidate data/candidate.db \
  --program hy3s0l4xzxla4u4 \
  --shadow data/shadow.json \
  --ledger data/gpp-identity-ledger.db \
  --source-attachments data/source-storage \
  --candidate-attachments data/candidate-storage \
  --output-dir data/gpp-v2-rehearsal-sealed \
  --adopt-identities \
  --prepare-publication REVIEWED_RECONCILIATION_PLAN_HASH \
  --materialize-executions REVIEWED_PUBLICATION_PREPARATION_HASH \
  --seal-publication REVIEWED_EXECUTION_IDENTITY_MATERIALIZATION_HASH
```

All hashes are recomputed before copying, not trusted as client authority.
The offline migration seals one immutable published snapshot for every
matched reservation, using its original execution ID and exact staged member
snapshot/version, stable nested component keys and original local date/timezone.
Internal publication IDs are deterministic and distinct from execution and stage
IDs. The publication receipt contains both the existing read-only consumer's
complete collection fingerprint and migration-specific provenance. It is not
an ordinary publication request or stage/reservation authorization. The
ordinary V1 calendar and legacy claim guards remain unchanged; migration
publication cannot be replayed via ordinary publication.

Inside the offline migration the actual read-only published inventory is
verified against the complete expected snapshot set. Its consumer also
rederives migration seals from the persisted stage/reservation inventory and
the migration materialization receipt, failing if a row or marker is missing,
changed or duplicated. Independent SQL readback verifies every published row
and receipt against the original source-derived materialization. Existing
V1 records, identities, storage and other V2 evidence remain unchanged.
No published snapshots are produced for completed/rest/deleted/skipped claims
and no execution-result records are manufactured.

For the reviewed GPP report, expect `migrationPublicationReadbackVerified: true`,
`publishedExecutionCount: 154`, `materializedComponentMappingCount: 791`,
and unchanged claim, reconciliation, preparation and materialization hashes.
`migrationPublicationFingerprint` and `migrationPublicationHash` are new
read-only seals. Retention evidence still must pass. `publicationReady` remains
false because the normal publication/cutover prerequisites are unresolved;
the records are **published snapshots in a disposable database only**.
Execution, completion, import, sync and production cutover remain disabled.
Never deploy or serve this output; historical result integration and actual
authority transition remain separate gates.

## Disposable legacy history integration

After the publication rehearsal passes, rebuild from the **original** V1
inputs, using a new output directory and the additional reviewed
`migrationPublicationHash`:

```sh
node scripts/pmv2-candidate-migrate.mjs \
  --snapshot data/data.db \
  --candidate data/candidate.db \
  --program hy3s0l4xzxla4u4 \
  --shadow data/shadow.json \
  --ledger data/gpp-identity-ledger.db \
  --source-attachments data/source-storage \
  --candidate-attachments data/candidate-storage \
  --output-dir data/gpp-v2-rehearsal-history \
  --adopt-identities \
  --prepare-publication REVIEWED_RECONCILIATION_PLAN_HASH \
  --materialize-executions REVIEWED_PUBLICATION_PREPARATION_HASH \
  --seal-publication REVIEWED_EXECUTION_IDENTITY_MATERIALIZATION_HASH \
  --integrate-history REVIEWED_MIGRATION_PUBLICATION_HASH
```

The private `paideuo_v2_legacy_history` index partitions the remaining
identities from published workouts. Completed, rest, skipped and deleted
occurrences keep their original identity, claim, disposition, dates, archived
prescription hash and nested component keys. Each declared direct evidence
relation carries the original table/field/row identity and a hash of the
complete SQLite record with exact storage classes. Private local
`readHistoryEvidence` can resolve original values, including JSON text,
64-bit integers and blobs, without creating synthetic V2 attempts or duplicating
raw health records in the index. No unknown component assignment is inferred.
The candidate verifier rederives the links and hashes from the restored rows
and verifies the complete persisted index against the source-derived payload.

Expect `legacyHistoryReadbackVerified: true`, `legacyHistoryCount: 68`,
`legacyHistoryDispositions: {preserve_completed: 42, preserve_rest: 26}`,
`publishedExecutionCount: 154`, and unchanged preceding seals. The
`legacyHistoryEvidenceLinkCount` is the count of direct links in these
historical claims; `legacyHistoryHash` binds the entire history index to the
reviewed publication. Evidence values never appear in the aggregate rehearsal
report. The global row, declared relation and attachment retention checks must
still pass, including pre-program and unrelated records. Transitive and
independent evidence remains in the original collections, not newly attributed
to this program; end-to-end semantic parity and app read integration remain
separate work. Nothing grants normal publication, execution, completion,
import, offline sync or production cutover authority. Do not serve the output.

## Independent semantic candidate audit

After history integration passes, **audit the existing disposable output**;
do not generate another candidate, run PocketBase, or change either database.
Use the original source snapshot and the candidate created by the history
rehearsal, with the reviewed report's `legacyHistoryHash` and
`retentionReportHash`.

```sh
node scripts/pmv2-candidate-semantic-parity.mjs \
  --snapshot data/data.db \
  --candidate data/gpp-v2-rehearsal-history/data.db \
  --program hy3s0l4xzxla4u4 \
  --shadow data/shadow.json \
  --ledger data/gpp-identity-ledger.db \
  --source-attachments data/source-storage \
  --candidate-attachments data/gpp-v2-rehearsal-history/storage \
  --history-hash REVIEWED_LEGACY_HISTORY_HASH \
  --retention-hash REVIEWED_RETENTION_REPORT_HASH
```

Use stopped, standalone copies; an empty read-only SQLite WAL and its SHM
are harmless, but a nonempty WAL or rollback journal requires a fresh
standalone backup. The audit never deletes sidecars or writes to either DB.
It checks the reviewed row/relation/attachment retention seal again, derives
the entire publication and history chain from the original V1 data, verifies
all actual candidate records/receipts and rejects unexpected additive records.
It independently compares the actual published or historical partition to the
original dated prescription and session state, not current authoring.
Actual database file content and retention seals are checked before and
after the audit; inputs must stay stopped throughout.

The declared V1 inbound relation graph classifies direct and transitive
session evidence, other-program sessions/evidence, standalone V1 workouts
and their evidence, and unanchored legacy rows (including shared library
and authoring records). The V1 calendar resolves scheduled workout ownership
through schedule.program.owner, and one-off workout ownership directly
through session.owner when the schedule is empty. A nonempty unresolved
schedule or missing owner still fails closed. Standalone roots and their
descendants stay outside the selected program even when owned by the
same athlete; no history is reassigned. Shared non-target descendants
are counted once in the other-program category if also reachable from
an unrelated program, and their shared count is reported separately. Shared descendants
are counted explicitly; they are not reassigned by date, title or exercise.
Known V1 component-result positions/keys, aerobic-log component keys,
timed component/routine targets, and unavailable component/cue measurement
component references are checked against archived dated prescriptions.
Unresolved known references or cross-owner session evidence block candidate
semantic parity; counts and diagnostic codes are printed without private
record content. Other-program and unanchored records are verified retained,
not newly attributed or converted. A missing V1 collection cannot be
mistaken for an empty migrated collection because full retention precedes
the semantic scan.

Expect `candidateSemanticParityVerified: true`,
`datedPartitionCount: 222`, `legacyIdentityCount: 222`,
`publishedExecutionCount: 154`, `legacyHistoryCount: 68` and
`targetDirectLinks: 222` inside `evidenceGraph.inventory`. The graph
and component counts are data-derived; do not hardcode them into the tool.
Review `semanticParityHash` and all blockers. Exit 0 means candidate
audit passed, 2 means unresolved known semantics, and 1 means input/readback
failure. The global `parityVerified` flag intentionally stays false:
arbitrary JSON/cue semantics, application consumer parity, Android offline
evidence, authority transition and cutover/rollback remain separate gates.
Do not deploy or serve this output.

### Diagnostic failures

If the independent semantic audit exits 1, retain the existing stopped
candidate. The safe error diagnostic contains a fixed stage, reason and
(optional) repository-relative source filename and line. For example:

```text
Candidate semantic parity audit failed. {"stage":"source_evidence_graph","reason":"sqlite_error","location":"pmv2-semantic-evidence.mjs:25:31"} Private details suppressed.
```

Share the aggregate diagnostic, not raw stack traces, private data, or the
database itself. A reported stage is not a certification of any later phase;
it identifies where verification stopped. No validation or authority flags
are changed by this diagnostic.
