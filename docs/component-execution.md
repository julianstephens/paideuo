# Component execution lifecycle (#120)

## Native receipt foundation (first increment)

The V2 result receipt already stores the exact member result JSON and its hash.
No new persistence table or backfill is needed for that receipt path. Existing
receipts remain byte-for-byte valid. A component's existing `status` field
(`completed` or `skipped`) is not sufficient evidence of prescription adherence:
older clients cannot distinguish modification, omission and unresolved work.

New receipts may opt in by providing an `execution` object on **every** component
in every sealed member's result. The original `componentKey` remains the key in
that member's snapshot. A member's contribution identity disambiguates repeated
library keys across members.

| execution.status        | resolvedAt                 | reason                 | Existing receipt status |
| ----------------------- | -------------------------- | ---------------------- | ----------------------- |
| unresolved              | null                       | omitted                | skipped                 |
| completed_as_prescribed | positive Unix milliseconds | omitted                | completed               |
| modified                | positive Unix milliseconds | optional nonempty text | completed               |
| skipped                 | positive Unix milliseconds | optional nonempty text | skipped                 |

Resolution time is the time the athlete declares the outcome; it may be after a
timer stops (e.g. completion review). It is not a duration or proof of a physical
attempt. The original two-state status remains for old receipt compatibility.
Actuals may coexist with any new lifecycle status and do not establish status.
A new receipt with omitted lifecycle on just some components is rejected. An
entire old-format receipt remains supported for offline clients.

The server validates component identity, status, resolution time and reason
before receipt creation. The result and request hashes include the lifecycle
object, so an exact retry is replayed and changed evidence conflicts with the
existing operation/attempt identity. No mutation of archived receipts is added.

Calendar projections expose optional `componentExecutions` entries, with the
same snapshot-derived presentation keys as existing component results. Native
composed sessions remap by member plus source component; every repeated routine
round represented by a separate snapshot component stays separate. Missing
entries mean unknown, never implicitly completed or skipped. Planned sessions
and historical recordings have no new lifecycle evidence by default. Explicit
unresolved is a known declaration distinct from unknown status. The projection
does not change measurement completeness or parent workout adherence.

## Follow-on increments

- Extend standalone workout completion, correction, import and MCP contracts,
  persisting explicit lifecycle independently of measured actuals. Ensure
  omitted fields from older clients preserve prior evidence. Undo/restore
  semantics must be explicit; do not mutate sealed native receipts in place.
- Wire Android execution/review and offline journaling to submit the richer
  contract; web review/edit and MCP must expose the same statuses and reasons.
- Implement component-level Analysis and period-review metrics. Proposed due
  policy: required components of non-rest, non-optional prescriptions become
  eligible when the scheduled local date has passed or the workout is resolved,
  matching existing workout due-date policy. Count each session/component
  identity once. Report completed-as-prescribed + modified as participation,
  completed-as-prescribed as adherence, and explicitly skipped as resolved
  non-participation. Use known resolved components as the rate denominator and
  report separate due coverage (resolved, unresolved, unknown) so unknown
  historical or missed work cannot silently inflate a rate. No inferred status
  from parent skip/completion or recorded measurements. This is the intended
  reporting policy, not yet implemented in this increment.

## Standalone persistence and correction (120B)

Standalone and writable legacy-scheduled sessions store `component_executions`
on their existing completion record as a nullable JSON array, separate from
the measurement/result rows. The additive migration and collection export
introduce no historical backfill. Null or an empty list is unknown coverage;
the pre-existing revision hash is unchanged when no explicit outcomes exist.

For `PATCH /api/paideuo/calendar/sessions/{id}/execution`, include top-level
`componentExecutions: [{ componentKey, status, resolvedAt, reason? }]` on
`complete` or `edit-completion`. This is a **replacement list** ordered by the
sealed snapshot, not a patch to measurement rows:

- Omit the field to preserve existing outcomes (including older-client edits).
- New completions that supply the field must include each snapshot component,
  including optional components, once. Omission of the entire field remains
  supported for older clients.
- Corrections may cover only known historical outcomes, remove a key to return
  it to unknown, or use `unresolved` with null resolution time to undo a
  resolution explicitly. Send an empty list on an edit to clear the lifecycle.
- Parent skip/restore actions reject the field; they do not infer per-component
  outcomes. Rest workouts do not accept lifecycle evidence.
- Status-only edits change the execution revision but do not change actuals or
  measurement completeness. Matching retries return the saved state; stale
  different corrections conflict.

Workout-result import documents and MCP `record_workout` accept the same
top-level field in their data. Import preview validates the snapshot, and
operation receipts hash the submitted lifecycle payload. Existing history
rewrite authorization still applies to import replacements. An older import
replacement that omits the field preserves the saved lifecycle.

For narrow MCP correction, call `get_schedule_session` with the workout ID and
scheduled date to retrieve its revision and current outcomes, then
`correct_workout_component_executions` with `id`, `revision` and
`componentExecutions`. This requires workout write access; service credentials
also require history rewrite authorization. It changes only lifecycle evidence.
`get_workout` returns declared outcomes when available.

This increment does not add a mutation path for sealed native V2 completion
receipts. Native post-completion corrections require a separate append-only,
revision-checked mechanism rather than rewriting the original receipt.
