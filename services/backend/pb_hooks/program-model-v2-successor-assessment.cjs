/* oxlint-disable import/no-commonjs */
// Internal policy for a future atomic native publication transaction.
// Inputs are server-derived verified snapshots, never client-declared history.
// This is a necessary evidence gate, not schedule/composition authorization.
const { serialize } = require("./program-model-v2-domain.cjs");
const {
  validatePublishedExecution,
} = require("./program-model-v2-published-execution-contract.cjs");
const digest = (value) => $security.sha256(serialize(value));
const fail = () => {
  throw new ApiError(409, "Native V2 successor evidence requires reconciliation.");
};
const inventory = (plan, programId) => {
  if (
    !Array.isArray(plan?.items) ||
    !Array.isArray(plan?.seals) ||
    plan.items.length !== plan.seals.length
  )
    fail();
  const seals = new Map(),
    items = new Map(),
    logical = new Set(),
    members = new Set(),
    staging = new Set();
  for (const seal of plan.seals) {
    if (
      !seal?.executionId ||
      !/^[a-f0-9]{64}$/.test(seal.snapshotHash ?? "") ||
      seals.has(seal.executionId)
    )
      fail();
    seals.set(seal.executionId, seal.snapshotHash);
  }
  for (const item of plan.items) {
    try {
      validatePublishedExecution(item);
    } catch {
      fail();
    }
    if (
      item.programId !== programId ||
      items.has(item.executionId) ||
      logical.has(item.logicalKey) ||
      staging.has(item.stagingId) ||
      digest(item) !== seals.get(item.executionId) ||
      item.members.some((member) => members.has(member.contributionIdentity))
    )
      fail();
    items.set(item.executionId, item);
    logical.add(item.logicalKey);
    staging.add(item.stagingId);
    for (const member of item.members) members.add(member.contributionIdentity);
  }
  if (items.size !== seals.size) fail();
  return { items, seals, logical, members, staging };
};
// Match exact immutable execution identity, revision and snapshot bytes.
// Program-level permission is not sufficient to authorize a completion.
const requireSealedExecution = (plan, snapshot, snapshotHash) => {
  const items = plan?.items?.filter((item) => item.executionId === snapshot.executionId) ?? [];
  const seals = plan?.seals?.filter((seal) => seal.executionId === snapshot.executionId) ?? [];
  if (
    items.length !== 1 ||
    seals.length !== 1 ||
    seals[0].snapshotHash !== snapshotHash ||
    digest(snapshot) !== snapshotHash ||
    serialize(items[0]) !== serialize(snapshot)
  )
    throw new ApiError(409, "Execution is not authorized by the verified publication.");
  return items[0];
};
const assessSuccessor = ({
  selection,
  candidate,
  expectedAuthorityVersion,
  expectedSelectionId,
  todayLocalDate,
}) => {
  const programId = selection?.basis?.programId;
  if (
    !programId ||
    !selection.selectionId ||
    !Number.isSafeInteger(selection.authorityVersion) ||
    selection.authorityVersion < 1 ||
    selection.authorityVersion !== expectedAuthorityVersion ||
    selection.selectionId !== expectedSelectionId
  )
    throw new ApiError(409, "Native V2 selection is stale.");
  if (
    typeof todayLocalDate !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(todayLocalDate) ||
    !Number.isFinite(Date.parse(todayLocalDate + "T00:00:00Z")) ||
    new Date(todayLocalDate + "T00:00:00Z").toISOString().slice(0, 10) !== todayLocalDate
  )
    fail();
  const previous = inventory(selection.plan, programId),
    next = inventory(candidate, programId);
  if (
    !(selection.completed instanceof Map) ||
    [...selection.completed.keys()].some((id) => !previous.items.has(id))
  )
    fail();
  const retained = [],
    added = [],
    conflicts = [];
  const conflict = (code, executionId) => conflicts.push({ code, executionId, severity: "hard" });
  for (const [executionId, old] of [...previous.items].sort(([a], [b]) => a.localeCompare(b))) {
    const proposed = next.items.get(executionId);
    if (proposed && next.seals.get(executionId) === previous.seals.get(executionId)) {
      retained.push({
        executionId,
        snapshotHash: previous.seals.get(executionId),
        completionStatus: selection.completed.has(executionId) ? "completed" : "not_received",
      });
      continue;
    }
    // Neither a past nor a future seal may be removed or reused. A cached
    // client may hold an active/finished attempt for ANY exposed execution.
    conflict(
      selection.completed.has(executionId)
        ? "sealed_execution_completed"
        : "offline_execution_evidence_unverified",
      executionId,
    );
    if (proposed) conflict("sealed_execution_identity_reused", executionId);
    if (old.plannedLocalDate <= todayLocalDate)
      conflict("historical_execution_protected", executionId);
  }
  for (const [executionId, item] of [...next.items].sort(([a], [b]) => a.localeCompare(b))) {
    if (previous.items.has(executionId)) continue;
    if (
      previous.logical.has(item.logicalKey) ||
      previous.staging.has(item.stagingId) ||
      item.members.some((member) => previous.members.has(member.contributionIdentity))
    )
      conflict("historical_identity_reused", executionId);
    if (item.plannedLocalDate <= todayLocalDate) conflict("new_execution_not_future", executionId);
    if (item.revision !== selection.authorityVersion + 1)
      conflict("successor_execution_revision_invalid", executionId);
    added.push({ executionId, snapshotHash: next.seals.get(executionId) });
  }
  if (!added.length && !conflicts.length) conflict("no_publication_change", null);
  const evidence = {
    kind: "v2_successor_evidence_assessment",
    programId,
    previousSelectionId: selection.selectionId,
    previousAuthorityVersion: selection.authorityVersion,
    successorVersion: selection.authorityVersion + 1,
    todayLocalDate,
    retained,
    added,
    conflicts,
    // Completion content is bound, not returned. A newly accepted or corrected
    // result changes the assessment even when the candidate is identical.
    completionFingerprint: digest([...selection.completed].sort(([a], [b]) => a.localeCompare(b))),
  };
  return {
    ...evidence,
    evidenceEligible: conflicts.length === 0,
    evidenceHash: digest(evidence),
    commitEnabled: false,
    offlineSyncStatus: "unverified",
  };
};
module.exports = { requireSealedExecution, assessSuccessor };
