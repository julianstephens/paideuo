# PMV2-02 — additive persistence foundation (#125)

The V2 collection migration is deliberately **additive**. It does not convert, delete, unschedule, or regenerate the live GPP program. See [observed inventory](program-model-v2-data-inventory.md) for the current baseline and [domain contract](program-model-v2.md) for semantics.

## New collections

- \`paideuo_v2_cycles\`: definition identity, hierarchy, arbitrary day durations, relative offset, boundary policy/objectives.
- \`paideuo_v2_cycle_instances\`: stable definition/ordinal identity and half-open relative interval.
- \`paideuo_v2_relative_days\`: explicit rest, recovery assignment and multiple typed day prescriptions.
- \`paideuo_v2_tracks\`: independent recurrence, temporal basis, range mode, policy and composition selector.
- \`paideuo_v2_contributions\`: stable track/source iteration, optional instance/day, dated planned/original placement and immutable prescription snapshot lineage.
- \`paideuo_v2_compositions\` and \`paideuo_v2_composition_members\`: host and ordered contribution relationship; optional link to the existing stable scheduled session ID.
- \`paideuo_v2_revisions\`: operation identity, hash, reason, affected IDs and before/after states.

All have an explicit owner and indices for stable identity. PocketBase read/list rules restrict records to the owner. **Direct collection creates/updates/deletes are disabled**, because PocketBase relation fields and indexes alone do not validate cross-record ownership and containment. A validated program-scoped write endpoint must be built before exposing authoring (#125 continuation). JSON remains typed and versioned in the V2 domain contract, with server-side validation mandatory.

## Validation

\`program-model-v2-domain.cjs\` defines a platform-neutral model-graph validator for a nine-day cycle, independent Saturday tracks, relative day bounds, parent containment, protected rest, stable contribution identity and recurrence/range semantics. The tests in \`program-model-v2-domain.test.cjs\` exercise these invariants and statically guard that the migration does not update historical scheduled sessions. This is not a substitute for a live PocketBase migration test.

## Remaining work before closing #125

1. Implement authenticated, owner-scoped **transactional V2 read/write** endpoints using the validator, including cross-collection reference checks and conflict/stale-version errors.
2. Verify live PocketBase migration/rollback against a disposable database and test owner isolation, unique index violations, graph round-trip, idempotent revisions and two sessions on one relative day.
3. Implement an inventory/backup/dry-run GPP conversion (229 published workouts and 15 configured weeks at observation time), including every expected historical result, notification state, HR attachment and food log. Do not hard-code counts; abort on unexpected/orphaned records.
4. Integrate all V2 consumers before actually switching the user-owned live data (#126/#127/#131). Remove legacy authoring paths only after a parity-verified cutover.

This foundation intentionally does **not** claim that V2 scheduling or historical migration is complete.
