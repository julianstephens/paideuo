# Program Model V2 — domain and temporal contract

**Status:** Proposed design contract for review · **Version:** 0.1.0 · **Issue:** [#124](https://github.com/julianstephens/paideuo/issues/124) · **Updated:** 2026-12-14

This document defines V2 semantics; it does **not** claim that the schema, API, or scheduling engine implements them. Implementation belongs to #125–#136. V1 behavior remains authoritative until an explicit per-program V2 activation. References: [V1 program reference](program-reference.md), [workout reference](workout-reference.md), [analysis contracts](planning-analysis.md), [decisions](program-model-v2-decisions.md), and [canonical fixtures](examples/program-model-v2-fixtures.json).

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

| Concept | Identity and shape | Governing rules |
|---|---|---|
| Program | \`programId\`, owner, timezone, modelVersion, state | Can hold optional cycle hierarchy and independent tracks; ordinary one-cycle programs remain valid. |
| Cycle definition | \`cycleDefinitionId\`, programId, optional parentDefinitionId, kind \`macro|meso|micro\`, durationDays, ordering, objectives | Positive integer duration, explicit parent containment, no cyclic ancestry; same-kind nesting is disallowed in v0.1. A microcycle can be direct under program. |
| Cycle instance | \`cycleInstanceId\`, definitionId, parentInstanceId?, ordinal, \`startRelativeDay\`, \`endRelativeDayExclusive\` | Definition reusable; each occurrence has stable identity, ordered placement and a bounded interval. Child instance interval is inside parent instance interval. |
| Relative training day | \`relativeDayId\`, cycleDefinitionId, dayIndex (1-based), kind \`training|rest|mixed\` | Calendar weekday has no meaning here. One day can hold zero, one or multiple prescriptions. \`rest\` may carry recovery assignments; ordinary training contribution conflicting with protected rest is invalid without explicit resolution. |
| Programming track | \`trackId\`, programId, optional scopeCycleDefinitionId, temporalBasis \`cycle_relative|calendar_relative|absolute_date\`, priority, recurrence, defaultPolicy?, prescriptionRules | Track is **not** an objective or a cycle. A track can be independent of the cycle tree, e.g. Saturday supplements. Variations/undulation can change a prescription independent of time basis. |
| Prescription definition | \`prescriptionId\`, templateId?, typed session/component rules, optionality, measurements, duration/intensity | May include reusable components and recovery protocols. Typed fields only; no scripting expressions. |
| Track contribution occurrence | \`contributionOccurrenceId\`, trackId, sourceRuleId, recurrenceOrdinal, cycleInstanceId?, relativeDayIndex?, prescriptionVersion, placementIntent | Stable across date moves and recomposition. Retain original date, current planned date, attribution and snapshot version. |
| Workout composition | \`compositionId\`, hostIntent (explicit window/session), ordered contributionOccurrenceIds, ruleVersion | Coincident dates do not imply merging. Determine host explicitly; preserve composition provenance and all constraints. |
| Executable scheduled session | Existing \`paideuo_scheduled_sessions.id\` or a stable V2 successor ID, scheduledDate, originalDate, source provenance and snapshot | Multiple contributions can form one session, each with distinct source identity. Execution attaches to this stable ID; future recomposition must not erase results. |
| Availability | \`availabilityRuleId\`, recurrence/exception, window, equipment, maxDuration, preference/constraint class | Independent of training recurrence. Changes trigger proposal previews; protected rest remains a hard constraint unless explicitly overridden. |
| Revision | \`revisionId\`, operationId, actor, reason, before/after, source revision, affected contributions/sessions, timestamp | Optimistic lock + idempotency; explicit no-op, rejection and conflict semantics. Undo is a compensating revision, not historical deletion. |
| Recovery assignment | \`recoveryAssignmentId\`, restDayOccurrenceId, protocolDefinitionId? or oneOffSnapshot, recurrence/override | Optional. No protocol preserves legacy rest display. Execution and recovery review are separate evidence. |
| Objective phase | \`objectivePhaseId\`, typed quality, priority, applicable interval, metrics | Multiple objectives can overlap. Attribution through contributions, not duplication of sessions; #132 owns evaluator integration. |

The names above are **logical entities**, not a mandate for one database collection per row. #125 selects physical tables/collections, indexes and backfill strategy.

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

The ERD expresses logical relationships only: an occurrence may remain uncomposed or unresolved as a proposal, and a legacy scheduled session may have one source prescription but no V2 composition record. An implementation **must not** require an executable session for a protected rest day. Many-to-many contribution-to-composition over time is permitted only through versioned historical revisions, never simultaneously active double publication of one occurrence.

## 3. Temporal model

- **Relative time**: cycle instance ordinal, dayIndex (1–durationDays), parent-local offset, and half-open relative span \`[start, end)\`. A 9-day cycle has indices 1–9; a repeat increments instance ordinal, not the original definition's weekday.
- **Original planned date**: first *published* civil date, immutable through later reschedules; an unscheduled draft has none.
- **Current planned date**: date of the latest confirmed placement; may differ due to explicit revision.
- **Window**: earliest/latest eligible local civil dates for a hybrid occurrence, inclusive, plus time-of-day and duration constraints where applicable. The proposed date is not an execution timestamp.
- **Actual time**: optional startedAt/completedAt as instants with offsets; actual local date computed using the record's schedule timezone. Log may occur after planned date without changing the planned date.
- **Timezone**: program IANA zone required for projection; local dates are \`YYYY-MM-DD\` and arithmetic advances calendar days in that zone, **not milliseconds or UTC days**. Local clock windows must specify how nonexistent DST times fail validation and how repeated times disambiguate using offset.
- **Boundary**: a cycle's \`durationDays\` and \`boundaryPolicy\` belong to periodization; \`schedulingPolicy\` controls proposal behavior. They are orthogonal.

Cycle boundaries are half-open; a child starting at the parent's final exclusive boundary is outside. Parent intervals cannot overlap sibling primary cycle instances in a single primary hierarchy unless explicitly represented as independent tracks/objective phases. Cross-year and leap-day spans are ordinary local civil-day arithmetic.

## 4. Policy inheritance, boundary, and constraints

Effective scheduling policy resolves **program → enclosing cycle instances outer-to-inner → track → occurrence**. A missing override inherits; final fallback is \`fixed\`. Overrides are explicit and persisted for review. A track anchored to an independent calendar recurrence has no required cycle-ancestor override. Valid policies:

| Scheduling policy | Meaning | On missed/unexecuted planned date |
|---|---|---|
| \`fixed\` (default) | Dates remain anchored at publication. | Overdue/unconfirmed until athlete explicitly skips or reschedules; no future changes. |
| \`sequential\` | Occurrences have a required order, with proposals for moving dependent work. | Propose a downstream shift **only upon intentional reschedule request**; published dates do not silently move. |
| \`hybrid\` | Proposals can choose a date inside explicit eligible windows subject to constraints. | Expose eligible alternatives on request; no silent shift or override. |

Boundary policies: \`fixed\` forbids changing a published cycle endpoint without an explicit structural revision; \`elastic\` permits an *approved* endpoint change; \`bounded_elastic\` permits an *approved* change within declared min/max, rejecting out-of-range proposals. None of these policies authorizes automatic shifts, and changing a boundary never rewrites past evidence.

Typed constraints (v0.1): \`earliestLocalDate\`, \`latestLocalDate\`, \`minRecoveryHours\`, \`maxSeparationDays\`, \`orderedAfterOccurrenceId\`, \`allowedWeekdays\`, \`fixedPlacement\`, \`protectedRest\`, \`equipmentTags\`, \`durationBudgetMinutes\`, \`hostSelection\`, \`capacityHardness\`. Hard failures block publication; preferences can be explicitly accepted with warnings. Conflicting overrides or multiple candidate hosts are reported rather than guessed.

### Mixed rhythms and session composition

Example: a 9-day climbing microcycle repeats from Monday February 1, 2027. A separate calendar-relative supplemental track recurs every Saturday (strength + mobility) with fixed-time placement and a preferred 150-minute gym window. The microcycle's Saturday content changes each week, but supplemental contributions keep their original Saturday recurrence identity. A composition rule attaches supplemental contributions to the **explicitly selected Saturday host**, checks total planned duration/ordering, and returns a conflict if the host is absent, duplicated, protected as rest, or over capacity. **Never merge merely because contributions share a date.** Missing host has explicit options: choose host, publish separate eligible session, choose another date where allowed, or leave unresolved. #134 defines availability; #135 implements composition.

A cycle-relative **undulating** track can vary prescription content by recurrence ordinal or phase (e.g. intensity distribution) while remaining cycle-relative. A calendar-relative track can also undulate across successive Saturdays. Variation does not imply changing the track's temporal basis.

## 5. Lifecycle and conflict matrix

| State/event | Canonical V2 behavior |
|---|---|
| Draft | Definitions editable; proposals have no originalPlannedDate or committed revision. No executable session created. |
| Publish | Preview and commit creates stable contribution occurrences and immutable scheduled snapshots. Existing stable session ID is retained if updating. |
| Missed due date | Remains overdue/planned or explicitly unresolved; neither next cycle nor other tracks automatically advance. |
| Explicit skip | Status becomes skipped with reason/time; future projections unchanged; later restore may be permitted via audited revision. |
| Past scheduled date | Published past occurrence protected from automatic rewrite; any correction is separately audited and cannot erase actual evidence. |
| Completed workout | Protect execution/results, measurements, heart rate, component outcomes and original prescription snapshot; future plan changes cannot mutate it. |
| Manual move | Preserve originalPlannedDate and current planned date; retain manual flag and program-projected date separately, as in V1; later regeneration must not overwrite manual choice. |
| Manually edited prescription | Retain session-level snapshot; changes to upstream template/track require explicit review and cannot silently overwrite. |
| Deleted occurrence | Soft-deleted/tombstoned stable source identity reserves occurrence; regeneration cannot recreate it. Explicit restore is an audited operation with eligibility checks. |
| Protected rest | Rest is an intentional day type/constraint, not a missing workout. Recovery protocol may be assigned, executed and reviewed independently. |
| Multiple sessions/day | Distinct stable scheduled session identities; shared date does not entail merging. |
| Concurrent programs | Owner/timezone capacity and recovery collisions surfaced across programs; never resolve by picking one program silently. |
| Cross-year, leap day, DST | IANA-zone civil day/date arithmetic; actual instants tracked separately. DST gap and fold require explicit validation. |
| Mixed revision | Changes to one track cannot move unrelated tracks, remove completed contributions, or double-count a composed session. |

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

## 7. V1 → V2 mapping and migration safety

| Current V1 source | Logical V2 destination | Compatibility / protection |
|---|---|---|
| \`paideuo_programs\` | Program (modelVersion=1 until explicit activation) | Owner, lifecycle and timezone preserved; existing endpoints remain V1-compatible. |
| \`paideuo_blocks.duration_weeks\` and block order | Mesocycle/cycle definition with \`durationDays=7*durationWeeks\` | Preserve week names and recovery flags as provenance; conversion does **not** imply Monday in new models. |
| \`paideuo_program_weeks.position\` | Relative-day ranges 1–7 per legacy week | Retain week IDs for reviews and deep links; no loss of positions or type. |
| \`paideuo_session_slots.weekday\` | Calendar-relative legacy anchor or cycle-relative 7-day rule **chosen explicitly** | For faithful V1 backfill, preserve original weekday placement and original Monday-anchored dates. Do not reclassify a weekday slot as floating. |
| \`paideuo_session_prescriptions\` | Versioned prescription definitions/rules | Preserve source IDs, templates, optionality, fields and components. |
| \`paideuo_program_schedules\` | Published schedule state + projection revision | Keep timezone, start, state, source revision and published session linkage. |
| \`paideuo_scheduled_sessions\` | Executable session + one legacy source contribution | Keep same row ID, \`source_prescription_id\`, \`source_attribution\`, \`original_date\`, \`program_date\`, \`scheduled_date\`, manual flags, skipped/deleted status, prescription_snapshot and completion/results. |
| Schedule revision receipts | Idempotent V2 revision receipts | Keep historical receipts untouched; never reuse an operation ID across incompatible V1/V2 payloads. |
| Weekly reviews / metrics | Cycle-aware views plus legacy week key | Existing reviews remain addressable; no historical synthetic cycle attribution without explicit evidence. |
| Nutrition program/week/weekday/date targets | V2 resolver with explicit precedence and origin | Do not reinterpret historic consumption/target values; unresolved collisions explicit (#133). |
| V1 import/MCP payloads | Versioned V1 adapters / V2 contracts | Version negotiated explicitly. No surprise change to existing import/external IDs (#131). |
| Android cached schedule / offline logs | Concrete dated session contract with optional V2 provenance | Stable session/result IDs; version-gated new fields; already logged sessions survive reschedule and recomposition. |

**Backfill principle:** V1 scheduled dates and executable records are facts; construct a V2-compatible read projection rather than regenerate and replace them. V1 templates may map to an explicit seven-day cycle plus calendar-relative weekday anchors. Never promise that migration preserves every alternative recurrence interpretation: ambiguous mappings are flagged for user confirmation, not guessed.

### Staged release gates

1. **#124 specification:** review contract, decision record, ERD and fixtures; no runtime behavior change.
2. **#125 additive persistence:** introduce V2 typed records, backfill dry-run reports, owner/identity constraints and V1 read compatibility; V1 remains the default.
3. **#126/#134/#135 scheduling foundation:** deterministic projections, capacity and composition tests; compare against V1 golden schedules for existing programs without mutating them.
4. **#127 safe revisions:** atomic preview/commit, stale protection, receipts, tombstone preservation and concurrent-track integration tests.
5. **#128/#129 web authoring and views:** enable V2 draft editing behind a capability flag; publish only after schedule and Android integration are verified.
6. **#131 Android/import/MCP gate:** versioned contract, offline synchronization and rollback/disable path prior to general publication.
7. **#130/#133/#132 analysis/nutrition/advanced goals:** migrate projections and aggregation without reconstructing invented historical evidence.

Rollback disables new V2 publication while retaining stored V2 drafts, session IDs, history and completed evidence. Never downgrade a published V2 program into a silently lossy V1 model.

## 8. Acceptance fixtures and tests

Canonical cases are in [\`examples/program-model-v2-fixtures.json\`](examples/program-model-v2-fixtures.json): 5-, 7-, 9-, 10- and 14-day cycles; tapering macrocycle; multi-objective overlap; fixed Saturday supplemental overlay; late sequential day; hybrid windows and protected-rest collision; one-off/reusable/unassigned recovery; leap/DST dates. These are **contract examples**, not tests of an unimplemented engine.

Implementation tests must assert stable IDs across re-projection, no duplicate contribution publication, 1-based day-index bounds, containment and time-zone validity; blocked conflict previews; explicit idempotent commits; V1 schedule equality before opt-in; Android offline evidence reconciliation; no fabricated adherence or recovered history. #125–#131 own executable test suites; documentation-only #124 cannot legitimately claim those tests pass.

## 9. Explicit non-goals

No user-defined scripts, performance-triggered automatic schedule editing, implicit composition on same date, automatic advancement after missed dates, fabricated recovery confirmation, or speculative workload apportionment from a mixed workout. Progression evaluations remain governed by #120–#123; #132 integrates objective phases without creating a second evaluator. Screenshots in \`screenshots/mockups/WEB/07–19\` communicate UX intent, not an API or validation authority.
