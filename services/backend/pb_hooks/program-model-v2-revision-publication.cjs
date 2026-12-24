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
// Resolve the current selection against immutable authoring identities.
// The stored graph is not rewritten by a successor: a later preview must
// use the selected dates and prescriptions, not the initial publication.
const effectiveProjection = (projection, historical, selection) => {
  const byId = new Map(projection.prescriptionContributions.map((item) => [item.identity, item]));
  const evidence = new Map(historical.evidence.map((item) => [item.identity, item]));
  const lineage = new Map();
  const entries = [];
  for (const execution of selection.plan.items) {
    for (const member of execution.members) {
      let source = byId.get(member.contributionIdentity);
      if (
        !source &&
        execution.revision > 1 &&
        member.contributionIdentity.startsWith("revision-contribution:")
      ) {
        const matches = [...byId.values()].filter(
          (item) =>
            item.trackKey === member.trackKey &&
            item.sourceRuleKey === member.sourceRuleKey &&
            item.recurrenceOrdinal === member.recurrenceOrdinal &&
            item.prescriptionVersion < member.prescriptionVersion,
        );
        if (matches.length === 1) source = matches[0];
      }
      if (
        !source ||
        !evidence.has(source.identity) ||
        source.trackKey !== member.trackKey ||
        source.sourceRuleKey !== member.sourceRuleKey ||
        source.recurrenceOrdinal !== member.recurrenceOrdinal ||
        (source.identity === member.contributionIdentity &&
          source.prescriptionVersion !== member.prescriptionVersion)
      )
        fail();
      if (!lineage.has(source.identity)) lineage.set(source.identity, []);
      lineage.get(source.identity).push(member.contributionIdentity);
      entries.push({ source, member, execution });
    }
  }
  const remap = (dependency) => {
    const ids = lineage.get(dependency.beforeContributionIdentity);
    // A missing or ambiguous lineage must remain unresolved even if one
    // of multiple selected occurrences happens to retain the original ID.
    return ids?.length === 1
      ? { ...dependency, beforeContributionIdentity: ids[0] }
      : {
          ...dependency,
          beforeContributionIdentity:
            "unresolved-revision:" + digest(dependency.beforeContributionIdentity),
        };
  };
  const current = entries.map(({ source, member, execution }) => ({
    ...source,
    identity: member.contributionIdentity,
    occurrenceId: execution.executionId,
    plannedLocalDate: execution.plannedLocalDate,
    prescriptionVersion: member.prescriptionVersion,
    prescriptionSnapshot: member.prescriptionSnapshot,
    dependencies: (source.dependencies ?? []).map(remap),
    ...(source.constraints
      ? {
          constraints: {
            ...source.constraints,
            ...(source.constraints.dependencies
              ? { dependencies: source.constraints.dependencies.map(remap) }
              : {}),
          },
        }
      : {}),
  }));
  return {
    projection: { ...projection, prescriptionContributions: current },
    historical: {
      ...historical,
      evidence: entries.map(({ source, member, execution }) => ({
        ...evidence.get(source.identity),
        identity: member.contributionIdentity,
        state: selection.completed.has(execution.executionId) ? "completed" : "planned",
      })),
      hostBindings: entries.flatMap(({ source, member }) =>
        historical.hostBindings
          .filter((binding) => binding.contributionIdentity === source.identity)
          .map((binding) => ({ ...binding, contributionIdentity: member.contributionIdentity })),
      ),
      versionRows: [
        ...historical.versionRows,
        [
          "selection",
          selection.basis.basisHash,
          [...selection.completed]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([id, attempt]) => [id, digest(attempt)]),
        ],
      ],
    },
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
module.exports = { hasSelection, hasPublication, assertDraftOnly, inspect, apply, impact, effectiveProjection };
