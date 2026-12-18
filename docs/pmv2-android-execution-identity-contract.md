# PMV2 Android execution identity boundary (draft)

## Staged is not executable

`GET /api/paideuo/programs/{programId}/v2/execution-staging` is an authenticated, owner-scoped, **read-only** V2 staging inventory. It does **not** replace `GET /api/paideuo/calendar`, and its entries must not enter Room's executable schedule cache.

Response contract (`schemaVersion: 2`):

- Envelope: `kind: "v2_execution_staging_collection"`, `programId`, `executionEnabled: false`, `offlineSyncAuthority: "unverified"`, `items`.
- Item: `kind: "v2_execution_staging"`, `state: "staged"`, `stagingId` (durable V2 staging record ID), `logicalKey` (program-scoped stable host key), `hostIdentity`, `plannedLocalDate`, `timezone`, `revision`, `members`, `executionEnabled: false`, `completionEnabled: false`, `offlineSyncAuthority: "unverified"`.
- Each member carries its original `contributionIdentity`, `trackKey`, `sourceRuleKey`, `recurrenceOrdinal`, `prescriptionVersion`, full `prescriptionSnapshot`, explicit `order`, `required`, and optional `durationMinutes`/`equipment`.

The staging ID is **not** a `sessionId` or `scheduledSessionId`. Neither staging ID nor logical key may be passed to `PATCH /api/paideuo/calendar/sessions/{id}/execution` or treated as a Health Connect workout ID. The Android `V2StagingEnvelope` / `V2StagedWorkout` DTOs are separate from existing V1 execution objects and reject values that claim executable or completed/offline-synced authority.

## Identity and synchronization invariants

1. **V1 remains authoritative for existing sessions.** A program containing a V1 schedule cannot stage or publish V2 identities. No dual-publication or silent translation.
2. **Logical host identity, staging record identity, and eventual executable session identity are distinct.** Publication must persist an explicit, audit-backed mapping; never derive it from a title, date, array position, or source prescription.
3. **Source snapshots and component keys are immutable evidence.** After publication, Android must preserve historical local attempts even when the underlying track, composition, or planned date is revised.
4. **Offline evidence is not currently authoritative to the backend.** `offlineSyncAuthority: "unverified"` prevents concluding that a session has no outstanding local attempts. A future published-session mutation requires an acknowledgement/watermark contract with Android and fail-closed conflict handling.
5. **Read-only inventory is not publication approval.** Staging exists only for preparing an atomic V2 publication; no execution, completion, HR import, deletion, or publication status mutation is available through this endpoint.

## Consumer cutover prerequisites (#131/#135/#139)

Before exposing V2 records in the live Android schedule: define a versioned executable V2 session DTO; preserve a durable 1:1 mapping from V2 host to execution ID and component/contribution IDs; version the offline sync requests and reconciliation responses; test completed and pending offline attempts across reschedules, cancellation, and recomposition; verify historical Health Connect and strength result references; and perform GPP dry-run parity/recovery checks. Any unsupported transition must be rejected, not flattened to a seven-day schedule.

## Proposed published execution DTO (contract-only, not served)

The pure backend `validatePublishedExecution` and Android `V2PublishedExecution`
model establish a versioned shape for eventual **published** V2 workouts, but
there is **no published execution endpoint**, and no V2 completion sync route.
Neither model may currently be put into the executable Room cache.

Each published item has `schemaVersion:2`, `kind:"v2_published_execution"`,
`state:"published"`, an independent `executionId` (different from
`stagingId`, `logicalKey`, and `hostIdentity`), its owning `programId`,
scheduled local date/timezone, a monotonic revision, and ordered members.
Members have stable `componentKey` and `contributionIdentity` fields,
`trackKey`, `sourceRuleKey`, ordinal, immutable prescription snapshot/version,
and required/optional status. Duplicate component/source identities or
ambiguous ordering invalidate the record.

While Android sync authority is unverified, this representation requires
`executionEnabled:false`, `completionEnabled:false`, and
`offlineSyncAuthority:"unverified"`. A future version with executable authority
must have a separately reviewed, versioned capability handshake; simply
flipping these fields is not supported by this contract.

`reconcilePublishedExecution` (backend) and `reconcileV2Published` (Android)
are **pure safety gates**, not sync operations. They reject a changed execution,
staging, program, or logical host identity, or revision regression, and protect
pending local results from silent overwrite. In the absence of verified
offline authority they return observe-only even with no pending attempts.

### Required before an executable cutover

1. Persist 1:1 staging→published execution identity mapping atomically with
   publication receipt, sourced from the server-authoritative preview.
2. Define server-side V2 completion/result/health recording endpoints keyed
   by published execution ID and ordered component identity (not V1 session ID).
3. Implement an explicit offline watermark/acknowledgement handshake and
   conflict responses that preserve local result snapshots and queue entries.
4. Add Room schema migration, full end-to-end offline tests, and V1→V2 GPP
   parity/rollback rehearsal. No parallel V1/V2 publication at any point.

## Durable V2 execution identity reservation (non-executable)

`GET /api/paideuo/programs/{programId}/v2/execution-reservations/preview`
returns the owner-scoped, server-calculated hash of the full staged source
snapshots. A subsequent `POST .../execution-reservations/reserve` accepts only
`operationId` and `expectedStagingHash`; the backend revalidates ownership,
authoritative staging receipts, existing V1 schedules, and current staging
records inside a single transaction.

Every `paideuo_v2_execution_reservations` record has a unique staging
reference and program/logical-host key. Its PocketBase record ID is the reserved
future **executionId**, distinct from the staging record ID. The independent
reservation key is a unique locator, not an Android session ID. The mapping
contains a digest of the immutable staged source record; it is created with a
distinct audit receipt and is not subsequently overwritten.

The reserved identity is **not published**, **not executable**, and **not
offline-sync authoritative**. Its existence blocks new publication preflights
pending the separate, reviewed publication transaction. The user-facing V1
calendar and Android Room execution cache remain unchanged.

Reservation explicitly refuses programs with an existing V1 calendar schedule,
foreign staging evidence, or previous identity mappings. A
conflicting revision or operation ID must not create a second execution ID.

## Atomic publication of immutable snapshots — execution still disabled

The owner-scoped `GET /api/paideuo/programs/{programId}/v2/publication/preview-commit`
calculates a fingerprint over the complete server-owned staged source and reserved
execution mapping. `POST .../v2/publication/commit` accepts only
`operationId` and `expectedFingerprint`. Both endpoints explicitly reject
programs with existing V1 schedules.

Confirmation rechecks staging, original stage receipts, reservation receipts,
source snapshot hashes, ownership, program state, and absence of prior
publication **inside one database transaction**. It creates one immutable
`paideuo_v2_published_executions` record per reserved execution ID and a
`publish`-kind audit receipt atomically. A retry of the same operation returns
the original result without creating duplicate records. Direct user mutation
of published snapshots is forbidden; the program/logical host, reservation,
and execution keys are unique.

The published snapshot is a **historical programming artifact**, not an
Android-executable workout. Its contract requires `executionEnabled:false`,
`completionEnabled:false`, and `offlineSyncAuthority:"unverified"`.
Publication does not create `paideuo_scheduled_sessions` rows, update V1
calendar data, import results, start Health Connect recordings, or establish
offline synchronization authority.

A subsequent activation/cutover operation must remain impossible until
versioned Android execution and completion APIs, result mapping, offline
acknowledgements and the GPP migration checks exist.

## Read-only published workout consumer

`GET /api/paideuo/programs/{programId}/v2/published-executions` is
authenticated and returns an owner-scoped `schemaVersion: 2` envelope with
`kind: "v2_published_execution_collection"`, program ID and full immutable
published records, in local-date/logical-host order. Each item is the versioned
`V2PublishedExecution` record, including reserved `executionId`,
`stagingId`, `logicalKey`, planned date/timezone and fully attributed member
snapshots.

Before returning an item, the backend verifies its checksum against the
canonical immutable source snapshot, its reservation→staging identity chain,
and the original publication audit receipt. A missing link or altered snapshot
fails closed rather than silently producing a partly executable schedule.

Android decodes this inventory with a separate
`V2PublishedExecutionEnvelope` and `requireReadOnlyContract()`. Neither
the endpoint nor its Android models write into the current V1
`CachedWorkout`, `WorkoutExecution`, or `WorkoutSync` paths. Both envelope
and items explicitly require `executionEnabled:false`,
`completionEnabled:false` and `offlineSyncAuthority:"unverified"`.

This endpoint does **not** imply that Android can start, complete, sync, or
reschedule published V2 workouts. Those operations require a future
versioned execution API and verified offline-evidence handshake.

## Offline completion protocol — contract-only

The pure backend `program-model-v2-completion-protocol.cjs` and Android
`V2CompletionProtocol.kt` define future V2 attempt and acknowledgement
messages. **No POST route or Android upload path has been registered.**
Published V2 workouts remain non-executable.

A finished attempt identifies the program, reserved `executionId`,
logical host key, execution revision, persistent local `attemptId`,
idempotent `operationId`, immutable prescription `snapshotHash`,
completion time, elapsed duration, and attributed component results.
Each result is keyed by both component and source contribution identity,
with a stable result digest. Unknown, duplicated, or mismatched component
identities are rejected.

A response must match all the original identities, revision, and snapshot
hash. A 2xx response or an `accepted` label is **insufficient** to clear a
local attempt: the acknowledgement additionally needs a durable server
receipt and exact per-component result digest confirmation. Missing or
partial confirmation, revision conflict, or rejected attempts preserve
all locally recorded evidence.

Before enabling this protocol, implement owner-authenticated server
submission with transactional result persistence and idempotent receipts,
stronger canonical payload-digest validation, explicit sync authority
and device watermarks, and Room-backed retry/ack queues. The V1
`WorkoutSync` remains authoritative for existing V1 sessions and is
not compatible with this envelope.

## Reserved V2 results collection and guarded submission route

The additive `paideuo_v2_execution_results` collection reserves immutable
per-attempt evidence and acknowledgement storage. Unique database indexes
prevent two receipts for one `(execution, attemptId)` and reuse of an
`(program, operationId)`; direct user writes, updates and deletes are denied.
The records refer only to V2 published snapshots and reserved execution IDs.
No V1 scheduled-session rows are changed.

An authenticated, owner-scoped
`POST /api/paideuo/programs/{programId}/v2/executions/{executionId}/completion`
route now exists, but currently **always rejects writes for published
workouts** with HTTP 409. It verifies the program and published identity,
rejects existing V1 schedules, and requires verified execution, completion,
and offline-sync authority before accepting any result or replay. Every
published V2 snapshot still has `executionEnabled:false`,
`completionEnabled:false` and `offlineSyncAuthority:"unverified"`.
There is no activation route or override parameter.

The internal transaction is prepared to store complete attempts with a
durable per-component acknowledgement, matching canonical snapshot and
result-content hashes, and idempotent conflict rules. Its positive commit
path is **not yet reachable or integration-tested**; enabling it requires a
separately reviewed versioned activation contract, server/device watermark
verification, and full integration tests before any Android submission is
wired up. The Android V1 `WorkoutSync` remains untouched.

## Device queue observations and permanent cutover block

V2 now has an owner-scoped, append-only
`paideuo_v2_device_sync_reports` collection. An authenticated device may
submit a **self-reported**, monotonically numbered queue snapshot using
`POST /api/paideuo/programs/{programId}/v2/device-sync/observations`.
Each request identifies an installation-scoped `deviceKey`, `operationId`,
positive `sequence`, authoritative `publicationHash`, sorted
`pendingAttemptIds`, matching `pendingCount`, and a SHA-256 digest over the
canonical JSON array of pending IDs. An ID is qualified as
`<executionId>:<attemptId>`; the report is **not** a completion upload.
The server saves the report in one transaction with an immutable receipt,
returns the same receipt for identical retries, and rejects stale publication
fingerprints, reused operation IDs, skipped sequences and removed pending IDs
without a matching server result receipt.

`GET /api/paideuo/programs/{programId}/v2/device-sync/preflight` shows
the latest reported snapshot per known device. It **always** returns
`ready:false`, `executionEnabled:false`, `completionEnabled:false`,
`offlineSyncAuthority:"unverified"` and
`enrolledDeviceSetVerified:false`. A report is a claim by one device:
it proves neither that the device's queue is complete nor that every device
is enrolled. Even zero pending attempts across all *reported* devices cannot
authorize execution. The current Android implementation supplies parsing,
canonical hashing and safety validation only; it is not yet wired to Room's
offline queue or a reporting background worker.

Activation requires independently verified device inventory, durable queue
drain acknowledgements and result receipts, and a reviewed capability
transition. **No activation endpoint exists.**

## Android Room V2-only offline evidence journal

Android Room version 9 introduces `V2OfflineAttempt` and
`V2OfflineQueueReport` without modifying or sharing the existing V1
`WorkoutExecution`, `CachedWorkout` or `PendingLogWrite` tables.
The additive 8→9 migration retains all legacy sessions and recorded evidence.

`V2OfflineRepository.stage` writes an immutable, owner/origin/program-scoped
attempt payload using its operation and attempt identities. Repeating an
identical attempt is idempotent; a changed payload or reused operation ID is
rejected. `acknowledge` requires the V2 completion verifier to match a durable
receipt and all component result hashes before it changes local state. An
acknowledged attempt is **retained on device**, not deleted.

`prepareObservation` derives sorted execution-qualified pending attempt IDs
directly from Room, computes the canonical queue hash, and durably stores a
device report with a monotonically increasing sequence number. A report
without a validated remote acknowledgement is retried with its **original**
operation ID, sequence and queue hash, even if the local queue changes.
`acknowledgeObservation` verifies that the receipt corresponds to the exact
saved report before allowing a new sequence.

**This is storage and protocol construction only.** No V2 workout is enabled,
no Android screen/worker or Retrofit mutation calls these methods, and device
observations remain insufficient to prove enrollment or authorize cutover.
Full migration and network-interruption testing is still required before
activation.

## Explicit Android device-report transport

Android now has a dedicated `V2DeviceReportTransport` which makes an
authenticated, read-only cutover preflight request followed by an authenticated
`POST .../v2/device-sync/observations`. The cutover preflight is validated
as permanently non-executable. It supplies the current server publication
fingerprint; Android builds its report from the separate V2 Room journal and
persists that report **before** making the network request.

A connection failure, HTTP conflict, malformed server response or mismatched
receipt does not advance the local sequence or delete any attempt. A retry
reuses the same durable operation ID, sequence, publication hash and queue
contents even if the underlying local queue has changed. If a previously
unacknowledged report refers to a now-stale publication, the transport refuses
to overwrite it: manual reconciliation and an explicit protocol will be
required before further report submission.

The transport is currently **explicit and unconnected**: there is no
background worker, automatic report scheduling, execution activation, or V2
completion upload. It does not call `WorkoutSync` or modify V1 schedules,
Health Connect recordings or completion evidence. Even a successfully
acknowledged empty report is **not** proof that all devices are enrolled or
that offline V2 execution may begin.

## Provisional device declarations — not verified enrollment

The owner-scoped `paideuo_v2_device_registry` records explicitly declared
installation keys via authenticated
`POST /api/paideuo/programs/{programId}/v2/devices/declare`. Declarations
are atomic, immutable, idempotent by `operationId`, unique by device key,
and allowed only for a program with published V2 snapshots and no V1 schedule.
Direct record mutations are forbidden.

`GET .../v2/devices/declared` compares the explicitly declared keys with
the latest existing device queue reports to surface *unreported declared
devices* and *unrecognized reporting keys*. This is operational visibility,
not independent proof of completeness. A user-authenticated declaration is
not a hardware identity, proof of possession, device enrollment approval,
or a guarantee that all previously used/offline devices are represented.

Both registration receipts and inventory responses always report
`verified:false`, `canExecute:false` (per device where applicable),
`enrolledDeviceSetVerified:false`,
`offlineSyncAuthority:"unverified"` and no execution or cutover authority.
Existing device reports remain usable while Android installation identity,
cryptographic possession and consented device-lifecycle protocols are
implemented separately. The V2 completion API remains blocked.

## Android installation identity and provisional declaration

`V2InstallationIdentity` persists an installation-specific random
`android:<uuid>` in Android's `noBackupFilesDir`. It survives process
restarts and app upgrades, but intentionally does not survive uninstall or
restoration to another device. Existing malformed identities cause an error:
the app must never silently rotate its key and thereby obscure previously
reported offline attempts. Debug and production installations have separate
application storage and identities.

`V2DeviceDeclarationTransport` exposes explicit, authenticated declaration
using a stable `operationId` derived from that installation identity, and a
read-only provisional inventory fetch. Both responses are checked for the
expected program/identity and explicit non-authority; no hardware
attestation, trusted enrollment, device-removal authorization or Android
automatic reporting has been implemented. A reinstall is treated as a
new installation; outstanding reports on the old installation must be
reconciled separately rather than considered drained.

The transport is not invoked by app startup, the current workout UI,
Health Connect or V1 `WorkoutSync`. A new installation declaration remains
an informational observation. Production V2 completion and execution
remain blocked.

## Read-only device reconciliation diagnostics

The authenticated `GET .../v2/devices/reconciliation` endpoint compares
declared installation keys, the latest reported queue state for each device,
the current published-workout inventory fingerprint, and durable V2 result
receipts. It surfaces declared devices that have never reported, queue reports
from undeclared keys, stale publication fingerprints, outstanding
execution-qualified attempt IDs, and attempts without durable server results.
It does not mutate records or clear conflicts.

A completed result receipt does not itself prove that the device has removed
the attempt from its local pending queue; that requires a later, correctly
sequenced observation from the same installation. Likewise, the absence of
any listed conflict cannot prove that all offline or reinstalled devices have
been discovered. The response **always** includes the unsatisfied global
enrollment condition and returns `ready:false`, `executionEnabled:false`,
`completionEnabled:false`, `enrolledDeviceSetVerified:false`, and
`offlineSyncAuthority:"unverified"`. No new activation route is introduced.

## Android read-only reconciliation review

Android's `V2ReconciliationReader` makes authenticated GET requests to
`.../v2/devices/reconciliation` and `.../v2/devices/declared`,
validates both responses as explicitly non-authoritative, then compares them
to the current installation's own Room-backed pending attempts. In
particular, an apparently empty server queue **cannot** erase or override a
locally pending attempt. The review retains local execution-qualified
attempt IDs, server-reported pending/receipt gaps, missing or unknown
installation keys, and stale publication observations as distinct facts.

The reader is a diagnostic API, not a UI or sync worker; it does not
declare/register devices, submit queue reports or completions, change
Room state, or authorize V2 execution. Complete enrollment still cannot be
inferred from a server inventory, and reinstalls with unreconciled previous
keys remain a separate manual protocol problem.

## Reconciliation consistency hardening

The combined reconciliation endpoint and standalone diagnostics now load the
device registry, published execution identity, queue reports, lifecycle events,
and completion receipts inside **one backend read transaction**. Reports with
duplicate sequence numbers for the same device or duplicate declarations for
the same device key are errors requiring reconciliation; neither case is
resolved by arbitrarily preferring a row. This protects the diagnostic
inventory from misleading completeness claims during concurrent requests or
legacy data inconsistencies.

These properties still do **not** verify that all installations have been
enrolled or that every offline attempt has reached the server. All V2
execution and completion authority flags remain disabled.

## Installation credential possession (non-authorizing)

Each Android installation can now persist an independent 256-bit secret per
account and program inside its backup-excluded app directory. The app submits
only a SHA-256 digest during enrollment:

- `POST /api/paideuo/programs/{programId}/v2/devices/credentials/enroll`
- `POST /api/paideuo/programs/{programId}/v2/devices/credentials/prove`

Both routes require owner authentication, a pre-existing device declaration,
a published V2 execution inventory, and no lost/replaced lifecycle declaration
for the device. The enrollment operation is idempotent for identical hashes;
conflicting credential replacement is blocked. Raw secrets are never saved
server-side or returned by the registration endpoint. Possession proof sends
the credential over the authenticated TLS channel and compares its digest
to the owner/program/device-scoped enrollment.

**The response intentionally says `credentialObserved: true`, not
`installationVerified: true`.** A bearer secret can be copied. Its presence
does not prove hardware identity, that all devices were enrolled, or that
their offline queues and completion receipts reconcile. The proof is not
accepted by execution, completion, or cutover endpoints. All authority fields
remain false and `offlineSyncAuthority` remains `unverified`.

Android does not automatically enroll at login or after detecting a new
installation: the caller must explicitly declare the installation and invoke
the credential transport. A lost/corrupt credential cannot silently regenerate
under the same identity; explicit reconciliation is required.

## Explicit roster assertions (non-authorizing)

The owner can inspect a program-scoped roster using
`GET /api/paideuo/programs/{programId}/v2/devices/roster/preview`.
The response includes the declared identities (including terminal devices),
unknown identities, blockers and an opaque roster fingerprint. It never
returns credential digests. The preview is a single transaction covering
the owner/program declarations, queue reports, credential enrollment,
lifecycle and published identities.

To explicitly assert that this is the complete device set known to the
owner, submit:

```json
{
  "schemaVersion": 2,
  "kind": "v2_device_roster_assertion",
  "operationId": "roster:review-1",
  "rosterHash": "<fingerprint from preview>",
  "deviceKeys": ["android:one"],
  "assertComplete": true
}
```

POST to `/api/paideuo/programs/{programId}/v2/devices/roster/assert`.
The backend requires the exact nonempty declared set and current fingerprint.
Unknown observed identities and ambiguous credential records block a new
assertion. Retries with identical canonical input return the original receipt;
contradictory retries fail. A changed fingerprint makes previous assertions
historical, not current; no assertion or device evidence is silently removed.
Lost/replaced devices remain in the asserted set until a separate evidence
reconciliation protocol can resolve their outstanding records.

Credentials cannot be enrolled for two different keys with the same digest
within an owner/program scope; any existing ambiguous digest blocks proof.
This is a consistency check, not hardware attestation. A copied credential
under the same key is still indistinguishable from the original.

A current assertion records an account owner's explicit statement; it
does **not** independently verify completeness, credential possession,
device hardware, offline evidence, or cross-program enrollment. No assertion
can enable execution or completion, and no production data is changed.
The next slice must address Android installation inventory and lifecycle
reconciliation; this endpoint is not yet wired into a client UI.

## Account-wide installation inventory and loss/replacement containment

`GET /api/paideuo/v2/devices/account-inventory` reads declarations,
credential enrollment counts, queue-report counts and lifecycle edges from
**all owned programs** in one backend transaction. The projection retains
every observed program/device pair, including unknown report keys,
replacement references and terminal devices. Orphaned/invalid records
produce an unresolved count; foreign-owner rows and credential digests
are not returned. Same-key correlation across programs is observational,
not verified hardware identity or an account-wide completeness claim.

A lost/replaced key in any program blocks further credential enrollment
and proof for that key throughout the account. Digest reuse under a
different key is likewise refused across programs. This is conservative
containment, not retirement: previous queue reports and historical
workout evidence stay in place. It is not permission to drain or drop
the old installation's attempts.

Android's manual account installation reader compares the server inventory
against a single read transaction on the local Room database. It includes
all V2 attempts (including acknowledged records and receipt IDs), all report
sequences (including older installation keys and unacknowledged reports),
outstanding legacy workout IDs, pending measurements, unacknowledged
nutrition writes and retained log writes. It scopes every query to exact
server origin and owner. Attempt rows have no installation-key column:
they remain explicitly unattributed, even when the current key exists.
A missing identity is reported, never regenerated during inspection.
No raw workout or nutrition payload is submitted by this reader.

This is a diagnostic service, not a navigable Android screen or remote
collection of every installation's local database. It does not prove
queue parity or receipt correctness; those require the next reconciliation
slices and actual per-installation evidence. No execution, completion,
offline-sync authority or safe retirement is enabled.


## Offline journal / server receipt parity preview

`POST /api/paideuo/programs/{programId}/v2/receipt-parity/preview` is an
authenticated, owner-scoped **read-only** comparison. It takes
`schemaVersion: 2`, `kind: "v2_receipt_parity_request"`, `entries` (up to
100 completion attempt journal entries) and `reports` (up to 1000 local queue
report journal entries). Each carries its durable local identity,
operation ID, local receipt ID (nullable), and original JSON payload.
Completion entries additionally carry their local state. Android includes
pending and acknowledged records; corrupt/unparseable payloads are sent as
null, not omitted. The known protocol defaults on older serialized queue
reports are restored only when absent.

The server reads stored completion results, original publication links,
reservations and queue report receipts in one transaction. For a completion
match it verifies stored evidence and snapshot hashes, linked reservation,
execution/revision identity, component result contents and a complete
positive acknowledgement whose receipt ID is the durable record ID.
For a queue report match it reconstructs the stored request and validates
its queue hash and canonical request hash. It compares the exact canonical
payload against the local evidence; identity alone or a syntactically valid
digest is insufficient. An unavailable/changed historical publication makes
the receipt unverifiable rather than attaching it to the current revision.

Results distinguish matched pending, matched acknowledged, missing receipt,
invalid local evidence, conflicting identity/payload/local receipt and
unverifiable stored receipt. Unrepresented server row counts and unverifiable
counts remain visible: an empty local journal cannot certify that the server
has no evidence or that other installations are reconciled. The reader refuses
oversized journals rather than silently truncating them. These previews send
the selected owner's journal payload to their own authenticated backend for
canonical comparison; they do not write anything.

The Android reader checks the owner/program, exact echoed identities,
counts, receipt IDs and disabled authority flags. It never calls the Room
acknowledgement methods, changes the local report sequence or submits a
completion. **Matched pending is not synced.** Per-installation completeness,
historical snapshot recovery, durable drain and revision/recomposition
reconciliation remain separate; the existing cutover gate is unchanged.


## Explicit receipt-only reconciliation and queue replay

The Android `V2ReceiptDrainer.reconcile` method is an explicit manual operation,
separate from read-only inspection. It reads an immutable in-memory snapshot
of the whole selected account/program journal, requests a fresh authenticated
parity comparison, verifies that response, and opens one Room transaction.
Before writing anything it re-reads the entire local journal and requires
exact equality with the original snapshot (including raw payloads, states,
receipt IDs and metadata). A concurrent insert or edit aborts the entire
commit; retry with a fresh comparison. Only `matched_pending` entries receive
the verified server receipt ID and, for attempts, the acknowledged state.
Unmatched, conflicting, incomplete and previously acknowledged rows remain
unchanged; no payload, identity, sequence, or historical row is deleted.
An identical subsequent reconciliation performs zero new acknowledgements.

The queue-observation endpoint now uses the same verified completion receipt
inventory as parity and reconciliation diagnostics. Invalid, ambiguous,
missing or stale-publication result records do not authorize removing an
attempt identity from a subsequent queue report. The previous report's
canonical fingerprint must also agree with its stored request, and duplicate
sequences block transitions. This preserves old evidence rather than
pretending a result row alone is a complete receipt.

An exact already-recorded queue observation can be replayed after the
publication fingerprint changes. The server checks its stored request hash,
device/operation/sequence, publication hash and complete queue identities
before returning the original receipt. New observations must still match
the current publication fingerprint. Android replays the exact original
pending report (including older publication hash), never rewrites it with a
new fingerprint, and explicitly serializes the observation protocol defaults.
A stale unreceipted report is not retried as a different operation: it is
preserved as an unresolved blocker.

No missing completion is submitted by the drainer; published V2 mutation,
revision/recomposition of historical snapshots, actual recovery of
unavailable historical publication rows, complete-device verification,
and client activation remain gated. Acknowledging a receipt locally does
not prove that other installations have reconciled or permit cutover.

### Read-only published plan consumers

The program detail page on web and Settings → Published V2 plans on Android
read the sealed publication, separately from the V1 calendar and workout cache.
The owner-scoped `GET /api/paideuo/v2/published-programs` endpoint discovers
program IDs with publication records or publish receipts (including missing
publication rows); orphan references are counted, not used as program IDs.
The detailed `GET .../v2/published-executions` response includes one
`seals` entry (execution ID and snapshot hash) per published execution.
In a single transaction it verifies reservation/staging provenance, each
snapshot checksum, receipt membership, count and the original complete
publication fingerprint. Removed or resealed rows require reconciliation.

Both clients reject invalid identities, missing seals and enabled execution
authority. They retain member identity, order and prescription versions.
Rest/recovery and reusable/one-off assignments are displayed only when
explicitly present in sealed prescription metadata, never inferred from a
title, training date or an absent workout. This does not supply recovery
protocol authoring, assignment or logging.

Android compares the currently published seal and member/revision identities
with account/program-scoped durable V2 attempt evidence, pending or
acknowledged. Conflicts are counted; no attempt or receipt is rewritten,
deleted, synced or attached to a V1 session. Neither consumer authorizes
execution, completion, migration, or activation.
