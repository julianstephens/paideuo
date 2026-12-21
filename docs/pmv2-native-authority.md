# Native V2 authority — implementation contract (#235)

The initial GPP cutover marker proves a specific migrated partition. Do not
reinterpret it as a mutable active-revision pointer or alter its 149/73
historical proof to accommodate new publications.

## Separate responsibilities

| State                                             | Responsibility                                                                                                                                                                            |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Draft, stage, reservation                         | Authoring and candidate execution identities. No permission to execute.                                                                                                                   |
| Immutable publication receipt and execution seals | Evidence of the exact committed publication, including ordered members, prescriptions and logical/execution identities.                                                                   |
| Current authority                                 | Owner/program-scoped server state selecting the active publication and execution eligibility. Never derive from an environment flag, a client preview or the presence of a published row. |
| Execution results                                 | Append-only evidence and idempotent completion receipts bound to the exact execution and sealed prescription actually used.                                                               |

Existing migrated authority continues through the existing verified cutover path.
An unrelated V1 program is unchanged. Missing, contradictory, corrupt or
unavailable authority evidence is not permission and must not fall back to V1.

## Slice A: initial native activation basis

The internal `program-model-v2-native-authority.cjs` inspector accepts an
authenticated owner and program inside a caller-owned PocketBase transaction.
It is deliberately not a route or authorization decision. It verifies the
single ordinary publication with the existing production inventory, plus the
exact receipt request fingerprint, publication mapping and affected IDs.
It rejects prior migration markers, V1 schedules, legacy claims/history,
existing completion receipts, foreign-owner program records and missing
storage. A native program with several members per execution is supported
by the sealed snapshot inventory; no projection or flattening is added.

The deterministic basis hash binds the initial publication, execution seals,
owner, program and lifecycle status. The caller must not interpret this hash
as a credential or signature. It identifies what was inspected, not the
state of offline clients, activation permission or current authored draft.
No schema, endpoints, consumers, write fences or runtime access are changed.

## Slice B: durable initial authority selection

Implemented separately from execution eligibility. Migration `1760000075_v2_native_authority.js` creates private native authority and activation receipt collections with unique program indexes, immutable initial rows and native-only SQLite fences over the existing V1 graph. It does not replace or rewrite any migrated authority or fences. A nonempty native schema cannot be reversed through migration down.

Authenticated `GET /api/paideuo/programs/{programId}/v2/activation/preview` returns the exact basis hash and initial authority version 0. `POST /api/paideuo/programs/{programId}/v2/activation/confirm` accepts exactly `operationId`, `expectedBasisHash`, and `expectedAuthorityVersion: 0`. The transaction re-reads the publication, verifies deployed SQLite fence definitions, persists both rows, verifies their persisted linkage and supports identical receipt replay. The response is `status: selected`, with `executionEnabled: false` and `completionEnabled: false`. A selected program cannot be made executable via disposable environment opt-in. The selection is immutable until a later reviewed revision migration. No V1 program status update or client consumer change is performed.

This is the **first post-cutover schema migration**. The release schema guard must now block until it is explicitly reviewed, rehearsed and applied to a stopped production backup copy. Do not allow the regular collection import or replay older migrations. Use the production-compatible executable with a migration directory containing only `1760000075_v2_native_authority.js`, and an empty hooks directory during the stopped migration. Keep the real hook mount unchanged. Verify all old cutover authority and evidence, original fences, unrelated V1 and other project data, and the new empty authority tables before applying to stopped production. Advance `PB_REVIEWED_SCHEMA_REF` to the reviewed release commit only after successful application and verification. Keep `PB_SKIP_SCHEMA_SYNC=true`. Existing production runtime does not require selecting migrated GPP again.

## Slice C: verified native selection and composed projection

The selected-authority reader rechecks the exact original publication basis,
private authority/receipt link, and SQLite write fences on every selected
runtime read. Unlike the initial selection preflight, it permits existing
completion rows only after independently validating owner, execution and
publication provenance, snapshot hash, request hash, member evidence hashes,
operation and attempt uniqueness, execution revision, acknowledgement and
durable receipt identity. Selection preview/replay no longer confuses accepted
results with initial activation eligibility.

A pure projection builds one dated session identity per verified native
execution without creating a V1 schedule. It maps member-local components to
the Android timer's positional `v2-component:N` keys and routine identities,
preserves distinct sets and actuals even for reused source keys, combines
aerobic/unavailable measurements and non-overlapping timing sections,
and counts shared elapsed time and session RPE once. The original sealed
snapshots and raw evidence remain unmodified. Unsupported minimal/rest or
component-less snapshots and ambiguous timing are not silently made executable.

This slice does not publish calendar rows, alter the Android timer or enable
native execution. In particular the backend projection marks an entire
composed session optional only when all members are optional, whereas the
existing Android projection inherits the first member's session optional flag.
Reconcile that case without changing persisted migrated/offline prescriptions
before opening native execution. The next consumer slice must connect the
verified reader to calendar range and attention, date-range Analysis,
native program discovery and shared runtime eligibility; validate projection
before accepting new completion evidence so writes cannot create an
unreviewable workout. Do not invent V1 schedule rows or treat old weekly
block metrics as native cycle metrics. No additional migration is introduced.

## Slice D: native ordinary runtime and dated consumers

A selected, verified native program becomes runtime-enabled only when every
sealed execution can be projected into the current calendar and Android
timer contract, using the same readiness decision for runtime, date-range
calendar, program-scoped attention, program discovery and date-range
Analysis. Existing Android Today resolves `v2-runtime:<executionId>` and the
seal-bound revision through its ordinary V2 runtime/start flow; no
installation-specific opt-in or fabricated V1 scheduled session is needed.
The selection receipt itself retains historical disabled flags: the runtime
endpoint, not the receipt, reports current execution permission.

The validator mirrors the canonical calendar prescription, completion and
result schemas; source parity is tested. Both individual member prescriptions
and composed projections must be timer-compatible. Before saving native
completion evidence, the server validates the full composed projection,
including the wire shape and cross-member timing, then preserves the existing
atomic receipt/replay flow. Accepted native completions appear once in the
dated calendar and metrics. The program list exposes `nativeRuntime`
separately from `scheduled` so date-range Analysis may select native
programs without falsely enabling V1 block/review routes.

Intentional compatibility boundaries: a selected publication containing a
minimal/non-component/rest prescription, routine timing not supported by
the current offline journal, conflicting first-member versus composed
optional status, or invalid calendar contract/timezone remains
non-executable and is not included in ordinary consumers. Do not change
existing Android persisted prescription JSON to resolve these cases.
Native cycle/block Analysis, program lifecycle editor, revised schedules,
and advanced recovery/routine features remain follow-on work. Program-scoped
attention is available through the existing route; the full native planning
overview is not redesigned here. Dated Analysis includes native programs;
legacy block, review and training-load selectors remain V1-schedule scoped.

No migration beyond slice B is introduced. Release remains gated on
verification/application of migration 75.

## Slice E: published revision impact and draft mutation boundary

The existing contribution revision preview now derives its evidence from the
verified selected native publication, not from the draft flag on a source
contribution. It returns the exact affected execution identity, immutable
seal, planned date, all composed member identities, authority version and
whether completion has been received. The optimistic base revision covers
the selection, seals and verified accepted completion evidence. No raw
workout evidence is returned. A changed completion invalidates an old preview.

A published native execution without a result is **not** proof that no device
holds started or pending offline work. All published changes remain explicit
hard conflicts, including composed member impact and completed evidence.
The existing draft confirmation endpoint refuses new operations when any
publish receipt or published execution exists, including unselected or
incomplete publication state. Historical identical draft receipt replay
remains valid. No authored placement, seal, runtime authority, or completion
is rewritten by this slice.

Next: a revision-specific publication ledger with append-only authority
selection; never mutate/reassign an execution already visible to Android.
Until offline conflict/reconciliation semantics support replacements, keep
existing execution identities valid and do not enable destructive rescheduling.
No additional migration is introduced.

## Remaining slices

1. **Durable initial authority and activation (implemented selection; runtime gated).** Add a private, unique
   owner/program authority record and append-only activation receipt with
   explicit operation ID, active publication receipt reference and optimistic
   authority version. Native migration must work on a restored activated
   production database and an empty database; preserve the existing marker
   and V1 fences. Use a distinct migration from the original V2 cutover.
   Authenticated activation must re-read the basis inside the write
   transaction, reject conflicting existing authority, ensure the source
   publication is still the intended active plan, verify all write fences,
   and atomically persist the authority and receipt. Identical retries
   return the original receipt; altered operation-ID reuse fails. Expose
   no runtime eligibility until ordinary consumer and completion paths
   support the selected authority. Treat rehearsal environment opt-ins as
   disposable only, not a way to enable production.
2. **Ordinary native consumers.** Use verified authority for runtime,
   discovery, calendar and Android Today; project dated execution without a
   fabricated V1 schedule. Preserve each member and its components, one
   execution identity, and existing offline receipt behavior. Keep migrated
   calendar/history and unrelated V1 reads unchanged. Enable execution only
   after real PocketBase and Android/web integration checks.
3. **Successive publication/revision authority.** Retain original publication
   receipts and sealed snapshots; persist versioned selection of current
   future execution membership separately from historical receipts. Explicit
   preview/confirm with optimistic authority and schedule revisions, unique
   operation IDs, transactionally selected current plan and append-only
   supersession history. Never re-use an execution identity for incompatible
   prescription/evidence; protect started, completed and pending offline
   evidence; stale client attempts must receive explicit conflicts, not
   silent loss or duplication. Coordinate #127 and #131 before enabling
   edits to hosted/published executions.
4. **Authoring and lifecycle UI (#128).** Use authenticated publish/activate
   and revision flows; distinguish draft, published and active states,
   pending or conflicted actions, and immutable execution history.

## Release boundary

Slice A was hook-only. Slice B is additive schema work.
The authority schema migration must pass #234's explicit restored
activated-data rehearsal before deploying dependent hooks or clients.
Verify the original GPP partition and runtime authority, other projects'
collections, unrelated V1 programs and existing receipt replays. No
production schema sync, rerun of the original import, or direct database edit
is authorized by this document.

## Versioned selection ledger (slice F)

Migration 76 introduces private append-only `paideuo_v2_publication_selections`.
The initial authority and activation receipt from migration 75 remain immutable
and continue to fence V1 writes. Each initial selection now stores version 1,
its program/owner, authority and publication receipt, operation ID, request
hash and basis hash in the same activation transaction. Existing native
selections are backfilled from their original records; the migrated GPP
marker and publication/evidence partition are not changed. Versions and
operation IDs are unique per program. Update/delete are prohibited by SQL
triggers, verified by the runtime before consuming selected authority.

Selection reads require exact correspondence with the initial receipt and
authority. Missing, foreign, duplicate, modified or unsupported successor
rows fail closed. Revision previews bind the selected version and ledger
identity in addition to the existing seal/result fingerprint. Initial
activation replay continues to return the same receipt, including after
completion. This slice does not append a successor selection or change any
execution identity, prescription seal, result, or Android acknowledgement.
A higher version is deliberately **not** runtime authority until a reviewed
atomic revision transaction implements explicit offline conflict handling,
publication membership and historical execution resolution. The predecessor
field is reserved for that transaction.

Migration 76 must follow migration 75 and is subject to the same reviewed
schema baseline gate (#234). Rehearse on a restored activated copy before
deploying dependent hooks, including existing native selections if present.
Do not downgrade a database with selection history; preserve the stopped
backup. No production operation is part of this PR.

## Successor evidence and completion authority (slice G)

The normal result submission now checks the exact execution identity, selected
snapshot and seal against the verified runtime inventory (including migrated
and disposable runtime paths). A program being enabled does not authorize an
unselected execution. The existing completion validation and replay contract
remain unchanged. A future historical completion path must explicitly resolve
the original sealed execution and its selection receipt, never infer authority
from a program flag or redirect an old attempt to a replacement execution.

The internal successor evidence assessor accepts only server-derived plans and
checks the expected selection identity/version, complete exact seals, distinct
execution/staging/logical/member identities, and accepted completion evidence.
It binds the current completion evidence fingerprint to the assessment without
returning result details. A candidate retaining every prior seal unchanged and
adding only distinct future executions at the successor version clears this
**evidence gate only**. Removing or modifying any previously exposed execution
requires explicit reconciliation: an absent server result is not proof that
the Android journal is empty. Completed and historical executions remain
protected. The assessor never trusts client-supplied pending-attempt counts.

This is not a schedule/availability/composition validator or a commit route;
no successor is yet written or selected. Next, integrate an authoritative
server-derived revision candidate, versioned sealing and atomic selection
with this gate. Replacements stay blocked until the historical/offline
completion outcome is implemented. No schema or production operation.
