# Program Model V2 — architecture decision record

**Status:** Eight open design choices resolved by product decision; overall domain specification pending PR approval · **Companion:** [Program Model V2 domain contract](program-model-v2.md) · **Issue:** #124

| ID | Decision | Consequence |
|---|---|---|
| PMV2-D01 | Use an optional, bounded macro → meso → micro hierarchy with indexed relative days. | Direct microcycles and seven-day cycles remain valid; calendar week is not the model. Explicit parent containment and cycle-instance ordinals. |
| PMV2-D02 | A programming track is independent of cycle hierarchy and objective phase. | Multiple rhythms may coexist. Calendar-relative, cycle-relative and absolute-date tracks have different anchors but can contribute to one workout. |
| PMV2-D03 | Fixed-time is default; sequential and hybrid are opt-in inherited policies. | Scheduling policy is not boundary policy. Missed work never silently rewrites committed dates. |
| PMV2-D04 | Boundaries have explicit fixed, elastic and bounded-elastic semantics. | Endpoint changes require preview and approval, even under elastic policy. |
| PMV2-D05 | Publication and rescheduling are auditable optimistic transactions. | Stable occurrence/session IDs, before/after snapshots, actor/reason, receipts and explicit conflicts survive replay and retries. |
| PMV2-D06 | Composition requires an explicit host or standalone rule. | Same-date contributions are not merged automatically; conflict if host/capacity/order cannot be resolved. |
| PMV2-D07 | Availability and protected rest are independent constraints. | A fixed Saturday supplemental track can coexist with a drifting nine-day microcycle. Capacity and recovery violations are surfaced rather than waived. |
| PMV2-D08 | Recovery assignments are optional and versioned. | Unique and reusable protocols are allowed on rest days; absence falls back to existing UI; compliance with protocol is distinct from observed recovery. |
| PMV2-D09 | Migrate the existing two GPP weeks once to canonical V2; do not maintain permanent V1 compatibility. | Preserve actual workouts, measurements, results, dates, identities and recovery evidence, validate counts and field-level parity, and retire obsolete V1 runtime paths after cutover. |
| PMV2-D10 | All recurrence and local-date calculations use an IANA timezone and civil days. | Validate DST gaps/folds explicitly; actual instants and planned civil dates are separate. |
| PMV2-D11 | Objective phases are typed and concurrent, not nested scheduling tracks. | Multiple qualities may overlap; aggregate completed session time once and report evidence coverage separately. |
| PMV2-D12 | Stage the one-time V2 cutover with a dry run, backup, parity checks and rollback plan. | #124 is documentation only; #125+ own data migration, runtime/API and regression tests. A failed cutover restores the backup, not a permanent V1 service path. |

## Resolved design choices (product-approved, 2026-12-14)

All eight choices below are **normative** for the V2 implementation. Approving this table does not establish that runtime code or the PR has been reviewed or merged.

1. **Persistence — hybrid relational + validated JSON** (#125). Create dedicated PocketBase collections for independently identified, owned, lifecycle-managed or queried records (program, cycles, tracks, published contributions/sessions and revisions). Store tightly coupled recurrence rules, prescription components, scheduling policies, composition selectors and constraints as versioned, strictly validated JSON. Never store unvalidated executable expressions. Source identity, owner scoping, and uniqueness require database-backed constraints where feasible; JSON references must be verified server-side.
2. **Calendar track active range — inherited with overrides** (#126). A track inherits its active start/end from its program or scope cycle unless explicitly overridden. A track can specify its own start, optional end and dated exceptions. Parent extensions affect only inherited boundaries; an explicitly fixed endpoint does not change. The selected active-range source is persisted for explainability.
3. **Sequential scope — dependency-limited by default** (#126/#127). An intentional reschedule proposes changes only to occurrences whose declared ordering/recovery constraints require them. Whole-cycle and whole-track shifts are separate explicit user-selected scopes. A missed workout never initiates a shift. Calendar-anchored independent tracks are not moved unless explicitly selected, and all modifications require review/commit.
4. **Composition host — rule based with manual override** (#135). Validate a manual occurrence-level host first, then a configured selector. A unique eligible host may be proposed. Zero or multiple eligible hosts are unresolved conflicts, never arbitrary selection. Standalone execution is permitted only if configured. Hard constraints apply to all hosts including manual choices; no automatic merge simply because dates match.
5. **Capacity — explicit hard, soft and unknown** (#134/#135). Hard constraints block; soft constraints warn and require confirmation to exceed; unknown is unverified, not valid. Optional contributions can be excluded/moved/modified only by explicit revision. Protected rest is hard by default. Do not silently trim to fit.
6. **Migration — direct one-time GPP conversion** (#125/#131). Only the first two GPP weeks are in scope according to the owner's current inventory; verify actual DB rows before execution. Convert those records to V2-compliant periodization, weekday-anchored tracks and prescriptions, preserving session IDs, planned/actual dates, snapshots, results, heart rate, measurements and revision evidence. Produce a dry-run diff and explicit row/result reconciliation, back up the existing DB, and cut over to V2 with no permanent V1 compatibility adapter. If the inventory shows additional data, halt and report it rather than dropping it. Remove V1 paths only after all consumers (web, Android, import, MCP) have switched and verification passes.
7. **Recovery timing — date-first, optional time/window** (#136). Assign the recovery protocol to the rest date by default; allow an optional preferred local start or window. A preference is soft unless explicitly hardened. Actual start/end instants are separate and do not change rest-day classification; performing a protocol does not imply a successful recovery review.
8. **Published cycle editing — versioned structural revisions** (#127/#128). Edits to published cycles create a versioned proposal with an explicit effective date, an affected-occurrence and boundary diff, conflict/protection checks and an intentional atomic commit. Default to a future cycle boundary, but an earlier eligible effective date is allowed when completed/history records remain untouched. Existing execution retains the original cycle and prescription versions.

## Remaining engineering details (not reopened product choices)

- #125 selects physical PocketBase collections, keys, indexes, validation locations and the migration cutover script after inventory.
- #126 defines precise recurrence-exception resolution and default effective dates; #127 specifies transaction lease/idempotency shape.
- #135 implements typed host predicates and conflict presentation; #134 specifies how unavailable/unknown duration impacts publishing.
- #136 selects the stored representation of local preferred windows and actual completed timestamps.
- All follow-on work must preserve the eight decisions; any intentional change requires a new architecture decision and fixture update.
