# V2 program graph interchange (initial drafts)

The V2 interchange API is **separate** from the legacy V1 import protocol.
It transfers a source **program graph**, not executable workouts, completed
sessions, execution receipts, health history, or device enrollment evidence.

## Export

`GET /api/paideuo/programs/{programId}/v2/interchange`

Requires an authenticated owner of the program. Returns:

```json
{
  "schemaVersion": 2,
  "kind": "v2_program_interchange",
  "sourceProgramKey": "<source-program-id>",
  "model": { "modelVersion": 2, "programKey": "<source-program-id>", "cycles": [], "tracks": [] },
  "modelHash": "<sha256-of-canonical-source-model>"
}
```

The model field is the original canonical V2 graph, including cycle lengths,
relative days, independent tracks and recurrence, and contribution snapshots.
The example above illustrates the envelope, not a complete importable graph.

Exports deliberately fail with HTTP 409 when the source has more than one V2
revision, is missing the original source model, or fails graph validation.
This prevents presenting a stale original draft as a current revised program.

## Import into a different program

`POST /api/paideuo/programs/{targetProgramId}/v2/interchange/import`

```json
{
  "operationId": "stable-unique-operation-id",
  "document": {
    "schemaVersion": 2,
    "kind": "v2_program_interchange",
    "sourceProgramKey": "<source-program-id>",
    "model": {},
    "modelHash": "<sha256>"
  }
}
```

Supply the **complete** document returned by export. The target program must
already exist and belong to the authenticated user. Its source model key is
remapped to the target program ID; cycle, instance, track, rule, and prescription
identities inside the graph are preserved. Import validates both the unchanged
source model hash and the remapped V2 graph. The standard V2 initial-draft
transaction enforces ownership, idempotent operation IDs, and refusal to overwrite
an existing V2 draft. Identical operation retries are safe; changing payload
under the same ID is a conflict.

## Explicit exclusions

- No automatic rescheduling or publishing.
- No flattening of nine-day or other nonweekly cycles into V1 weeks.
- No import/export of revision histories beyond the original draft, or later
  availability and composition authoring state.
- No transfer of historical completion/health data, publication identities,
  offline attempts, or device credentials.
- No V2 execution or completion authority.

Later revision-aware interchange must reconstruct the authoritative current
graph and independently reconcile each typed adjunct and evidence record before
lifting these restrictions.

## Audited revision-state read (not importable)

`GET /api/paideuo/programs/{programId}/v2/interchange/revision-state`

Equivalent MCP tool: `export_v2_program_revision_state` with
`programId` and `programs:read` scope.

Returns `kind: "v2_program_revision_state"`, `importable: false`,
the **current persisted V2 graph**, a confirmed draft-reschedule receipt
summary, a revision count, and a deterministic `stateHash`. This is a
provenance-bearing inspection artifact and includes persistence identifiers.
It is deliberately incompatible with `import_v2_program_draft`.

The endpoint verifies that each recorded reschedule refers to the same
persisted contribution, that repeated changes chain correctly, and that
the final persisted placement matches the latest amendment. Unsupported
revision kinds, divergent receipt or contribution data, and any staging,
reservation or published execution inventory return a conflict rather than
silently dropping that evidence. It never enables execution or completion.

**Do not** change the original `v2_program_interchange` import schema to
accept revision-state exports. A subsequent revision-aware import needs its
own replay and provenance-preservation design.

## Transfer an audited draft with confirmed moves

Two separate REST endpoints support a **portable** transfer document:

- `GET /api/paideuo/programs/{programId}/v2/interchange/revision-transfer`
- `POST /api/paideuo/programs/{targetProgramId}/v2/interchange/revision-transfer`

Equivalent MCP operations are `export_v2_program_revision_transfer`
(`programs:read`) and `import_v2_program_revision_transfer`
(`programs:write`).

The export is `kind: "v2_program_revision_transfer"` and contains the
initial authored graph, server-owned date anchor (if present), confirmed
rescheduling receipts, final placement manifest, and a canonical
`transferHash`. Unlike the read-only `v2_program_revision_state` view, it
contains no source database record IDs. Import accepts
`{ "operationId": "<stable-id>", "document": <complete-export> }`.

Import creates the target draft graph and schedule anchor with new database
identities. Each rescheduling amendment is replayed in order in a single
transaction. New revision receipt IDs and operation IDs are generated for
the target while the original operation ID and request hash are retained as
source provenance, **not** as permission to replay the source command.
Target revision receipt chains and final placements remain inspectable.
Operation-ID retries return the original target receipt; an existing draft,
calendar schedule, or published execution inventory blocks import.

Configured initial-graph drafts may include optional `configuration` containing
`availability` (the current availability spec, or null) and
`compositionBindings` (the current explicit bindings, or null). This field is
included in the transfer hash when present; older documents without it retain
their original hash. The server checks persisted configuration against its
source revision evidence. Import applies the current configuration through the
normal authoring validators and creates fresh target configuration revisions
in the same transaction. The source configuration history is not replayed;
the source transfer hash is retained as provenance. Unknown or invalid
configuration cannot confer publication authority. Graph-only export refuses
anchored or configured drafts instead of silently omitting their configuration.

Native phase-authoring drafts use the optional `phasePlan` extension rather
than a flattened graph. The digest binds the details, original commands and
final graph. The importer re-previews and confirms each command on the empty
target, creates its own receipt and record identities, and verifies that the
replayed graph matches. Destination name is retained; objective and civil dates
come from the source. Materialized compositions remain nonportable.

This format excludes all published/staged sessions, historic results,
device registrations, offline pending attempts, and execution authority.
Interchange does **not** imply that the imported plan is ready to publish
or execute. Both programs still require independent validation for their
respective scheduling and offline-device evidence.

## Android V2 planning consumer

Android `V2DraftPlanReader` now performs a read-only GET of the audited
`v2_program_revision_state` representation. It exposes arbitrary-length
cycles, independent track identities, protected relative rest days, and the
**current persisted** contribution placement dates to a V2 planning review.

This reader does not update `ScheduleDatabase`, the V1 calendar/session
cache, workout execution state, or local offline attempt journals. It checks
the expected program identity and that the server envelope explicitly denies
importability, V2 execution, and completion. It is a consumer-side foundation,
**not yet a navigable Train or Plan screen**. Published programs remain
excluded by the draft-only revision-state endpoint, and a later consumer
must use the distinct V2 published-execution contract.

## Program authoring and MCP parity

The Programs workspace creates cycle-based programs by default. The UI uses
ordinary program terminology (draft, training plan, published plan and
active); schema versions remain explicit in the internal contracts and
interchange formats. The weekly-format creation option is no longer exposed
in the Programs workspace. Compatibility handlers remain available for
existing clients and migration evidence.

The web and MCP surfaces invoke the same owner-scoped program handlers:

| Operation                                                        | MCP tool                           | Required scope   |
| ---------------------------------------------------------------- | ---------------------------------- | ---------------- |
| Create a draft with repeated microcycle and schedule anchor      | `create_native_program`            | `programs:write` |
| Read the schedule anchor                                         | `get_program_schedule_anchor`      | `programs:read`  |
| Review containing cycles                                         | `preview_program_cycle_structure`  | `programs:read`  |
| Confirm containing cycles                                        | `confirm_program_cycle_structure`  | `programs:write` |
| Review complete relative-day pattern                             | `preview_program_relative_days`    | `programs:read`  |
| Confirm complete relative-day pattern                            | `confirm_program_relative_days`    | `programs:write` |
| Review ordered draft workouts for one training/mixed day         | `preview_program_workouts`         | `programs:read`  |
| Confirm ordered draft workouts                                   | `confirm_program_workouts`         | `programs:write` |
| Review independent cycle-relative tracks and workout assignments | `preview_program_tracks`           | `programs:read`  |
| Confirm independent cycle-relative tracks and assignments        | `confirm_program_tracks`           | `programs:write` |
| Read audited current draft state                                 | `export_v2_program_revision_state` | `programs:read`  |

Cycle hierarchy authoring optionally accepts `microcyclesPerMesocycle` in the
preview and confirm command. It must be a positive integer divisor of the
initial repeat count. The resulting equal-length mesocycle instances contain
the existing microcycle instances without changing their keys, ordinal,
dates or the anchor. Omitting the property preserves the original one-container
command and its historical receipt hashes. This is available before the first
relative-day edit only; each mesocycle uses the same microcycle definition.
Independent phase patterns and unequal grouping are not supported by this command.

Track authoring optionally accepts `repeatAssignments` on each track: a list
of `{workoutKey, ordinals}` entries selecting a nonempty subset of the actual
microcycle ordinals for a workout assigned to that track. Omission means every
repeat. The server persists matching rule selectors and explicit relative-day
bindings; a whole track/day recurrence is omitted only when every assigned
workout on that slot is inactive. The remaining contributions retain their
original identities. Preview/confirm, ownership, replay and revision audit
are unchanged. No published or migrated data is modified.

For each edit, pass the returned canonical command plus `programId`,
`previewHash`, and an operation ID with the required prefix and UUID
(`hierarchy:`, `relative-days:`, `workouts:`, or `tracks:`). Retry the exact same
confirmation after an uncertain outcome. Creation accepts an unprefixed
UUID. Draft workouts are intentions, not executable prescriptions. Tracks assign existing workouts to cycle-relative rules, but do not materialize contributions or publish sessions. Tracks may be named and saved empty after saving a classified day pattern. An optional `dayEdit: {dayIndex, workouts}` on the track preview/confirm command atomically replaces the ordered intentions for a classified training or mixed day and the complete track assignments. Preserve existing session keys when editing; omit deleted keys from track assignments. Empty tracks produce no recurrence slots. Confirmed day edits update rule snapshots and retain track IDs; the same reviewed command and operation ID replay safely after later edits. The separate workouts endpoint remains the pre-track compatibility path. Calendar-relative and absolute tracks, later day-pattern changes, and structured exercise authoring remain subsequent increments.
Neither surface bypasses protected rest, stale previews, migration fences,
publication restrictions or offline evidence checks. Old MCP tool names and
wire versions stay supported; the old `create_draft` tool is for the
weekly-format compatibility workflow, not new cycle-based programs.

### Definition of done for future program authoring

Every new user-facing program-authoring action must be delivered with a
matching MCP contract and the same underlying handler in the same feature
increment. Document the input schema, read/write scopes, preview/confirm
semantics, and operation identity. Add tests for tool discovery, scope denial,
foreign ownership, invalid and stale requests, REST/MCP cross-channel
confirmation and replay, and absence of unauthorized runtime/publication
changes. A UI-only authoring operation is not complete.

## Post-completion consumers

Native and migrated completed execution projections supplement legacy performed
load history. Health Connect can import to a completed V2 execution using its
verified timing and exact publication seal. The separate recording store does
not change the immutable result. Repeating an upload is idempotent; a partial
upload cannot discard saved samples. Native Google Health cloud sync and
custom HR component-range editing are not enabled by this import contract.
Android treats cached completed rows and acknowledged offline attempts as
protected evidence during successor refresh, including a move or omission.

## Canonical structural draft transfer (version 1)

Use the canonical transfer for current native structural authoring, including
committed drafts with variable-length microcycles. The older initial-draft and
revision-transfer envelopes remain unchanged; they do not accept this document.

- REST export: `GET /api/paideuo/programs/{programId}/v2/interchange/canonical-draft`
- REST import: `POST /api/paideuo/v2/programs/import-canonical-draft`
- MCP: `export_v2_canonical_draft` (`programs:read`, `programId`) and
  `import_v2_canonical_draft` (`programs:write`, same input as REST).

The owner-scoped export replays the authoritative unpublished draft, not its
frozen genesis or saved-but-uncommitted proposals. It returns
`schemaVersion: 1`, `kind: "v2_canonical_draft_transfer"`, program
`metadata` (name, objective, description), the civil-day `anchor` (including
a nullable end date for empty drafts), the complete canonical `model`,
a deduplicated `references` manifest, and `transferHash` (SHA-256 of the
canonical JSON for all other document fields). The hash detects changes; it
is not a signature, ownership proof, or authorization token.

Import creates a **new** native draft with an explicitly selected unique name
and a stable UUID `operationId`. Supply the exact document and four mapping
arrays, even when a group is empty:

```json
{
  "name": "Imported program",
  "operationId": "f6cee809-1a50-49f1-9b09-a6dd9f5e7acc",
  "document": "<complete canonical export object>",
  "mappings": {
    "exercises": [],
    "sessionPrescriptions": [],
    "trainingGoals": [],
    "recoveryProtocols": []
  }
}
```

Each mapping entry contains `source` (the exact manifest entry) and
`target` (the corresponding existing, owned destination reference).
Exercises use record IDs; each planning reference uses
`{ "key": "...", "version": 1, "contentHash": "..." }`.
For same-owner imports, identity mappings are allowed but must be explicit.
Do not use a library's latest version implicitly. Each source reference must
be mapped exactly once, with no missing, duplicate, or unused mappings.
Session snapshots, including all component targets and routine placements,
must match the destination's pinned prescription after exercise remapping
(except the assignment-specific AM/PM label). Training goal and recovery
protocol mappings are explicit destination choices, not a claim of identical
payloads. The importer never copies goal measurement records, goal assessments,
library version chains, or protocol execution results; create required owned
destination entities separately.

Program identity and local draft/definition revision history are regenerated;
stable cycle, instance, assignment, track, rule, component, and program-track
keys, rule versions, relative planning metadata, and civil dates/timezone are
retained. Goal bindings, recovery-protocol references, availability windows,
session placement, repeated ordinal selections and pinned session links
remain explicit. The graph is validated, saved, previewed and committed with
ordinary native structural authoring inside one transaction. Draft-only
publication blockers may remain; import is not publication. Successful creation
returns 201 with `programId`, `transferHash`, `publicationVersion: 0`
and `replayed: false`. An identical retry returns 200 with the same ID;
changed requests under the same operation ID conflict. No existing program is
overwritten.

V1 of this envelope rejects non-fixed scheduling, legacy recovery assignment
snapshots, occurrence-specific changes, unsupported graph fields, staged or
published programs, and execution or device evidence. The planning-only
recovery protocol *reference* is supported, but executable recovery semantics,
mixed recurrence, and cross-device evidence acceptance remain separate work.
No database migration or new publication path is required.
