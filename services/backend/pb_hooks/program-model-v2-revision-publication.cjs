/* oxlint-disable import/no-commonjs */
// Published native contributions can still have draft source rows. The
// publication ledger, not the source row's state, determines edit authority.
const { serialize } = require("./program-model-v2-domain.cjs");
const rows = (db, table, programId) =>
  db.findRecordsByFilter(table, "program = {:programId}", "id", 0, 0, { programId });
const digest = (value) => $security.sha256(serialize(value));
const fail = () => {
  throw new ApiError(409, "V2 revision publication history requires reconciliation.");
};
const hasPublication = (db, programId) =>
  rows(db, "paideuo_v2_published_executions", programId).length > 0 ||
  rows(db, "paideuo_v2_revisions", programId).some((r) => r.getString("kind") === "publish");
const assertDraftOnly = (db, programId) => {
  if (hasPublication(db, programId))
    throw new ApiError(409, "Published V2 programs require a native revision transaction.");
};
const hasSelection = (db, programId) => {
  let selected = false;
  for (const table of [
    "paideuo_v2_native_authority",
    "paideuo_v2_activation_receipts",
    "paideuo_v2_publication_selections",
  ]) {
    // Pre-75 restored schemas do not have native selection storage.
    try {
      db.findCollectionByNameOrId(table);
    } catch {
      continue;
    }
    if (rows(db, table, programId).length) selected = true;
  }
  return selected;
};
// Caller already authenticated ownership; use the selected reader to verify
// all seals, fences and completion receipts. Never infer a local journal is
// empty merely because there is no result in PocketBase.
const inspect = (db, programId, owner) => {
  const selected = hasSelection(db, programId);
  if (!selected && !hasPublication(db, programId)) return null;
  if (!selected)
    return {
      kind: "published_unselected",
      versionRows: [
        ...rows(db, "paideuo_v2_published_executions", programId).map((r) => [
          r.id,
          r.getString("snapshot_hash"),
          r.getString("owner"),
        ]),
        ...rows(db, "paideuo_v2_revisions", programId)
          .filter((r) => r.getString("kind") === "publish")
          .map((r) => [r.id, r.getString("request_hash"), r.getString("owner")]),
      ],
    };
  const selection = require("./program-model-v2-native-read.cjs").read(db, programId, owner);
  if (!selection) fail();
  const seals = new Map(selection.plan.seals.map((s) => [s.executionId, s.snapshotHash]));
  const executions = selection.plan.items.map((item) => ({
    executionId: item.executionId,
    logicalKey: item.logicalKey,
    plannedLocalDate: item.plannedLocalDate,
    timezone: item.timezone,
    revision: item.revision,
    snapshotHash: seals.get(item.executionId),
    memberIdentities: [...item.members]
      .sort((a, b) => a.order - b.order)
      .map((m) => m.contributionIdentity),
    completionStatus: selection.completed.has(item.executionId) ? "completed" : "not_received",
  }));
  return {
    kind: "native_selected",
    authorityVersion: selection.authorityVersion,
    authorityId: selection.authorityId,
    publicationReceiptId: selection.basis.receiptId,
    executions,
    versionRows: [
      selection.basis.basisHash,
      selection.authorityId,
      selection.activationReceiptId,
      selection.selectionId,
      selection.authorityVersion,
      executions,
      [...selection.completed]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([id, attempt]) => [id, digest(attempt)]),
    ],
  };
};
const apply = (historical, publication) => {
  if (!publication) return historical;
  const byMember = new Map();
  for (const execution of publication.executions ?? []) {
    for (const identity of execution.memberIdentities) {
      if (byMember.has(identity)) fail();
      byMember.set(identity, execution);
    }
  }
  // The existing migrated/hosted evidence remains meaningful for previews,
  // but unselected sealed source rows cannot be treated as editable drafts.
  const evidence = historical.evidence.map((item) => {
    const execution = byMember.get(item.identity);
    if (execution)
      return {
        ...item,
        state: execution.completionStatus === "completed" ? "completed" : "planned",
      };
    return item.state === "draft" ? { ...item, state: "unverified" } : item;
  });
  const known = new Set(evidence.map((item) => item.identity));
  if (publication.kind === "native_selected" && [...byMember.keys()].some((id) => !known.has(id)))
    fail();
  return {
    ...historical,
    evidence,
    unverified: evidence.filter((item) => item.state === "unverified").map((item) => item.identity),
    versionRows: [
      ...historical.versionRows,
      ["publication", publication.kind, publication.versionRows],
    ],
  };
};
const impact = (publication, identity) => {
  if (!publication) return null;
  const execution =
    publication.executions?.find((row) => row.memberIdentities.includes(identity)) ?? null;
  const conflicts = [
    {
      code: "published_revision_transaction_required",
      severity: "hard",
      contributionIdentity: identity,
    },
  ];
  if (execution) {
    conflicts.push({
      code:
        execution.completionStatus === "completed"
          ? "sealed_execution_completed"
          : "offline_execution_evidence_unverified",
      severity: "hard",
      contributionIdentity: identity,
      executionId: execution.executionId,
    });
    if (execution.memberIdentities.length > 1)
      conflicts.push({
        code: "sealed_composition_impact_review_required",
        severity: "hard",
        contributionIdentity: identity,
        executionId: execution.executionId,
      });
  } else if (publication.kind === "native_selected")
    conflicts.push({
      code: "sealed_contribution_mapping_missing",
      severity: "hard",
      contributionIdentity: identity,
    });
  return {
    state: publication.kind,
    authorityVersion: publication.authorityVersion ?? null,
    publicationReceiptId: publication.publicationReceiptId ?? null,
    affectedExecution: execution,
    offlineSyncStatus: "unverified",
    conflicts,
  };
};
module.exports = { hasPublication, assertDraftOnly, inspect, apply, impact };
