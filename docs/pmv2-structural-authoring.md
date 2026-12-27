# Native structural authoring (backend)

The native fixed-day phase editor and converted native GPP programs have an
audited initial graph. This PR adds a canonical authoring representation and
an explicit unpublished structural draft and future successor workflow. The existing physical graph
and all prior publication/recorded-workout evidence remain immutable. This is
not a new scheduler or publication authority.

## Domain vocabulary

- Cycle definitions represent macrocycles, mesocycles and microcycle patterns.
- A cycle instance has a stable key and a versioned relative-day interval.
  Reordering changes positions/intervals, not identity. To vary one microcycle,
  give that instance a new pattern definition with its own stable key and
  day/track rules; preserve the instance key. The server versions definitions.
- A relative-day workout is a **session assignment**: key, type and explicit
  track/rule binding. The versioned rule snapshot is the **session prescription**.
  Before assignment only, an unbound session holds its own `prescription` snapshot;
  assigning it moves that content to the rule and removes the inline copy.
  The canonical graph does not contain a second editable copy of that content.
- Track recurrence and rule version generate contribution occurrences. A
  published execution is the immutable executable session seal; actual workouts
  and accepted execution results are evidence, not authoring input.
- Physical names and existing receipt fingerprints remain unchanged. Initial
  authoring routes and the raw persistence graph are compatibility contracts.
  The first committed canonical edit freezes compatibility writes to the original
  graph. Legacy phase and single-cycle receipts remain auditable genesis evidence.

## Owner API and MCP parity

The REST root is `/api/paideuo/programs/{programId}/v2/structural-revision`.
All endpoints use the existing authenticated owner and transaction machinery.
The MCP adapters call exactly the same handlers.

| HTTP | MCP tool | Scope |
| --- | --- | --- |
| GET root | get_program_structural_revision | programs:read |
| POST /save | save_program_structural_draft | programs:write |
| POST /preview | preview_program_structural_revision | programs:read |
| POST /commit | commit_program_structural_revision | programs:write |

GET returns the canonical `model`, effective `anchor`, selected
`publicationVersion`, `authorityBasis` and saved immutable drafts. Save sends
`operationId`, `expectedPublicationVersion`, `expectedAuthorityBasis`,
`effectiveLocalDate` and the complete proposed `model`. Preserve stable keys;
use fresh keys for new entities. No execution contributions or historical
evidence may be authored. For an already selected publication, the effective date must be a future microcycle
boundary, or the day immediately following the existing horizon. A revised
model can add, remove, reorder, resize or vary future cycles and modify future
day/track/prescription assignments. Unedited historical instances, dates,
rest policies and source prescriptions must match the base. Rule content changes
at a retained identity require a higher prescription version.

For publication version **0**, GET also returns `draftRevision`, and
`authorityBasis` identifies the current unpublished graph, not an execution
selection. `effectiveLocalDate` means the proposed program start, and the
graph may change timezone, hierarchy, microcycle lengths, pattern definitions,
day classification, track/session assignments, repeat selection and component
prescriptions without historical boundary restrictions. A details-only program
can have an empty graph and a null end date. Repeat-selection omit dates are
derived from actual instances rather than copied across a changed horizon.

An unpublished structural preview reports `publicationBlockers` independently
of `commitEnabled`. A valid incomplete graph can be committed without assignment
or components; it cannot publish until all fixed-day assignments are executable
and references are owned. Committing version 0 increments only `draftRevision`.
It neither stages, reserves, publishes, selects, nor activates workouts. Review
the committed graph using `phase-schedule/preview` (MCP
`preview_program_phase_schedule`), and confirm the exact publication hash with
`phase-publication/confirm` (MCP `confirm_program_phase_publication`).
First publication starts at version 1 only after explicit selection. The stage
receipt binds the canonical draft basis and graph hash; selection, workspace,
calendar and later structural revisions re-audit that proof. Single-cycle
genesis anchors are retained in the proof if the first publication changes them.

Save is idempotent under the stable operation ID. An edit creates a new draft
snapshot with a new operation ID; the prior snapshot is retained. Preview sends
`draftId` and returns a sealed `previewId` / `previewHash`, the proposed
anchor, changes and conflicts. It does not select or publish anything. Commit
sends `draftId`, a distinct stable `operationId`, `previewId` and
`previewHash`. The backend recomputes the preview in the successor transaction.
For a selected publication, the selected version, immutable receipt, publication membership, execution seals
and structural snapshot hash are committed atomically. Replaying the exact
commit returns its receipt. A stale preview cannot commit.

The source graph is never overwritten. A selected-publication genesis anchor is never overwritten; a prior single-cycle draft anchor is replaced only in the first-publication transaction and bound into the proof. Published workspace,
annual/period consumers using that workspace, anchor reads and later native
revision assessment use the verified selected structural version. Ordinary
occurrence revisions remain separate and carry the selected structural version
forward. The legacy resize-cycle command intentionally directs callers to this
explicit draft mechanism rather than deriving ambiguous changes from a day
count alone.

## Safety and rollout

Migration 1760000103 adds only the private immutable structural draft collection,
its uniqueness index and update/delete fences. An unpublished whole-program
delete removes authoring receipts before structural proposals; staged or
published evidence keeps the proposals protected. Release planning verifies presence
of all four schema objects against the migration journal. Existing GPP conversion,
history, execution results and prior selected publications are not rewritten.
A down migration refuses to discard authored drafts. The release should retain
the existing stopped backup/verification safeguards.

Structural publication fails closed for a changed or removed completed,
historical, unreconciled-downloaded or independently revised execution. Prior
skips are not implicitly resurrected. Existing unaffected seals are retained
byte-for-byte; a moved unchanged prescription retains its execution identity;
a replaced prescription gets a new execution reservation. All candidate
workouts must reconcile with the new cycle workspace and protected rests.

## Boundary of this change

Canonical structural authoring supports details-only and existing native
phase/single-cycle drafts, and selected native fixed-day publications including
converted native GPP. Existing phase, hierarchy, relative-day, workout and
track routes remain available for their original representable drafts **until
canonical adoption**; afterward they fail closed rather than modifying frozen
genesis rows. Both publication paths share the canonical fixed-day compiler.
The old raw graph is audit evidence, not the current graph. Read current state
via structural GET or the canonical revision-state audit, and inspect the
committed schedule via the existing calendar review. Save-as-template supports
canonical microcycle/session identity, using the authority basis as stateHash
and a rule key when a repeat variant is ambiguous.

Canonical draft interchange exports the committed graph with a versioned hash
and explicit owned reference remapping into a new independent draft; see
[canonical structural draft transfer](v2-interchange.md#canonical-structural-draft-transfer-version-1).
It does not replay source revision history, and the legacy transfer format still
refuses to export stale genesis. Advanced
composition, availability and non-fixed scheduling policies are outside this
fixed-day scope; they are not silently flattened. No frontend or Android UX
changes are included. Production parity cannot be inferred from repository
tests; verify the live recovered GPP history and backups after deployment.
