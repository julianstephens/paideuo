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
  status, program, title/type, explicit AM/PM (null when flexible), planned and
  actual duration/RPE, measurement state, load and verified track attribution.
  Within a date the display ordering is AM, PM, flexible, rest; source order is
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
