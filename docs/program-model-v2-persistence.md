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

## Initial V2 draft API (this PR)

The new authenticated endpoints use the existing owner-scoped Paideuo program identity:

- \`GET /api/paideuo/programs/{programId}/v2\`: return the program's V2 logical collections (including relative days, independent tracks, contributions and revisions) if the authenticated user owns the program.
- \`POST /api/paideuo/programs/{programId}/v2/draft\`: create **only the first** V2 draft graph. Body: \`{"operationId":"unique-stable-key","model":{"modelVersion":2,"programKey":"<PocketBase program ID>","cycles":[],"instances":[],"relativeDays":[],"tracks":[],"contributions":[]}}\`. See the domain validator for nonempty graph shapes.

Draft submission checks ownership, program editability, V2 model version, program identity, relative-day boundaries, track recurrence, stable contribution IDs and basic structured JSON safety. The graph and initial revision receipt are written inside one PocketBase transaction. An identical operationId+payload returns its earlier result; a reused operationId with a different payload or an attempt to create a second draft returns HTTP 409. **Initial draft creation never creates executable scheduled sessions or converts old training data.**

The V2 model may not yet be edited after the initial draft through this API: immutable draft versions and structural revision previews are separate work under #127. These endpoints are not yet exposed through the web UI, Android, import or MCP. The API's graph JSON validation is foundational rather than a complete production schema validator; #125 needs stricter typed prescription/recovery/constraint schema validation before general authoring.

Node regression tests now include a simulated PocketBase transaction for persisted draft round trips, owner isolation, idempotency, duplicate-operation conflicts, protected-rest rejection and preservation of existing completed scheduled sessions. The simulation **does not replace a live PocketBase integration suite**.

## Remaining work before closing #125

1. Expand the authenticated first-draft read/write endpoint into **versioned transactional editing** with strict typed JSON schema validation, cross-record ownership checks, stale-version handling and explicit structural revision previews. The current API only creates an initial draft once.
2. Verify live PocketBase migration/rollback against a disposable database and test owner isolation, unique index violations, graph round-trip, idempotent revisions and two sessions on one relative day.
3. Implement an inventory/backup/dry-run GPP conversion (229 published workouts and 15 configured weeks at observation time), including every expected historical result, notification state, HR attachment and food log. Do not hard-code counts; abort on unexpected/orphaned records.
4. Integrate all V2 consumers before actually switching the user-owned live data (#126/#127/#131). Remove legacy authoring paths only after a parity-verified cutover.

This foundation intentionally does **not** claim that V2 scheduling or historical migration is complete.
