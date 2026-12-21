/* oxlint-disable import/no-commonjs */
// Immutable, read-only publication of a reviewed disposable materialization.
// No HTTP write entrypoint and no conversion into an ordinary stage receipt.
const { serialize } = require("./program-model-v2-domain.cjs");
const {
  materializationRecords,
} = require("./program-model-v2-legacy-execution-materialization.cjs");
const {
  validatePublishedExecution,
} = require("./program-model-v2-published-execution-contract.cjs");
const assert = (ok, message) => {
  if (!ok) throw Error(message);
};
const eq = (a, b) => serialize(a) === serialize(b);
const byId = (a, b) => a.id.localeCompare(b.id);
const fields = {
  stages: [
    "id",
    "owner",
    "program",
    "logical_key",
    "host_identity",
    "planned_local_date",
    "timezone",
    "preflight_hash",
    "member_snapshots",
    "state",
    "revision",
    "operation_id",
  ],
  reservations: [
    "id",
    "owner",
    "program",
    "staging",
    "logical_key",
    "execution_key",
    "snapshot_hash",
    "operation_id",
    "state",
    "revision",
  ],
  publications: [
    "id",
    "owner",
    "program",
    "reservation",
    "logical_key",
    "execution_key",
    "snapshot_hash",
    "snapshot",
    "operation_id",
    "revision",
  ],
  receipt: [
    "owner",
    "program",
    "operation_id",
    "request_hash",
    "kind",
    "reason",
    "before_state",
    "after_state",
    "affected_ids",
  ],
};
const jsonFields = new Set([
  "member_snapshots",
  "snapshot",
  "before_state",
  "after_state",
  "affected_ids",
]);
const recordFields = (row, kind) =>
  Object.fromEntries(
    fields[kind].map((k) => [
      k,
      k === "id"
        ? row.id
        : k === "revision"
          ? row.getInt(k)
          : jsonFields.has(k)
            ? JSON.parse(row.getString(k))
            : row.getString(k),
    ]),
  );

const sealMaterialization = ({ stages, reservations, receipt }, reviewedHash, hash) => {
  assert(
    /^[a-f0-9]{64}$/.test(reviewedHash) && hash({ stages, reservations, receipt }) === reviewedHash,
    "Execution identity materialization hash mismatch.",
  );
  const evidence = receipt.after_state?.migrationMaterialization;
  const owner = receipt.owner,
    programId = receipt.program;
  assert(
    receipt.kind === "stage" &&
      evidence?.kind === "pmv2_disposable_legacy_execution_materialization" &&
      evidence.programId === programId &&
      receipt.request_hash === hash(evidence) &&
      !receipt.after_state.result &&
      !receipt.after_state.reservationResult &&
      evidence.stagingHash === hash(stages) &&
      evidence.reservationHash === hash(reservations) &&
      evidence.publicationReady === false &&
      evidence.executionEnabled === false &&
      evidence.completionEnabled === false &&
      evidence.offlineSyncAuthority === "unverified",
    "Invalid migration materialization receipt.",
  );
  const stageById = new Map(stages.map((s) => [s.id, s]));
  const mappings = new Map(evidence.mappings.map((m) => [m.executionId, m]));
  assert(
    reservations.length > 0 &&
      reservations.length === stages.length &&
      stageById.size === stages.length &&
      mappings.size === reservations.length &&
      evidence.mappings.length === reservations.length &&
      new Set(reservations.map((r) => r.id)).size === reservations.length &&
      new Set(reservations.map((r) => r.staging)).size === reservations.length &&
      new Set(reservations.map((r) => r.logical_key)).size === reservations.length &&
      eq(
        receipt.affected_ids,
        reservations.map((r) => r.id),
      ),
    "Incomplete migration execution identity set.",
  );
  const operationId = "pmv2-seal-" + reviewedHash;
  const publications = [],
    publicationIds = new Set();
  for (const r of reservations) {
    const s = stageById.get(r.staging),
      m = mappings.get(r.id);
    assert(
      s &&
        m &&
        r.owner === owner &&
        s.owner === owner &&
        r.program === programId &&
        s.program === programId &&
        r.operation_id === receipt.operation_id &&
        s.operation_id === receipt.operation_id &&
        r.state === "reserved" &&
        s.state === "staged" &&
        r.revision === 1 &&
        s.revision === 1 &&
        r.logical_key === s.logical_key &&
        r.logical_key === m.logicalKey &&
        r.execution_key === "reservation:" + s.id &&
        m.stagingId === s.id &&
        m.hostIdentity === s.host_identity &&
        m.snapshotHash === r.snapshot_hash &&
        Array.isArray(s.member_snapshots) &&
        s.member_snapshots.length === 1,
      "Staged migration execution identity mismatch.",
    );
    const state = {
      id: s.id,
      program: s.program,
      owner: s.owner,
      logicalKey: s.logical_key,
      hostIdentity: s.host_identity,
      plannedLocalDate: s.planned_local_date,
      timezone: s.timezone,
      state: s.state,
      revision: s.revision,
      preflightHash: s.preflight_hash,
      members: s.member_snapshots,
    };
    assert(hash(state) === r.snapshot_hash, "Migration reservation snapshot mismatch.");
    const member = s.member_snapshots[0];
    assert(
      member.contributionIdentity === s.host_identity &&
        m.memberKey === "v2-member:" + member.contributionIdentity &&
        Array.isArray(member.prescriptionSnapshot?.components) &&
        eq(
          m.componentMappings,
          member.prescriptionSnapshot.components.map((c) => ({
            legacyComponentKey: c.key,
            prescriptionComponentKey: c.key,
          })),
        ),
      "Migration component mapping mismatch.",
    );
    const snapshot = validatePublishedExecution({
      schemaVersion: 2,
      kind: "v2_published_execution",
      state: "published",
      programId,
      executionId: r.id,
      stagingId: s.id,
      logicalKey: r.logical_key,
      hostIdentity: s.host_identity,
      plannedLocalDate: s.planned_local_date,
      timezone: s.timezone,
      revision: 1,
      offlineSyncAuthority: "unverified",
      executionEnabled: false,
      completionEnabled: false,
      members: [
        {
          contributionIdentity: member.contributionIdentity,
          componentKey: m.memberKey,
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
    const id = hash({ kind: "pmv2-legacy-publication-id", reviewedHash, executionId: r.id }).slice(
      0,
      15,
    );
    assert(
      !mappings.has(id) && !stageById.has(id) && !publicationIds.has(id),
      "Migration publication identity collision.",
    );
    publicationIds.add(id);
    publications.push({
      id,
      owner,
      program: programId,
      reservation: r.id,
      logical_key: r.logical_key,
      execution_key: r.execution_key,
      snapshot_hash: hash(snapshot),
      snapshot,
      operation_id: operationId,
      revision: 1,
    });
  }
  publications.sort(byId);
  const ordered = [...publications].sort((a, b) => a.logical_key.localeCompare(b.logical_key));
  // The read-only consumer seals this exact tuple for every publication.
  const publicationFingerprint = hash(
    ordered.map((p) => ({
      reservationId: p.reservation,
      executionKey: p.execution_key,
      snapshot: p.snapshot,
    })),
  );
  const publicationResult = {
    kind: "v2_publication",
    status: "published",
    programId,
    publicationFingerprint,
    publishedCount: ordered.length,
    published: ordered.map((p) => ({
      publicationId: p.id,
      executionId: p.reservation,
      logicalKey: p.logical_key,
    })),
    executionEnabled: false,
    completionEnabled: false,
    offlineSyncAuthority: "unverified",
    v1CalendarChanged: false,
  };
  const migrationPublication = {
    kind: "pmv2_disposable_legacy_publication",
    programId,
    ledgerHash: evidence.ledgerHash,
    identityClaimHash: evidence.identityClaimHash,
    reconciliationPlanHash: evidence.reconciliationPlanHash,
    publicationPreparationHash: evidence.publicationPreparationHash,
    executionIdentityMaterializationHash: reviewedHash,
    publicationFingerprint,
    publicationReady: false,
    executionEnabled: false,
    completionEnabled: false,
    offlineSyncAuthority: "unverified",
  };
  const publishReceipt = {
    owner,
    program: programId,
    operation_id: operationId,
    request_hash: hash(migrationPublication),
    kind: "publish",
    reason: "Seal disposable legacy execution snapshots",
    before_state: { fingerprint: publicationFingerprint, publishedCount: 0 },
    after_state: { publicationResult, migrationPublication },
    affected_ids: publicationResult.published.map((p) => p.publicationId),
  };
  return {
    publications,
    receipt: publishReceipt,
    report: {
      publishedExecutionCount: publications.length,
      migrationPublicationFingerprint: publicationFingerprint,
      migrationPublicationHash: hash({ publications, receipt: publishReceipt }),
      publicationReady: false,
    },
  };
};
const publicationRecords = (payload, schedule, status, hash) =>
  sealMaterialization(
    materializationRecords(payload, schedule, status, hash),
    payload.publicationMaterializationHash,
    hash,
  );

// Observe-only consumer rederives migration seals from the persisted
// materialization (not a fabricated normal stage/reservation receipt).
const verifyMigrationPublication = (
  { stages, reservations, revisions, publications, publishReceipt },
  hash,
) => {
  const after = recordFields(publishReceipt, "receipt").after_state;
  const marker = after.migrationPublication;
  const materializationReceipts = revisions.filter(
    (r) =>
      r.getString("kind") === "stage" &&
      JSON.parse(r.getString("after_state") || "null")?.migrationMaterialization,
  );
  assert(
    marker?.kind === "pmv2_disposable_legacy_publication" && materializationReceipts.length === 1,
    "Missing disposable migration materialization receipt.",
  );
  const expected = sealMaterialization(
    {
      stages: stages.map((r) => recordFields(r, "stages")).sort(byId),
      reservations: reservations.map((r) => recordFields(r, "reservations")).sort(byId),
      receipt: recordFields(materializationReceipts[0], "receipt"),
    },
    marker.executionIdentityMaterializationHash,
    hash,
  );
  assert(
    eq(
      expected.publications,
      publications.map((r) => recordFields(r, "publications")).sort(byId),
    ) && eq(expected.receipt, recordFields(publishReceipt, "receipt")),
    "Migration publication seal mismatch.",
  );
  return expected.report;
};
module.exports = { publicationRecords, sealMaterialization, verifyMigrationPublication };
