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
