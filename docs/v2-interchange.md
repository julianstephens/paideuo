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
  "document": { "schemaVersion": 2, "kind": "v2_program_interchange", "sourceProgramKey": "<source-program-id>", "model": {}, "modelHash": "<sha256>" }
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

This format deliberately excludes programs with availability overrides or
explicit composition bindings; the server rejects export rather than losing
that state. It also excludes all published/staged sessions, historic results,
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

## Web Plan presentation

Program detail now requests the read-only V2 revision-state endpoint and,
when an audited draft is present, displays its cycle lengths, independent
tracks, protected relative rest days, and current contribution placements.
The legacy block/week editor is explicitly labeled as legacy and continues
to operate on its existing V1 structures; V2 records are never converted to
V1 weeks, scheduled sessions, or executable calendar entries. A 404 from
the V2 revision-state endpoint means there is no draft to show. Other
unverifiable V2 responses display a diagnostic notice rather than silently
falling back to a misrepresented weekly plan.

This is a V2 **draft inspection** surface, not a V2 editing workflow or
a replacement for annual planning. Published V2 execution remains a
separate authoritative API and is not made executable by this view.
