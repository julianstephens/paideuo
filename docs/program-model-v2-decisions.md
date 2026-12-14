# Program Model V2 — architecture decision record

**Status:** Proposed for approval (not yet accepted or implemented) · **Companion:** [Program Model V2 domain contract](program-model-v2.md) · **Issue:** #124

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
| PMV2-D09 | V1 data and execution evidence are preserved, with version-gated adapters. | No destructive regeneration/backfill, no silent rewrite of manually moved, completed, deleted or skipped occurrences. |
| PMV2-D10 | All recurrence and local-date calculations use an IANA timezone and civil days. | Validate DST gaps/folds explicitly; actual instants and planned civil dates are separate. |
| PMV2-D11 | Objective phases are typed and concurrent, not nested scheduling tracks. | Multiple qualities may overlap; aggregate completed session time once and report evidence coverage separately. |
| PMV2-D12 | Scope implementation behind staged feature gates with migration dry runs. | #124 is documentation only; #125+ own persistence, runtime/API and regression tests. |

## Open design choices to resolve before implementing dependent issues

1. **Physical persistence** (#125): how much of the logical ERD maps to new PocketBase collections versus versioned JSON, and which indexes enforce source identity/ownership.
2. **Calendar anchor semantics** (#126): a calendar-relative weekly occurrence may be anchored independently of a cycle; explicit program start, active range, stop/exception semantics needed.
3. **Sequential proposal scope** (#126/#127): whether approved shifts propagate within a cycle instance, a named track, or dependent occurrences only. Scope is explicit in each transaction and never inferred from a missed date.
4. **Host binding selection** (#135): precedence for manually selected host vs selector rule, ambiguity resolution and standalone fallback; don't silently choose a candidate.
5. **Capacity semantics** (#134/#135): if capacity is unknown, mark unverified (not automatically valid); distinguish hard limits from preferences and optional prescriptions.
6. **V1 conversion of weekday slots** (#125): faithfulness to existing weekday placement is mandatory; whether backfill uses calendar-relative anchors or explicit seven-day rules is an auditable migration choice.
7. **Recovery protocol timing** (#136): whether a protocol has a suggested window or simply belongs to the rest date, and how actual performed recovery is attributed without converting a rest day into a workout.
8. **Cycle editing after publication** (#127/#128): structural changes must produce versioned proposals with deletion/move protections and retained history.

Decisions that change invariants require a version bump to the domain contract and updates to canonical fixtures before implementation. Reviewers should resolve open choices where they affect API, migration, or consistency rather than allowing web and Android implementations to invent divergent semantics.
