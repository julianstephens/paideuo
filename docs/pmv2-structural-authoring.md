# Native structural authoring (backend)

The native fixed-day phase editor and converted native GPP programs have an
audited initial graph. This PR adds a canonical authoring representation and
an explicit future structural successor workflow. The existing physical graph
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
  The canonical graph does not contain a second editable copy of that content.
- Track recurrence and rule version generate contribution occurrences. A
  published execution is the immutable executable session seal; actual workouts
  and accepted execution results are evidence, not authoring input.
- Physical names and existing receipt fingerprints remain unchanged. Initial
  authoring routes and the raw persistence graph are compatibility contracts.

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
evidence may be authored. The effective date must be a future microcycle
boundary, or the day immediately following the existing horizon. A revised
model can add, remove, reorder, resize or vary future cycles and modify future
day/track/prescription assignments. Unedited historical instances, dates,
rest policies and source prescriptions must match the base. Rule content changes
at a retained identity require a higher prescription version.

Save is idempotent under the stable operation ID. An edit creates a new draft
snapshot with a new operation ID; the prior snapshot is retained. Preview sends
`draftId` and returns a sealed `previewId` / `previewHash`, the proposed
anchor, changes and conflicts. It does not select or publish anything. Commit
sends `draftId`, a distinct stable `operationId`, `previewId` and
`previewHash`. The backend recomputes the preview in the successor transaction.
The selected version, immutable receipt, publication membership, execution seals
and structural snapshot hash are committed atomically. Replaying the exact
commit returns its receipt. A stale preview cannot commit.

The source graph and genesis anchor are never overwritten. Published workspace,
annual/period consumers using that workspace, anchor reads and later native
revision assessment use the verified selected structural version. Ordinary
occurrence revisions remain separate and carry the selected structural version
forward. The legacy resize-cycle command intentionally directs callers to this
explicit draft mechanism rather than deriving ambiguous changes from a day
count alone.

## Safety and rollout

Migration 1760000103 adds only the private immutable structural draft collection,
its uniqueness index and update/delete fences. Release planning verifies presence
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

The structural successor API targets selected native fixed-day phase
publications, including converted native programs with that authoring ledger.
Initial unpublished phase authoring still uses the existing append/pattern
routes, and arbitrary advanced composition/availability policies are not
silently flattened into fixed-day authoring. Neither older editor DTOs nor V1
collections are deleted: those consumers and UX migration must be addressed
separately. Production parity cannot be inferred from repository tests; verify
the live recovered GPP history and backups after deployment.
