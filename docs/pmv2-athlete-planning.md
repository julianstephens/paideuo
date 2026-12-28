# Athlete planning and reusable prescriptions (backend)

This extends the canonical structural authoring graph introduced in PR #275.
Existing programs without a `planning` field are unchanged. The migration is
additive: no program, schedule, execution, or historical measurement rows are
rewritten. Collections are owner-private and their revision rows are immutable.

## Domain mapping

| Frontend concept | Backend authority |
| --- | --- |
| Session definition | Stable athlete-owned session key (version chain) |
| Session prescription | Immutable library version and content hash; executable snapshot on the rule |
| Session assignment | Relative day key + assignment key + local track/rule binding |
| Shared pattern | Multiple assignments can bind the same pinned reusable content; cycle definitions/instances determine repeat reuse |
| Training track | Stable program track, mapped to local microcycle tracks through mesocycle bindings |
| Occurrence / scheduled session | Projected contribution / sealed published execution (unchanged) |
| Training goal | Versioned athlete entity, optionally bound to program or cycle |
| Season plan entry | Versioned tentative/confirmed intention; never creates a workout or an execution |
| Day policy | Existing day kind/protection plus explicit availability, flexibility, capacity and recovery reference |
| Session placement | Assignment-specific time window, duration, order, resources, spacing and flexibility |
| Recovery protocol | Versioned purpose, optional activity duration/instructions, assessment prompts |

## REST and MCP

| HTTP | MCP tool | Scope |
| --- | --- | --- |
| GET /api/paideuo/v2/planning-workspace | get_athlete_planning_workspace | programs:read |
| POST /api/paideuo/v2/planning-workspace/save | save_athlete_planning_entity | programs:write |

Save a full entity payload with `kind`, stable `key`, `expectedVersion` (0
for a new entity), and `operationId`. The response includes `version`,
`contentHash`, `payload` and `replayed`. Equal retries are idempotent; stale
versions and operation identity reuse conflict. The GET result groups all
owned versions by kind and key, with the latest version explicitly identified.
An archive is another version, not a delete; old published references remain
valid. The reference form throughout the graph is:

```json
{"key":"board-session","version":1,"contentHash":"<exact hash from save/read>"}
```

Payloads:

- `sessionPrescription`: `title`, `status` (active/archived), canonical
  `prescription` (title, sessionType, description, notes, plannedDurationMin,
  plannedIntensity, components, and existing optional prescription fields),
  optional `context`. No trainingPeriod in shared content: an assignment
  can retain the AM/Midday/PM label independently.
- `trainingGoal`: title, category (climbing/strength/conditioning/mobility/
  recovery/other), targetDate (civil date or null), target, status
  (planned/active/achieved/abandoned/archived), evidenceReferences (owned
  performance record IDs), optional context and metricDefinitionId.
  A numeric target is `{kind:"numeric",comparison:"at_least",value:25,unit:"kg",fieldKey:"addedLoad"}`.
  Comparisons also support at_most and equal. A milestone is
  `{kind:"milestone",description:"Send V8"}`. Metric definitions and
  evidence are checked against the existing performance measurement library;
  the API does not fabricate evidence or automatically mark a goal achieved.
- `seasonPlanEntry`: title, kind (phase/competition/camp/benchmark/break/
  intention), startLocalDate, endLocalDate, status
  (tentative/confirmed/cancelled/archived), optional context, programId,
  goalReferences (exact goal version references). Entries may overlap, and
  confirmation records intent rather than publishing workouts.
- `recoveryProtocol`: title, purpose, status (active/archived), activities
  (title, optional durationMinutes and instructions), assessments (strings).
  Recovery is attached to an existing rest/mixed day without creating an
  executable workout.

## Structural graph metadata

Use the same get/save/preview/commit structural revision routes and MCP tools
documented in [native structural authoring](pmv2-structural-authoring.md).
All six optional arrays below are part of `model.planning`; references,
availability, and exact input fields are checked by the server. Prior
unpublished receipts are replayed and selected structures remain sealed.

```json
{
  "trainingTracks": [{"key":"climbing","name":"Climbing","objective":"Technique"}],
  "trackPhaseBindings": [{"trainingTrackKey":"climbing","phaseKey":"phase-1","trackKeys":["board"]}],
  "goalBindings": [{"goal":{"key":"send-v8","version":1,"contentHash":"<hash>"},"cycleKey":"phase-1"}],
  "dayPolicies": [{
    "cycleKey":"phase-1-micro","dayIndex":1,"flexibility":"fixed","maxDurationMinutes":90,
    "windows":[{"key":"am","startLocalTime":"07:00","endLocalTime":"10:00","location":"Gym","equipment":["Board"]}]
  }],
  "placements": [{
    "cycleKey":"phase-1-micro","dayIndex":1,"assignmentKey":"session-1","windowKey":"am",
    "startLocalTime":"07:00","order":1,"durationMinutes":60,"flexibility":"fixed",
    "location":"Gym","equipment":["Board"],"minSpacingMinutes":10
  }],
  "prescriptionLinks": [{
    "trackKey":"board","ruleKey":"session-1",
    "prescription":{"key":"board-session","version":1,"contentHash":"<hash>"}
  }]
}
```

A policy may also contain `recoveryProtocol` (exact recovery version ref)
on a rest/mixed day. A protected rest day must be fixed. Windows are
nonoverlapping same-day civil-time intervals (end may be 24:00); every active
assignment on a governed day needs a placement, with a bounded prescription
duration covered by the reservation. Publication blocks overlap, wrong order,
spacing, capacity or resource violations. No otherwise valid ungoverned day is
assigned a fake time or availability.

Reusable content must match the pinned rule snapshot (excluding the legacy AM/PM
assignment label). Before binding to a rule, an unassigned workout can link with
`cycleKey/dayIndex/assignmentKey/prescription` instead. A new version in the
library does not silently update any program. To update one or all selected
assignments, submit an explicit graph edit changing the chosen links and rule
snapshots and increase the rule version; detaching removes the link and keeps
an independent snapshot at a new rule version. Archiving the library head does
not rewrite previous versions or published executions.

Drafts may commit with publication blockers. Published changes are only via the
existing future-microcycle successor transaction and cannot change historical
or protected execution-day metadata. Occurrence-only move/insert/re-prescribe
commands are rejected on governed days because those commands cannot supply a
reviewed placement; skips continue to remove demand. Day policies constrain
explicit placement; movable is stored intent, not an automatic rescheduler.
The published workspace exposes source placement and reference separately from
actual date/evidence. Existing draft transfer formats cannot carry private
planning references and reject them rather than discarding metadata.

## Climbing prescription

On any authored component, `targets.climbing` supports problemCount,
maxAttemptsPerProblem, maxTotalAttempts, restSeconds, selectionCriteria and
stoppingConditions. All fields are optional but at least one is required when
the climbing object is present. Counts and durations are validated, and total
attempt limit cannot be less than the problem target. These targets stay in
the immutable prescription snapshot and shared calendar wire contract; they
are not logged attempts. No frontend or execution UI was changed.

Training period is assignment metadata: AM and PM retain their existing noon boundary for explicit placements. Midday is an ordering/grouping label; the explicit availability window defines the actual time, without an additional fixed clock boundary.
