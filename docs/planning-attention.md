# Planning attention source audit (issue #100, PR A)

The queue is an owner-scoped, read-only projection. Calendar reads already enforce
ownership in `calendar-sessions.js`; the program detail endpoint enforces program
ownership. Derivation filters to the selected program, or standalone sessions if
no active program exists. No persisted decision records.

## Trigger/action matrix

| Signal | Source and trigger | Resolution/action | PR A |
| --- | --- | --- | --- |
| Missed required work | CalendarSession status planned before session-local today; exclude optional/rest | Open affected session; log completion, explicitly skip or move to today/a future date | Yes |
| Pending revision | Program.pendingScheduleChanges | Open program scheduling and resolve source changes | Yes |
| Manually moved | CalendarSession.manuallyMoved only records a successful move | No outstanding decision implied | Remove |
| Weekly review | ReviewSummary.updated/window; weekly-reviews.js list returns saved records only | No explicit due/cadence state | Remove until supported |
| Incomplete record | SessionCompletion, ComponentResult, prescription snapshot | Need explicit per-field evidence requirements; nullable actuals and optional components are not missing requirements | Deferred |
| Schedule conflict | CalendarSession has date and planned duration, not assigned start/end or athlete time budget | Need explicit conflict semantics | Deferred |
| Progression/block transition | Program blocks and annual plan, pendingScheduleChanges | Need explicit transition intent or meaningful unplanned state | Deferred |
| Material deviation | Calendar/metrics results | Need thresholds and agreed review action | Deferred |
| Aerobic check-in | SamplingProtocol, AerobicLog | Need explicit outcome requirements and protocol matching | Deferred |
| Recovery/readiness | Check-in records | Need explicit actionable exception rule | Deferred |
| HR/import gap | Recording/import records | Need explicit recording expectation | Deferred |

## Lifecycle limitations

- Execution status is no longer derived from time. The auto-skip cron is removed.
  Past planned sessions remain open until completed, explicitly skipped or moved.
  The existing date and status API fields suffice to derive overdue without a new enum.
- Existing skipped records are preserved as historical outcomes of unknown provenance.
  They are not automatically reopened. No new skip metadata schema in this change.
- Schedule revision bulk changes continue to protect past dates; direct rescheduling
  of a planned session is allowed to today or a future date.
- Required overdue sessions count against adherence; optional ones do not.
- Calendar report range is capped at 42 days. PR A retains Overview's existing
  previous/current/next calendar-week query. A separate bounded history policy
  is deferred to PR C. Decisions outside the loaded range are unknown.
- `programs.js` sets pendingScheduleChanges for actionable revisions or a
  BadRequestError when calculating them. Wording must indicate review, not
  assert a particular diff or successful application. No revision event date
  is provided, so date is null rather than fabricated.
- The generated calendar schema and component-results.js permit omitted component
  results, null duration/RPE/load/reps, and optional sampling values. Prescribed
  targets describe desired execution, not necessarily mandatory logging.
  PR B must establish a supported completeness predicate before flagging records.
- PR A removes the unused review query and prevents a false empty state while
  sources load/fail; final queue presentation, top-three limit, and all-items
  navigation are PR C. No new review or notification state is introduced.
