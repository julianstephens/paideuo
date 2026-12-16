# PMV2 scheduling acceptance — #126

This suite is an **executable V2 scheduling contract**, not a production conversion rehearsal. Run:

```sh
node --test services/backend/pb_hooks/program-model-v2-acceptance.test.cjs
```

The tests use the reviewed scenario IDs in `docs/examples/program-model-v2-fixtures.json` and construct canonical V2 graphs without writing to PocketBase or touching published schedules.

## Covered acceptance scenarios

| Scenario                      | Assertions                                                                                                              |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 5/7/9/10/14-day microcycles   | Three independent cycle instances, stable relative-day attribution, recurrence independent of weekdays.                 |
| Rolling nine-day + Saturday   | Calendar-anchored Saturday stays fixed, overlapping dates remain separate contributions without invented workout hosts. |
| Nested macro/meso/micro       | Effective policy ancestry, explicit track override, no destructive fixed/bounded-elastic boundary adjustment.           |
| Sequential dependency         | No implicit shift; only an explicit spacing edge can propose a downstream move.                                         |
| Hybrid + protected rest       | Eligible alternatives never silently cross protected rest, cycle boundaries, or publication decisions.                  |
| Ordinal undulation            | One relative-day prescription explicitly binds to rule variants by instance ordinal; overlapping ordinals reject.       |
| Partial-horizon + leap/DST    | Civil-date arithmetic and contribution IDs survive truncation and date transitions.                                     |
| Synthetic GPP two-week sample | Stable Monday/Tuesday/Thursday/Friday/Saturday weekday anchors from 2026-11-30. **This is not live-data parity.**       |

The V2 preview may report hard conflicts for unresolved relative-day bindings; those conflicts are intentional publication blockers, not excuses to infer a rule or discard work.

## GPP migration parity remains a separate gate (#139)

On 2026-12-15, read-only Paideuo app access showed one Winter GPP 2026–27 program with seven blocks of 3/1/3/3/3/1/1 configured weeks. This observation is not a full raw database snapshot. The current published GPP schedule has **not** been converted to a V2 program; therefore an actual V1→V2 count, identity, component result, nutrition, HR and revision parity test cannot yet pass.

Before real GPP cutover, #139 must produce old→new identity mappings and compare **all** published session IDs, local planned/original/actual dates, status, prescription snapshot hashes, set/component results, health links, and nutrition entries against a current database inventory. Include independent/pre-GPP sessions, deleted/orphaned records, and offline Android queues. An unavailable source or unexplained mismatch must block cutover, not count as zero. No V1-only hardcoded count is an acceptable ongoing assertion.

## Boundaries

- #126 projects proposals and validates constraints; it does **not** publish, commit rescheduling, or fabricate historical evidence.
- #127 implements versioned confirm/commit and trusted historical protections.
- #134 and #135 handle availability and host composition.
- #139 owns migration dry-run, actual GPP parity, backup, and rollback.
