# Program Model V2 — domain and temporal contract

**Status:** Proposed design contract for review · **Version:** 0.2.0 · **Issue:** [#124](https://github.com/julianstephens/paideuo/issues/124) · **Updated:** 2026-12-14

This document defines V2 semantics; it does **not** claim that the schema, API, or scheduling engine implements them. Implementation belongs to #125–#136. The target runtime is V2-only after a one-time, verified migration of the existing GPP history. No permanent V1 compatibility layer is planned. References: [V1 program reference](program-reference.md), [workout reference](workout-reference.md), [analysis contracts](planning-analysis.md), [decisions](program-model-v2-decisions.md), and [canonical fixtures](examples/program-model-v2-fixtures.json).

## 1. Non-negotiable boundaries

1. **Periodization, prescription, placement, availability, and composition are distinct.** Cycle hierarchy defines the training sequence and objectives; tracks define independent recurrence; occurrences carry a prescription; scheduling produces dated proposals; availability constrains placement; composition explicitly assembles contributions into executable sessions.
2. **No implicit seven-day model.** Seven days is one valid cycle length, not the unit of training time. Calendar week is a view/aggregation, never an authoring key for V2. Cycle boundaries and dates use IANA time zones and civil-day semantics.
3. **Fixed-time is the default.** Fixed, sequential, and hybrid policies are supported by effective inheritance. A missed day never silently changes a published future date under any policy.
4. **Publication and rescheduling are intentional transactions.** Preview first; validate state and conflicts; explicitly confirm; atomically commit with revision and idempotency evidence. Calendar projections are read models, not independently edited source plans.
5. **Snapshots and execution evidence are immutable historical facts.** Editing a template, cycle or track does not rewrite completed/past/published prescriptions. Corrections append auditable revisions; completed results persist.
6. **Recovery is not a normal workout.** A protected rest day may optionally carry a unique or reusable recovery protocol. A protocol's execution is not equivalent to a recovery review outcome; no protocol means existing rest UI fallback. Unknown/offline/error does not mean no assignment.
7. **Constraints are validated, not secretly optimized.** Never silently drop, move, duplicate, merge, or override contributions. The user explicitly resolves capacity and recovery conflicts.
8. **One athlete/owner boundary per record.** The backend validates ownership and program membership for every reference; a client cannot import/cross-link another owner's track, template, protocol or evidence.

## 2. Canonical concepts and identity

| Concept                       | Identity and shape                                                                                                                                | Governing rules                                                                                                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Program                       | \`programId\`, owner, timezone, modelVersion, state                                                                                               | Can hold optional cycle hierarchy and independent tracks; ordinary one-cycle programs remain valid.                                                                 |
| Cycle definition              | \`cycleDefinitionId\`, programId, optional parentDefinitionId, kind \`macro                                                                       | meso                                                                                                                                                                | micro\`, durationDays, ordering, objectives                              | Positive integer duration, explicit parent containment, no cyclic ancestry; same-kind nesting is disallowed in v0.1. A microcycle can be direct under program.                                                                              |
| Cycle instance                | \`cycleInstanceId\`, definitionId, parentInstanceId?, ordinal, \`startRelativeDay\`, \`endRelativeDayExclusive\`                                  | Definition reusable; each occurrence has stable identity, ordered placement and a bounded interval. Child instance interval is inside parent instance interval.     |
| Relative training day         | \`relativeDayId\`, cycleDefinitionId, dayIndex (1-based), kind \`training                                                                         | rest                                                                                                                                                                | mixed\`                                                                  | Calendar weekday has no meaning here. One day can hold zero, one or multiple prescriptions. \`rest\` may carry recovery assignments; ordinary training contribution conflicting with protected rest is invalid without explicit resolution. |
| Programming track             | \`trackId\`, programId, optional scopeCycleDefinitionId, temporalBasis \`cycle_relative                                                           | calendar_relative                                                                                                                                                   | absolute_date\`, priority, recurrence, defaultPolicy?, prescriptionRules | Track is **not** an objective or a cycle. A track can be independent of the cycle tree, e.g. Saturday supplements. Variations/undulation can change a prescription independent of time basis.                                               |
| Prescription definition       | \`prescriptionId\`, templateId?, typed session/component rules, optionality, measurements, duration/intensity                                     | May include reusable components and recovery protocols. Typed fields only; no scripting expressions.                                                                |
| Track contribution occurrence | \`contributionOccurrenceId\`, trackId, sourceRuleId, recurrenceOrdinal, cycleInstanceId?, relativeDayIndex?, prescriptionVersion, placementIntent | Stable across date moves and recomposition. Retain original date, current planned date, attribution and snapshot version.                                           |
| Workout composition           | \`compositionId\`, hostIntent (explicit window/session), ordered contributionOccurrenceIds, ruleVersion                                           | Coincident dates do not imply merging. Determine host explicitly; preserve composition provenance and all constraints.                                              |
| Executable scheduled session  | Existing \`paideuo_scheduled_sessions.id\` or a stable V2 successor ID, scheduledDate, originalDate, source provenance and snapshot               | Multiple contributions can form one session, each with distinct source identity. Execution attaches to this stable ID; future recomposition must not erase results. |
| Availability                  | \`availabilityRuleId\`, recurrence/exception, window, equipment, maxDuration, preference/constraint class                                         | Independent of training recurrence. Changes trigger proposal previews; protected rest remains a hard constraint unless explicitly overridden.                       |
| Revision                      | \`revisionId\`, operationId, actor, reason, before/after, source revision, affected contributions/sessions, timestamp                             | Optimistic lock + idempotency; explicit no-op, rejection and conflict semantics. Undo is a compensating revision, not historical deletion.                          |
| Recovery assignment           | \`recoveryAssignmentId\`, restDayOccurrenceId, protocolDefinitionId? or oneOffSnapshot, recurrence/override                                       | Optional. No protocol preserves legacy rest display. Execution and recovery review are separate evidence.                                                           |
| Objective phase               | \`objectivePhaseId\`, typed quality, priority, applicable interval, metrics                                                                       | Multiple objectives can overlap. Attribution through contributions, not duplication of sessions; #132 owns evaluator integration.                                   |

The names above are **logical entities**, not a mandate for one database collection per row. #125 selects physical PocketBase collections and indexes. Use dedicated collections for independent identities, ownership, lifecycles and queries; use validated, versioned structured JSON for recurrence, policies, constraints and prescription details. Enforce owner identity and reference validation server-side.

### Logical ERD (cardinalities)

\`\`\`mermaid
erDiagram
PROGRAM ||--o{ CYCLE_DEFINITION : defines
CYCLE_DEFINITION o|--o{ CYCLE_DEFINITION : parent
CYCLE_DEFINITION ||--o{ CYCLE_INSTANCE : instantiates
CYCLE_DEFINITION ||--o{ RELATIVE_DAY : contains
PROGRAM ||--o{ PROGRAMMING_TRACK : contains
CYCLE_DEFINITION o|--o{ PROGRAMMING_TRACK : scopes
PROGRAMMING_TRACK ||--o{ TRACK_OCCURRENCE : projects
PRESCRIPTION ||--o{ TRACK_OCCURRENCE : snapshots
CYCLE_INSTANCE o|--o{ TRACK_OCCURRENCE : attributes
COMPOSITION ||--|{ TRACK_OCCURRENCE : assembles
COMPOSITION ||--|| SCHEDULED_SESSION : publishes
PROGRAM ||--o{ AVAILABILITY_RULE : constrains
RELATIVE_DAY ||--o{ RECOVERY_ASSIGNMENT : may_assign
RECOVERY_PROTOCOL o|--o{ RECOVERY_ASSIGNMENT : reuses
PROGRAM ||--o{ OBJECTIVE_PHASE : defines
SCHEDULED_SESSION ||--o{ REVISION : revised_by
\`\`\`

The ERD expresses logical relationships only: an occurrence may remain uncomposed or unresolved as a proposal, and a migrated scheduled session may have one source prescription represented by a single V2 contribution. An implementation **must not** require an executable session for a protected rest day. Many-to-many contribution-to-composition over time is permitted only through versioned historical revisions, never simultaneously active double publication of one occurrence.

## 3. Temporal model

- **Relative time**: cycle instance ordinal, dayIndex (1–durationDays), parent-local offset, and half-open relative span \`[start, end)\`. A 9-day cycle has indices 1–9; a repeat increments instance ordinal, not the original definition's weekday.
- **Original planned date**: first _published_ civil date, immutable through later reschedules; an unscheduled draft has none.
- **Current planned date**: date of the latest confirmed placement; may differ due to explicit revision.
- **Window**: earliest/latest eligible local civil dates for a hybrid occurrence, inclusive, plus time-of-day and duration constraints where applicable. The proposed date is not an execution timestamp.
- **Actual time**: optional startedAt/completedAt as instants with offsets; actual local date computed using the record's schedule timezone. Log may occur after planned date without changing the planned date.
- **Timezone**: program IANA zone required for projection; local dates are \`YYYY-MM-DD\` and arithmetic advances calendar days in that zone, **not milliseconds or UTC days**. Local clock windows must specify how nonexistent DST times fail validation and how repeated times disambiguate using offset.
- **Boundary**: a cycle's \`durationDays\` and \`boundaryPolicy\` belong to periodization; \`schedulingPolicy\` controls proposal behavior. They are orthogonal.

Cycle boundaries are half-open; a child starting at the parent's final exclusive boundary is outside. Parent intervals cannot overlap sibling primary cycle instances in a single primary hierarchy unless explicitly represented as independent tracks/objective phases. Cross-year and leap-day spans are ordinary local civil-day arithmetic.

## 4. Policy inheritance, boundary, and constraints

Track active dates inherit the program or enclosing cycle range unless explicitly overridden; independent calendar-relative tracks may have optional dated start/end and exceptions. A parent boundary change updates only inherited track boundaries, never explicitly fixed ones.

Effective scheduling policy resolves **program → enclosing cycle instances outer-to-inner → track → occurrence**. A missing override inherits; final fallback is \`fixed\`. Overrides are explicit and persisted for review. A track anchored to an independent calendar recurrence has no required cycle-ancestor override. Valid policies:

| Scheduling policy   | Meaning                                                                              | On missed/unexecuted planned date                                                                              |
| ------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| \`fixed\` (default) | Dates remain anchored at publication.                                                | Overdue/unconfirmed until athlete explicitly skips or reschedules; no future changes.                          |
| \`sequential\`      | Occurrences have a required order, with proposals for moving dependent work.         | Propose a downstream shift **only upon intentional reschedule request**; published dates do not silently move. |
| \`hybrid\`          | Proposals can choose a date inside explicit eligible windows subject to constraints. | Expose eligible alternatives on request; no silent shift or override.                                          |

Boundary policies: \`fixed\` forbids changing a published cycle endpoint without an explicit structural revision; \`elastic\` permits an _approved_ endpoint change; \`bounded_elastic\` permits an _approved_ change within declared min/max, rejecting out-of-range proposals. None of these policies authorizes automatic shifts, and changing a boundary never rewrites past evidence.

Typed constraints (v0.2): \`earliestLocalDate\`, \`latestLocalDate\`, \`minRecoveryHours\`, \`maxSeparationDays\`, \`orderedAfterOccurrenceId\`, \`allowedWeekdays\`, \`fixedPlacement\`, \`protectedRest\`, \`equipmentTags\`, \`durationBudgetMinutes\`, \`hostSelection\`, \`capacityHardness\`. Hard failures block publication; preferences can be explicitly accepted with warnings, and unknown capacity must remain unverified rather than implicitly valid. Optional contributions can only be removed or moved by explicit revision. Conflicting overrides or multiple candidate hosts are reported rather than guessed.

### Mixed rhythms and session composition

Example: a 9-day climbing microcycle repeats from Monday February 1, 2027. A separate calendar-relative supplemental track recurs every Saturday (strength + mobility) with fixed-time placement and a preferred 150-minute gym window. The microcycle's Saturday content changes each week, but supplemental contributions keep their original Saturday recurrence identity. A composition rule uses a validated manual occurrence-level host selection first, then a configured host selector; it attaches supplemental contributions to a **uniquely eligible Saturday host**, checks total planned duration/ordering, and returns a conflict if the host is absent, duplicated, protected as rest, or over capacity. **Never merge merely because contributions share a date.** Missing or multiple eligible hosts leave composition unresolved. Explicit options include choose a host, publish a standalone session only if configured, choose another date where allowed, or leave unresolved. #134 defines availability; #135 implements composition.

A cycle-relative **undulating** track can vary prescription content by recurrence ordinal or phase (e.g. intensity distribution) while remaining cycle-relative. A calendar-relative track can also undulate across successive Saturdays. Variation does not imply changing the track's temporal basis.

## 5. Lifecycle and conflict matrix

| State/event                  | Canonical V2 behavior                                                                                                                                                                                                                                                                |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Draft                        | Definitions editable; proposals have no originalPlannedDate or committed revision. No executable session created.                                                                                                                                                                    |
| Publish                      | Preview and commit creates stable contribution occurrences and immutable scheduled snapshots. Existing stable session ID is retained if updating.                                                                                                                                    |
| Missed due date              | Remains overdue/planned or explicitly unresolved; neither next cycle nor other tracks automatically advance.                                                                                                                                                                         |
| Explicit skip                | Status becomes skipped with reason/time; future projections unchanged; later restore may be permitted via audited revision.                                                                                                                                                          |
| Past scheduled date          | Published past occurrence protected from automatic rewrite; any correction is separately audited and cannot erase actual evidence.                                                                                                                                                   |
| Completed workout            | Protect execution/results, measurements, heart rate, component outcomes and original prescription snapshot; future plan changes cannot mutate it.                                                                                                                                    |
| Manual move                  | Preserve originalPlannedDate and current planned date; retain manual flag and program-projected date separately; later regeneration must not overwrite manual choice. Dependency-scoped changes are proposed by default; whole-cycle/track shifts require a separate selected scope. |
| Manually edited prescription | Retain session-level snapshot; changes to upstream template/track require explicit review and cannot silently overwrite.                                                                                                                                                             |
| Deleted occurrence           | Soft-deleted/tombstoned stable source identity reserves occurrence; regeneration cannot recreate it. Explicit restore is an audited operation with eligibility checks.                                                                                                               |
| Protected rest               | Rest is an intentional day type/constraint, not a missing workout. Recovery protocol may be assigned to the date with an optional preferred local time/window (soft unless explicitly hard), executed with actual timestamps, and reviewed independently.                            |
| Multiple sessions/day        | Distinct stable scheduled session identities; shared date does not entail merging.                                                                                                                                                                                                   |
| Concurrent programs          | Owner/timezone capacity and recovery collisions surfaced across programs; never resolve by picking one program silently.                                                                                                                                                             |
| Cross-year, leap day, DST    | IANA-zone civil day/date arithmetic; actual instants tracked separately. DST gap and fold require explicit validation.                                                                                                                                                               |
| Mixed revision               | Changes to one track cannot move unrelated tracks, remove completed contributions, or double-count a composed session.                                                                                                                                                               |

**Published structural edits** (#127/#128) create a versioned cycle-definition proposal and require an explicit effective date. Default to a future cycle boundary; an earlier effective date is allowed only if no protected historical/completed evidence changes. Preview affected cycle instances, track compositions and future sessions; commit atomically with original snapshot lineage intact.

**Reschedule transaction** (#127): accept typed intent (move/postpone/skip/insert/extend/shorten), scope and expected source revision → generate dated/composition diff → validate constraints, overlaps and historical protection → return blocked/warnings/affected IDs → require explicit selected changes + operationId → revalidate and atomically commit → save immutable before/after and receipt. An undo creates a new revision. A stale preview or reused operationId with mismatched payload is rejected.

## 6. Typed contract examples (illustrative, not live API)

\`\`\`json
{
"modelVersion": 2,
"program": {"id": "gpp-2027", "timezone": "America/New_York", "defaultSchedulingPolicy": "fixed"},
"cycleDefinitions": [{"id": "capacity-a", "kind": "micro", "durationDays": 9}],
"tracks": [
{"id": "primary", "temporalBasis": "cycle_relative", "scopeCycleDefinitionId": "capacity-a",
"recurrence": {"kind": "each_cycle_instance", "relativeDayIndices": [1, 2, 4, 5, 6, 8]}},
{"id": "sat-supplement", "temporalBasis": "calendar_relative",
"recurrence": {"kind": "weekly", "weekdays": [6]},
"composition": {"kind": "attach_to_explicit_host", "hostRuleId": "long-saturday-gym"}}
],
"availability": [{"weekday": 6, "startLocalTime": "10:00", "endLocalTime": "12:30",
"maxDurationMinutes": 150, "equipmentTags": ["climbing-gym"]}],
"recovery": {"restRelativeDayIndices": [3, 7, 9], "protocolAssignment": "optional"}
}
\`\`\`

\`\`\`json
{
"contributionOccurrenceId": "primary/capacity-a/instance-2/day-8",
"trackId": "primary", "sourceRuleId": "volume-day",
"cycleInstanceId": "capacity-a-2", "relativeDayIndex": 8,
"originalPlannedDate": "2027-02-17", "plannedDate": "2027-02-18",
"scheduleTimezone": "America/New_York",
"manuallyMoved": true, "prescriptionSnapshotVersion": 3,
"actualStartedAt": null, "actualCompletedAt": null
}
\`\`\`

The date values above illustrate identity and date divergence; actual projection dates must be generated from a single canonical engine. See the machine-readable fixtures for invariant scenarios, not expected schedule engine outputs.

## 7. One-time migration and V2-only cutover

**Inventory constraint:** the connected Paideuo application was queried on December 14, 2026. It exposes one active GPP program with 15 configured weeks, 229 scheduled workout occurrences (42 completed, 187 planned), and nutrition data. There are five completed pre-GPP workouts. See [observed app inventory](program-model-v2-data-inventory.md). Therefore **the first two weeks do not represent the full stored footprint**. This application-level inventory cannot prove that orphaned rows, deleted records, attachments or unsynced Android evidence do not exist. Database-level inventory, backup and parity checks remain mandatory. Any out-of-inventory rows must block destructive cutover.

| Existing persisted source                      | Required V2 outcome                                                    | Evidence / cutover validation                                                                                                                     |
| ---------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Programs, blocks, week definitions             | V2 program + appropriate cycles and relative days                      | Preserve training intent, order, week metadata, rest constraints and IDs/traceable mapping.                                                       |
| Weekday-based GPP slots and prescriptions      | Calendar-relative weekly anchored tracks plus V2 prescription versions | Preserve exact known dates, weekdays, components and optionality; no implicit floating conversion.                                                |
| Existing published sessions                    | V2 scheduled sessions and contribution provenance                      | Preserve stable session identities, original/program/current scheduled dates, snapshots, manual edits/moves, skip/deletion flags.                 |
| Executed workouts and results                  | Existing execution IDs and V2-attributed evidence                      | Verify all set/component results, duration, RPE, measurements, HR linkage, actual timestamps and notes survive.                                   |
| Historical revisions and reviews               | Historical evidence retained with original source IDs                  | Do not recalculate results or invent missing historical cycle/day attribution.                                                                    |
| Nutrition, imports and offline Android records | V2 consumer contracts                                                  | Inventory and reconcile existing data; switch web, Android, import and MCP together or behind a bounded cutover gate, not a perpetual V1 adapter. |

**Cutover algorithm (#125/#131):** (1) verify data inventory including orphaned/offline records; (2) back up all existing database records and attachments; (3) dry-run a deterministic one-time conversion into V2 entities with old→new ID map; (4) compare planned dates, component snapshots, counts, source linkage and historical results field by field; (5) stop on unknown records, conflicts or unmatched evidence; (6) execute transactionally (or provide a recoverable staged commit where transactions cannot span attachments); (7) verify after cutover on backend, web, Android, import and MCP; (8) retire V1 authoring/scheduling paths only after the V2 consumers are live. Rollback restores the backup and never deletes or fabricates completed training evidence.

### Staged release gates

1. **#124 domain approval:** versioned specification, ERD, accepted design choices and fixtures; no runtime behavior changed.
2. **#125 migration and persistence:** V2 entities, validation, GPP inventory, backup, dry-run, parity assertions and gated one-time cutover. Do not maintain V1 as a supported post-cutover program mode.
3. **#126/#134/#135 scheduling foundation:** implement deterministic track projections, availability and composition and compare the GPP golden dates and identities with migration results.
4. **#127 safe revision mechanism:** versioned structural edits, dependency-scoped moves, optimistic locking, idempotent receipts and history protection.
5. **#128/#129 web authoring and views:** enable published V2 programs only when the scheduling and migration gates pass.
6. **#131 Android/import/MCP cutover:** validate versioned V2 contracts, offline records and non-lossy rollback before decommissioning V1 paths.
7. **#130/#133/#132 analytics/nutrition/objectives:** build cycle-aware attribution without fabricated history.

## 8. Acceptance fixtures and tests

Canonical cases are in [\`examples/program-model-v2-fixtures.json\`](examples/program-model-v2-fixtures.json): 5-, 7-, 9-, 10- and 14-day cycles; tapering macrocycle; multi-objective overlap; fixed Saturday supplemental overlay; late sequential day; hybrid windows and protected-rest collision; one-off/reusable/unassigned recovery; leap/DST dates. These are **contract examples**, not tests of an unimplemented engine.

Implementation tests must assert stable IDs across re-projection, no duplicate contribution publication, 1-based day-index bounds, containment and time-zone validity; blocked conflict previews; explicit idempotent commits; GPP historical schedule and result parity before cutover; Android offline evidence reconciliation; no fabricated adherence or recovered history. #125–#131 own executable test suites; documentation-only #124 cannot legitimately claim those tests pass.

### Policy clarification (accepted in #124)

Sequential revision previews use dependent-occurrence propagation as their **default**, not a whole-cycle shift. Whole-cycle and whole-track shifts remain explicit alternatives. Any impact on independently calendar-anchored tracks requires their explicit inclusion. Published cycle edits use versioned proposals and explicit effective dates rather than mutating a live cycle definition in place. Recovery protocol preferred times are soft by default and do not reclassify rest-day activity as training.

## 9. Explicit non-goals

No user-defined scripts, performance-triggered automatic schedule editing, implicit composition on same date, automatic advancement after missed dates, fabricated recovery confirmation, or speculative workload apportionment from a mixed workout. Progression evaluations remain governed by #120–#123; #132 integrates objective phases without creating a second evaluator. Screenshots in \`screenshots/mockups/WEB/07–19\` communicate UX intent, not an API or validation authority.
