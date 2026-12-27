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
