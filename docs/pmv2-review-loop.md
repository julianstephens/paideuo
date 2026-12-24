# V2 planning–execution–review loop (P2)

P2 adds owner-private, immutable records. There is no change to the web or Android UI, no automatic prescription rewrite, and no migration of existing weekly review notes or historical workout evidence.

| Record | Purpose |
| --- | --- |
| TrainingPeriodReview | Stable program/period identity and append-only notes, pinned to explicit civil bounds, publication selection/version, execution and check-in evidence, and evaluated rules. |
| ReviewDecision | Exact review and optional progression rule reference, interpretation, proposed revision and its preview, scope, status and resulting canonical publication receipt. |
| ProgressionRule | Versioned athlete-authored metric criterion and recommendation. An eligible result is advisory, not a permission to publish. |
| GoalAssessment | Longitudinal observations and evaluated outcomes for an exact training goal version, retaining the reviewed values after corrections. |

## Workflow

For selected native V2 programs, list period selectors using GET `/api/paideuo/programs/{programId}/v2/period-reviews` / `list_training_period_reviews`. Select:

- `{kind: "program"}` for the publication horizon;
- `{kind: "calendarWeek", weekStart: "YYYY-MM-DD"}` for a Monday-start week clipped to that horizon;
- `{kind: "microcycle", cycleInstanceKey}` or `{kind: "mesocycle", cycleInstanceKey}`, using the selected graph's instance identity.

POST `/period-reviews/preview` / `preview_training_period_review` computes evidence and read-only metrics using existing execution, recorded workout, recovery, adherence and track evidence. POST `/period-reviews/save` / `save_training_period_review` takes the selector, notes (worked, didNotWork, recoveryObservations, adjustments), expectedVersion, expectedEvidenceHash and operationId. Saved reviews do not store independently editable aggregate totals. Later versions leave previous bounds, authority and evidence intact. Existing weekly-review endpoints are unchanged.

Save and read rules through the existing athlete planning entity/workspace operations using kind `progressionRule`. Rule payload:

- title, programId, status (active or archived);
- metric: component (exerciseId, field [rpe, durationMin, sets, load, maxSetLoad], unit) or performance (metricDefinitionId, fieldKey, unit);
- criterion: comparison (at_least, at_most or equal), finite threshold, aggregation (all, mean or latest), minimumSamples;
- recommendation: scope (occurrence, source-prescription, cycle or program), action (increase, decrease, maintain, substitute or recover), description.

Only exact owned evidence with matching units is used. Missing measurements are not treated as zero or a satisfied condition. Undated performance records are not attributed to a period. Numeric performance evidence is keyed to the exact definition, not combined across different definitions or units.

POST `/review-decisions/propose` / `propose_review_decision` takes key, expectedVersion (0), operationId, exact review reference, interpretation, an optional exact eligible progressionRule reference and proposal. Proposal is either occurrence commands accepted by the existing successor revision service, or a structural draftId created by the existing structural authoring service. Preview must be ready before proposing. The decision pins its evidence, authority and preview. POST `/review-decisions/apply` / `apply_review_decision` takes key, expectedVersion, operationId, exact decision reference and confirm:true. It revalidates the evidence, authority and canonical revision preview, commits through the existing revision service and stores the actual receipt atomically. POST `/review-decisions/dismiss` / `dismiss_review_decision` takes the same reference/version with a reason instead of confirm. No publication happens on save, propose or dismiss.

Exact references throughout are `{key, version, contentHash}`. All mutations require operation IDs and compare-and-set versions; identical retries return their original result. Read and write MCP tools require the matching programs:read or programs:write scope.

## Goals

GET `/api/paideuo/v2/goal-assessments` / `list_goal_assessments` reads saved history. POST `/goal-assessments/preview` / `preview_goal_assessment` takes an exact goal reference. Numeric goals with a referenced metric definition use actual matching performance records and report first qualifying observation, latest observation and deadline achievement (unknown when civil-date evidence is missing). Milestones and unlinked numeric goals require explicit athlete attestation. POST `/goal-assessments/save` / `save_goal_assessment` records the exact evidence hash, expectedVersion, operationId, interpretation, optional exact review references and manual attestation when required. This is separate from the declared goal lifecycle status. No status is automatically changed.

## Persistence and deployment

Migration `1760000105_v2_review_loop.js` adds four private collections with owner/version and owner/operation unique indexes and SQL update/delete fences. The deployment schema inspector recognizes the complete migration and rejects partially applied schema. Down migration refuses to discard nonempty review history: restore a verified stopped backup instead.
