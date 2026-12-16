# PMV2 GPP data inventory — connected Paideuo observation

**Observed:** 2026-12-14 · **Source:** connected Paideuo app read endpoints (\`list_programs\`, \`get_program\`, \`list_workouts\`, \`nutrition_plans_list\`, \`nutrition_planned_list\`, paginated \`nutrition_consumed_list\`). **Scope:** authenticated user's visible data, not a raw PocketBase dump. **Purpose:** inform one-time V2 conversion in #125 and contract cutover in #131. No mutations were performed.

## Program and plan structure

- One active program: **Winter GPP 2026–27**, program ID \`hy3s0l4xzxla4u4\`, external ID \`winter-gpp-2026-27\`.
- Program is marked scheduled. Its structure contains **7 blocks, 15 configured weeks and 222 programmed prescription cells** (including empty/placeholder prescriptions; count is not proof of 222 distinct executed workouts).
- The block sequence has 3 foundation weeks, 1 active-recovery week, 3 accumulation weeks, 3 re-entry weeks, 3 peak weeks and two provisional post-GPP recovery weeks (1 week each). These dates and structures must be carried into V2 even though only early weeks have been executed.

## Published workout date ranges

Read-only queries cover October 1, 2026 – April 28, 2027 in nonoverlapping ranges of no more than 42 days each. Response counts:

| Inclusive query range    | Completed | Planned |   Total |
| ------------------------ | --------: | ------: | ------: |
| 2026-10-01 to 2026-11-11 |         0 |       0 |       0 |
| 2026-11-12 to 2026-12-23 |        42 |      22 |      64 |
| 2026-12-24 to 2027-02-03 |         0 |      97 |      97 |
| 2027-02-04 to 2027-03-17 |         0 |      68 |      68 |
| 2027-03-18 to 2027-04-28 |         0 |       0 |       0 |
| **Total**                |    **42** | **187** | **229** |

Earliest returned scheduled date: **2026-11-21**; latest: **2027-02-28**. Of the 42 completed workouts, five are dated before the GPP start date 2026-11-30. Listed rest sessions are included among scheduled occurrences. \`list_workouts\` returns concrete dated sessions and results but does not expose full database-level history or prove an absence of rows outside the queried date range.

## Nutrition inventory

- One active program nutrition plan with macro targets was returned.
- Planned-food listing returned **48 entries** (no further cursor), **38 linked to the GPP program**.
- Consumed-food listing returned **168 entries over 4 pages**, of which **132 were linked to the GPP program**.
- There may also be reusable food/recipe definitions, nutrition overrides, check-ins, heart-rate samples, offline-only Android data and other historical entities; these have **not** been exhaustively enumerated here. The unlinked nutrition entries are still potentially user-owned data and must not be discarded during an application-wide cutover.

## Migration consequences

1. The user's phrase "first two weeks" describes activity already completed, not the whole inventory. The V2 cutover must preserve **future published sessions** and 15 weeks of structured authoring, not only completed workouts.
2. Preserve the **five pre-GPP completed sessions** and independent one-off data even when not part of the GPP cycle hierarchy. Do not coerce unrelated workouts into GPP tracks.
3. Preserve **completed and planned** session IDs, status, date provenance, prescription snapshots and component results. Keep planned/unperformed sessions as plans, not fabricated completions.
4. Include nutrition linkage/target selectors and all owned food logs in the cutover scope. #133 can later add cycle-relative targets without rewriting consumption history.
5. Before destructive schema removal, run a **database inventory including orphaned, soft-deleted and revision rows, attachment-backed HR recordings and offline Android sync queues**, then produce old→new ID mapping, dry-run diff, backup and a post-cutover count/hash parity report.
6. The Paideuo connector is a useful **application-level baseline**, not a substitute for database-level checks. Treat discrepancies as blockers and investigate, rather than inferring the data is absent.

This snapshot is descriptive and will change as new workouts, meals and check-ins are recorded. Migration code must query the database at cutover time rather than hard-code these counts.
