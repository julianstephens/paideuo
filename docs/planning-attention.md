# Planning attention source audit (issue #100, PR A)

The queue is an owner-scoped, read-only projection. Calendar reads already enforce
ownership in `calendar-sessions.js`; the program detail endpoint enforces program
ownership. Derivation filters to the selected program, or standalone sessions if
no active program exists. No persisted decision records.

## Trigger/action matrix

| Signal                       | Source and trigger                                                                           | Resolution/action                                                                            | PR A                   |
| ---------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ---------------------- |
| Missed required work         | CalendarSession status planned before session-local today; exclude optional/rest             | Open affected session; log completion, explicitly skip or move to today/a future date        | Yes                    |
| Pending revision             | Program.pendingScheduleChanges                                                               | Open program scheduling and resolve source changes                                           | Yes                    |
| Manually moved               | CalendarSession.manuallyMoved only records a successful move                                 | No outstanding decision implied                                                              | Remove                 |
| Weekly review                | ReviewSummary.updated/window; weekly-reviews.js list returns saved records only              | No explicit due/cadence state                                                                | Remove until supported |
| Incomplete record            | SessionCompletion, ComponentResult, prescription snapshot                                    | Completed required workout with explicit component target requiredMeasurements not satisfied | PR B                   |
| Schedule conflict            | CalendarSession has date and planned duration, not assigned start/end or athlete time budget | Need explicit conflict semantics                                                             | Deferred               |
| Progression/block transition | Program blocks and annual plan, pendingScheduleChanges                                       | Need explicit transition intent or meaningful unplanned state                                | Deferred               |
| Material deviation           | Calendar/metrics results                                                                     | Need thresholds and agreed review action                                                     | Deferred               |
| Aerobic check-in             | SamplingProtocol, AerobicLog                                                                 | Need explicit outcome requirements and protocol matching                                     | Deferred               |
| Recovery/readiness           | Check-in records                                                                             | Need explicit actionable exception rule                                                      | Deferred               |
| HR/import gap                | Recording/import records                                                                     | Need explicit recording expectation                                                          | Deferred               |

## PR B completeness semantics

`targets.requiredMeasurements` is an optional list of required recorded outcomes, separate from desired targets. Supported values: duration, sets, reps, load, rpe, aerobicWatts, aerobicTalk. Only completed required workouts and nonoptional components qualify. Zero is a valid recorded outcome; explicit zero sets means no strength work was performed. Aggregate or complete per-set evidence is accepted. Cycling power may be a matching protocol sample or console average; talk requires a matching sample. Cue requirements are separately opt-in on the sampling protocol and evaluated against known reached opportunities. No HR requirement is introduced. One decision per workout; correcting the saved record clears it. Existing prescriptions do not opt in automatically. Irrecoverable measurements can be acknowledged without fabricating actual data.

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
  PR B adds opt-in component measurement requirements; legacy prescriptions remain unchanged.
- PR A removes the unused review query and prevents a false empty state while
  sources load/fail; final queue presentation, top-three limit, and all-items
  navigation are PR C. No new review or notification state is introduced.

## Follow-up: unavailable outcomes and cue expectations

Completion records can retain explicit unavailable dispositions (scoped measurement reference and reason). They suppress attention without substituting actual measurements. Older clients that omit dispositions preserve saved ones. The completion editor supports acknowledging or reopening an unavailable outcome. Existing analytics still use actual values only. Session duration and session RPE are independent workout-level requirements, propagated through templates and programmed prescriptions into scheduled snapshots. Unavailable dispositions use scoped references, so session RPE and component RPE remain independent. Cue requirements and Android acknowledgement are described below.

## Protocol-owned cue requirements

All scheduled cue families use optional requiredCueMeasurements on the sampling protocol. Each reached cue and field has a stable scope=cue reference; run_walk remains manual-only. Actual component timer sections take precedence over recorded component minutes. Unknown duration produces no inferred cue gaps and is separately exposed as indeterminate eligibility in the web review and attention panel, not counted as a decision. Multiple sections currently use the longest section, with one opportunity per protocol position (not independent repeated attempts). Web and Android use their existing cue generators; backend derives the same schedule for validating dispositions. Android completion review persists unavailable outcomes in progress JSON and sends them through the existing revisioned completion sync payload. Earlier clients omit the field and preserve saved dispositions. No new Room column is needed. Dedicated analysis reporting and conflict-specific remote disposition merging are still outstanding.

## PR C: queue presentation and coverage

Overview uses an owner- and selected-program-scoped attention candidate endpoint across all history; planned candidates must be overdue in their session timezone, completed candidates must explicitly require measurements. No age cutoff, calendar summary, persisted decision state or new notification service. Standalone scope is used when no active program exists. The upcoming-session calendar range remains separate. The endpoint returns opt-in completed candidates even when satisfied so web can evaluate the source record; evaluator consolidation and more selective projection are tracked in #112.

The three highest-priority decisions are visible by default. View all expands the same scoped queue in place. Schedule revision review sorts first, then incomplete records, then overdue unresolved work, with oldest date and stable key as tie-breakers. Severity is not a physiological risk rating. Evidence is grouped per workout; long measurement lists are expandable. Each item has its existing contextual action. Source failure/loading cannot be rendered as a definitive empty state; independent successful sources remain usable, with retry and partial coverage explicitly indicated. Scope failure suppresses all decisions to avoid showing an incorrect program. Future signal families remain deferred until their source prerequisites exist. Analysis disposition reporting is tracked in #92.
