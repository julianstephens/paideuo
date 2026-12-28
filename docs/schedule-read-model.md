# Compact schedule read model

The schedule overview is a date-bounded, presentation-only snapshot for the web
and Android schedules. Use it instead of downloading full prescriptions,
component results, and publication workspaces merely to render the schedule.

- REST: `GET /api/paideuo/calendar/overview?start=YYYY-MM-DD&end=YYYY-MM-DD`.
- MCP: `get_schedule_overview`, with the same required `start` and `end` fields.
- Dates are inclusive civil dates, maximum 42 days. Empty ranges return empty
  arrays and the usual compliance totals (not fabricated sessions).
- Both entry points use the same authenticated-owner read service and one
  transaction. The MCP grant is `workouts:read`. Responses are not cacheable.

## Response

- `sessions`: compact cards with the canonical session ID and revision, dates,
  status, program, title/type, AM/Midday/PM (null when flexible; a delimited title prefix is inferred only when no explicit period exists and the title is not composed), planned and
  actual duration/RPE, measurement state, load and verified track attribution.
  Within a date the display ordering is AM, Midday, PM, flexible, rest; source order is
  retained within each group.
- `cycles`: published native or migrated cycle context. Bounds and day count
  describe the complete cycle, but day records are clipped to the request.
  Cycle keys are scoped by program. Explicit protected-rest status is retained.
- `restDays`: unambiguous rest-only presentation candidates. A training session
  on the same date suppresses the rest-only label; overlapping rest contexts
  remain visible in `cycles` rather than inventing a single day label.
- `unactivated`: a native draft exists without active schedule authority.
- `trainingWeeks` and `summary`: existing calendar context and compliance
  totals, preserving weekly-format programs and actual result calculations.

Full component prescriptions, results, timing, notes, publication snapshots
and device download-authority data are not in the overview. Recorded native
observations and migrated history keep their ordinary canonical IDs.

## Detail and execution

Use `GET /api/paideuo/calendar/sessions/{id}?date=YYYY-MM-DD` (MCP:
`get_schedule_session`, arguments `id` and `date`) to retrieve the exact
ordinary `CalendarSession` object for the card's scheduled date. A moved,
deleted or foreign session is not found; refresh the overview.

The overview and detail do not confer execution or revision permissions.
Continue to obtain full verified runtime/authoring context for edits and
use the existing native download/sync protocol for offline execution.
Existing calendar, training-context, list_workouts and get_workout responses
remain supported for older clients.

## Performance and boundaries

The overview builds its cards and totals from the existing canonical calendar
projection, reusing the transaction-local native selection for cycle context
and migrated planning for week context. It does not weaken publication,
completion, ownership or historical-evidence reconciliation. There is no
cross-request authority cache. Full integrity auditing and compliance
calculation still occur on the server.

The regression fixture of 14 sessions (eight components per training session)
produces 9,474 bytes of compact JSON versus 38,529 bytes for the detailed
calendar report (75.4% smaller). The budget test enforces a maximum of 40% of the
detailed response size and checks exact card/detail/summary and MCP parity.
These are fixture sizes, not measured production latency or compressed transfer
sizes. Client adoption and request fan-out changes are separate work.

## Client adoption

The web schedule uses one owner/date-range overview for its week, month, agenda
and focused-day presentation. Opening a workout reads its canonical detail
with its ID and civil date. Detail cache keys include the owner, date, ID and
revision; mutation invalidation retains the existing calendar key prefix.
The focused day no longer embeds component prescriptions before a workout
is opened. Only explicit schedule adjustment, insertion or draft browsing
starts the publication/runtime/workspace queries. Legacy weekly schedule
revision alerts still use program details; nutrition and check-in requests
are separate from the training read model.

Android reads the selected date through the following six days in one
overview and exposes those cards immediately, without writing them to Room.
Only the selected date with sessions triggers the existing bounded detailed
calendar batch and verified runtime/publication/download acquisition, so
offline start, completion and local evidence retain their previous authority
and cache behavior. Rest-only dates with no explicit session rows reconcile
the empty day directly; no detailed future calendar or separate training
context request is necessary. Upcoming cards are never promoted to cached
workouts. A legacy sync conflict retrieves just its exact canonical session.
If the selected day's downloaded IDs, revisions or statuses differ from the
overview, the cycle context is not applied to the new day.

Request-count regressions exercise a cold native web week (one overview,
zero full calendar, session detail and publication requests), opening a
workout (one exact detail request), and Android rest-only refresh (one
overview, zero detailed calendar requests). A selected Android day with a
native workout still acquires the full day and runtime/publication authority;
this intentional offline preparation is separate from list presentation.
No new server endpoints or MCP tools are required. Counts refer to scheduling
reads, not authentication, health, nutrition, or device receipt operations.

### Published recovery read contract (131B)

A native or migrated V2 rest/mixed cycle day may include a `recovery` assignment in
the compact schedule (also on an unambiguous native rest card and the legacy
V2 training-context rest read). `state: "unassigned"` means the selected
published graph has no protocol for that day. An omitted field (legacy
server/non-rest day) or failed schedule read is **not** evidence of unassignment.
Assigned summaries have `occurrenceKey`, `snapshotHash` and `title`. They
do not include activities, completion data or execution authority.

GET `/api/paideuo/calendar/recovery/{occurrenceKey}?date=YYYY-MM-DD&snapshotHash=...`
(or MCP `get_schedule_recovery` with the same three fields and
`workouts:read`) returns the exact version-1 recovery snapshot. The selected
publication, owner, cycle instance and relative day are verified in one
transaction. Activity keys derive from the exact protocol reference and ordered
activity index. Occurrence keys derive from program, cycle instance and relative
day; a date/prescription change changes the snapshot hash. A known occurrence
with a different hash returns 409; absent/foreign/wrong-date occurrences return
404. Invalid or missing pinned content is reconciliation failure, not empty rest.
Older active versions remain available after a newer library head is archived.
No draft or latest-library-head lookup substitutes for the published pin.

The web day context (including mixed days) and Android native rest screen display
the assigned activities and assessment prompts independently of workouts. A real
unassigned native rest day retains the prior fallback. Failed/unsupported
snapshot reads show unavailable, rather than advice for unstructured rest.
Existing workout reads, compliance denominators and daily check-ins are unchanged.

This is a read-only consumer increment of #131/#136. It does not introduce recovery
execution, durable offline snapshot/log persistence, completion receipts,
typed activity editing, recovery constraints or recovery adherence calculations.
Those need independent authority and evidence contracts before enablement.

### Recovery activity evidence (131C)

The recovery log is an independent append-only receipt chain, not a workout,
daily check-in, or recovery-day review outcome. The first save verifies the
owner's selected publication in the same transaction as the insert. All
activities in the exact version-1 snapshot must have an explicit outcome
(unresolved, completed as prescribed, modified, skipped), with a resolution
timestamp for resolved activities. Unresolved has no timestamp. Modified and
skipped may record a reason; completed/modified may record actual duration in
seconds, independently of the prescribed duration. Missing actual duration is
not inferred from the prescription. Notes do not confirm recovery.

- `POST /api/paideuo/calendar/recovery/logs`: pass schema version, occurrence key,
  snapshot hash, civil date, expected version (0 initially), stable operation
  ID, the complete activity vector, and notes. Exact retries return the original
  receipt even after later corrections or removal of the assignment. Changed
  requests reusing an operation ID and stale expected versions return 409.
- `GET /api/paideuo/calendar/recovery/{occurrenceKey}/logs`: current receipt and
  all immutable versions; unknown/unlogged owner-scoped occurrences have an
  empty history. No other owner's evidence is returned.
- `GET /api/paideuo/calendar/recovery/logs?start=...&end=...`: latest receipts
  for up to 42 inclusive civil dates, independent of whether the assignments
  remain visible in the current publication.

MCP tools `save_recovery_log`, `get_recovery_log`, and `list_recovery_logs`
use the identical handlers with workout write/read grants. The private ledger
has unique owner/occurrence/version and owner/operation indexes and immutable
update/delete fences. A correction appends against the original snapshot,
even if the assignment changed. Do not reassign an existing receipt to a
new prescription or date. All-unresolved is a valid explicit correction; the
old receipts remain available. A first write for an absent/stale assignment
fails closed, allowing a future offline journal to retain unsynced evidence
for explicit reconciliation.

Web day context offers logging/review for the current protocol and a separate
historical-recovery disclosure, so removed prescriptions remain reviewable.
No changes to calendar workout counts, training load or check-in records.
This increment does not implement Android durable offline journaling, timed
capture, typed recovery activity authoring, workload attribution or recovery
review/adherence. Those remain separate #131/#136/#122/#121 scope.
