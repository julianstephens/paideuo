/* oxlint-disable import/no-commonjs */
// Disposable-only derivation. The receipt deliberately has neither a normal
// stage result nor a normal reservation result: it cannot authorize publication.
const { serialize } = require("./program-model-v2-domain.cjs");
const { preparationRecords } = require("./program-model-v2-legacy-publication-preparation.cjs");
const {
  validatePublishedExecution,
} = require("./program-model-v2-published-execution-contract.cjs");
const assert = (ok, message) => {
  if (!ok) throw Error(message);
};
const eq = (a, b) => serialize(a) === serialize(b);
const byId = (a, b) => a.id.localeCompare(b.id);

const materializationRecords = (payload, schedule, programStatus, hash) => {
  const prep = preparationRecords(payload, schedule, programStatus, hash);
  const {
    programId,
    owner,
    publicationPlan: plan,
    publicationPlanHash,
    materializationPreparationHash,
  } = payload;
  assert(
    /^[a-f0-9]{64}$/.test(materializationPreparationHash) &&
      prep.report.publicationPreparationHash === materializationPreparationHash,
    "Publication preparation hash mismatch.",
  );
  const source = new Map(payload.occurrences.map((o) => [o.mapping.sourceId, o]));
  const rows = new Map(plan.rows.map((r) => [r.identity, r]));
  const claims = new Map(payload.identityClaims.map((c) => [c.id, c]));
  const operationId = "pmv2-materialize-" + materializationPreparationHash;
  const input = {
    kind: "pmv2_disposable_legacy_execution_materialization",
    programId,
    ledgerHash: payload.ledgerHash,
    identityClaimHash: plan.identityClaimHash,
    reconciliationPlanHash: publicationPlanHash,
    publicationPreparationHash: materializationPreparationHash,
  };
  // This is not the ordinary authoritative staging revision hash.
  const preflightHash = hash(input);
  const stages = [],
    reservations = [],
    mappings = [],
    stageIds = new Set();
  for (const c of plan.candidates) {
    const id = c.legacyExecutionId,
      row = rows.get(id),
      occurrence = source.get(id),
      claim = claims.get(id);
    assert(
      row?.disposition === "matched_planned_workout" &&
        occurrence &&
        claim?.disposition === "planned" &&
        claim.links.length === 0 &&
        /^[A-Za-z0-9]{15}$/.test(id) &&
        occurrence.mapping.executionId === id,
      "Invalid matched legacy execution identity.",
    );
    const original = JSON.parse(occurrence.source.row.prescription_snapshot);
    const member = c.member;
    assert(
      original.sessionType !== "rest" &&
        eq(original, member.prescriptionSnapshot) &&
        hash(original) === row.archivedSnapshotHash,
      "Execution prescription snapshot mismatch.",
    );
    assert(
      Array.isArray(original.components) &&
        eq(
          original.components.map((x) => x.key),
          row.legacyComponentKeys,
        ) &&
        new Set(row.legacyComponentKeys).size === row.legacyComponentKeys.length &&
        row.legacyComponentKeys.every((k) => typeof k === "string" && k.length > 0),
      "Execution component identity mismatch.",
    );
    // Deterministic PocketBase staging IDs are a separate namespace. Never
    // generate a new execution ID; the reservation takes the original V1 ID.
    const stagingId = hash({
      kind: "pmv2-legacy-staging-id",
      materializationPreparationHash,
      id,
    }).slice(0, 15);
    assert(
      !claims.has(stagingId) && !stageIds.has(stagingId),
      "Legacy staging identity collision.",
    );
    stageIds.add(stagingId);
    const stage = {
      id: stagingId,
      owner,
      program: programId,
      logical_key: c.logicalKey,
      host_identity: c.hostIdentity,
      planned_local_date: c.plannedLocalDate,
      timezone: c.timezone,
      preflight_hash: preflightHash,
      member_snapshots: [member],
      state: "staged",
      revision: 1,
      operation_id: operationId,
    };
    // Match the production reservation's snapshot hashing contract, without
    // invoking its allocator or supplying an authoritative stage receipt.
    const state = {
      id: stagingId,
      program: programId,
      owner,
      logicalKey: c.logicalKey,
      hostIdentity: c.hostIdentity,
      plannedLocalDate: c.plannedLocalDate,
      timezone: c.timezone,
      state: "staged",
      revision: 1,
      preflightHash,
      members: [member],
    };
    const reservation = {
      id,
      owner,
      program: programId,
      staging: stagingId,
      logical_key: c.logicalKey,
      execution_key: "reservation:" + stagingId,
      snapshot_hash: hash(state),
      operation_id: operationId,
      state: "reserved",
      revision: 1,
    };
    // Check the eventual immutable snapshot contract, but never create a
    // published record, grant session authority or manufacture a result.
    validatePublishedExecution({
      schemaVersion: 2,
      kind: "v2_published_execution",
      state: "published",
      programId,
      executionId: id,
      stagingId,
      logicalKey: c.logicalKey,
      hostIdentity: c.hostIdentity,
      plannedLocalDate: c.plannedLocalDate,
      timezone: c.timezone,
      revision: 1,
      offlineSyncAuthority: "unverified",
      executionEnabled: false,
      completionEnabled: false,
      members: [
        {
          contributionIdentity: member.contributionIdentity,
          componentKey: c.memberKey,
          trackKey: member.trackKey,
          sourceRuleKey: member.sourceRuleKey,
          recurrenceOrdinal: member.recurrenceOrdinal,
          prescriptionVersion: member.prescriptionVersion,
          prescriptionSnapshot: member.prescriptionSnapshot,
          order: member.order,
          required: member.required,
        },
      ],
    });
    stages.push(stage);
    reservations.push(reservation);
    mappings.push({
      executionId: id,
      stagingId,
      logicalKey: c.logicalKey,
      hostIdentity: c.hostIdentity,
      memberKey: c.memberKey,
      sourceHash: claim.sourceHash,
      snapshotHash: reservation.snapshot_hash,
      // The wrapper member key and nested prescription component keys occupy
      // different scopes. Preserve nested V1 keys rather than renaming them.
      componentMappings: row.legacyComponentKeys.map((key) => ({
        legacyComponentKey: key,
        prescriptionComponentKey: key,
      })),
    });
  }
  stages.sort(byId);
  reservations.sort(byId);
  mappings.sort((a, b) => a.executionId.localeCompare(b.executionId));
  assert(
    reservations.length === prep.bindings.bindings.length &&
      new Set(reservations.map((r) => r.id)).size === reservations.length &&
      new Set(reservations.map((r) => r.logical_key)).size === reservations.length,
    "Duplicate or incomplete execution identity materialization.",
  );
  const evidence = {
    ...input,
    mappings,
    stagingHash: hash(stages),
    reservationHash: hash(reservations),
    publicationReady: false,
    executionEnabled: false,
    completionEnabled: false,
    offlineSyncAuthority: "unverified",
  };
  const receipt = {
    owner,
    program: programId,
    operation_id: operationId,
    request_hash: hash(evidence),
    kind: "stage",
    reason: "Disposable legacy execution identity materialization",
    before_state: { stagingCount: 0, reservationCount: 0 },
    after_state: { migrationMaterialization: evidence },
    affected_ids: reservations.map((r) => r.id),
  };
  return {
    stages,
    reservations,
    receipt,
    report: {
      executionIdentityMaterializationHash: hash({ stages, reservations, receipt }),
      materializedStagingCount: stages.length,
      materializedExecutionIdentityCount: reservations.length,
      preservedUnmaterializedLegacyIdentityCount: claims.size - reservations.length,
      materializedComponentMappingCount: mappings.reduce(
        (n, m) => n + m.componentMappings.length,
        0,
      ),
      publicationReady: false,
    },
  };
};
module.exports = { materializationRecords };
