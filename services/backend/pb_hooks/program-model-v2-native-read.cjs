/* oxlint-disable import/no-commonjs */
// The native reader is independent of the migrated V1 schedule partition.
// It never grants runtime permission. The caller owns the transaction.
const { serialize } = require("./program-model-v2-domain.cjs");
const { readSelection } = require("./program-model-v2-native-activation.cjs");
const { verifiedEvidence } = require("./program-model-v2-result-integrity.cjs");
const { validateAck } = require("./program-model-v2-completion-protocol.cjs");
const fail = () => {
  throw new ApiError(409, "Native V2 completion history requires reconciliation.");
};
const json = (record, field) => JSON.parse(record.getString(field));
const digest = (value) => $security.sha256(serialize(value));
const read = (db, programId, owner) => {
  const selection = readSelection(db, programId, owner);
  if (!selection) return null;
  const snapshots = new Map(selection.plan.items.map((item) => [item.executionId, item]));
  const seals = new Map(selection.plan.seals.map((item) => [item.executionId, item.snapshotHash]));
  const publications = new Map(
    selection.basis.executions.map((item) => [item.executionId, item.publicationId]),
  );
  const receipts = new Map();
  const completed = new Map(),
    operations = new Set(),
    attempts = new Set();
  // Do not hide malformed foreign-owner rows behind the owner filter.
  const rows = db.findRecordsByFilter(
    "paideuo_v2_execution_results",
    "program = {:programId}",
    "id",
    0,
    0,
    { programId },
  );
  for (const row of rows) {
    try {
      const id = row.getString("execution"),
        published = snapshots.get(id),
        seal = seals.get(id);
      const attempt = json(row, "evidence"),
        ack = json(row, "acknowledgement");
      if (
        !published ||
        completed.has(id) ||
        !row.id ||
        row.getString("owner") !== owner ||
        row.getString("program") !== programId ||
        row.getString("publication") !== publications.get(id) ||
        row.getString("attempt_id") !== attempt.attemptId ||
        row.getString("operation_id") !== attempt.operationId ||
        row.getInt("execution_revision") !== published.revision ||
        row.getString("request_hash") !== digest(attempt) ||
        row.getString("snapshot_hash") !== seal ||
        operations.has(attempt.operationId) ||
        attempts.has(attempt.attemptId)
      )
        fail();
      verifiedEvidence(attempt, published, seal, (value) => $security.sha256(value));
      // Lazy require avoids a cycle through runtime.access.
      if (!require("./program-model-v2-runtime.cjs").validateRuntimeEvidence(attempt, published))
        fail();
      const decision = validateAck(attempt, ack, published);
      if (
        ack.status !== "accepted" ||
        decision.decision !== "safe_to_mark_synced" ||
        decision.receiptId !== row.id
      )
        fail();
      // Reject evidence that cannot be represented as one ordinary review.
      const projection = require("./program-model-v2-native-projection.cjs").project(
        published,
        attempt,
      );
      receipts.set(row.id, { row, projection });
      completed.set(id, attempt);
      operations.add(attempt.operationId);
      attempts.add(attempt.attemptId);
    } catch {
      fail();
    }
  }
  const corrections = require("./program-model-v2-component-corrections.cjs").readProgram(
    db,
    programId,
    owner,
    receipts,
  );
  return { ...selection, completed, corrections };
};
// Produces one calendar identity per sealed execution, without inventing a V1
// schedule/session. A future consumer must still gate execution availability.
const sessions = (selection, programName) => {
  const seals = new Map(selection.plan.seals.map((seal) => [seal.executionId, seal.snapshotHash]));
  const initialDates = new Map(
    (selection.initialPlan ?? selection.plan).items.map((item) => [
      item.executionId,
      item.plannedLocalDate,
    ]),
  );
  return selection.plan.items.map((item) => ({
    id: "v2-runtime:" + item.executionId,
    programId: item.programId,
    programName,
    scheduledDate: item.plannedLocalDate,
    originalDate: initialDates.get(item.executionId) ?? item.plannedLocalDate,
    timezone: item.timezone,
    manuallyMoved:
      initialDates.has(item.executionId) &&
      initialDates.get(item.executionId) !== item.plannedLocalDate,
    revision: "v2-runtime:" + item.programId + ":" + seals.get(item.executionId),
    ...require("./program-model-v2-component-corrections.cjs").overlay(
      require("./program-model-v2-native-projection.cjs").project(
        item,
        selection.completed.get(item.executionId),
      ),
      selection.corrections?.get(item.executionId),
    ),
  }));
};
// Ordinary consumers share one all-or-nothing eligibility decision. Never show
// a subset of an unready publication as a complete executable program.
const ready = (selection, programName) => {
  if (!selection) return null;
  let projected;
  try {
    projected = sessions(selection, programName);
  } catch (error) {
    if (selection.completed.size) fail();
    if (error.message !== "Native V2 execution cannot be projected without reconciliation.")
      throw error;
    return null;
  }
  const { validProjection } = require("./program-model-v2-consumer-contract.cjs");
  const compatible =
    projected.every(validProjection) &&
    selection.plan.items.every((item) => {
      const members = [...item.members].sort((a, b) => a.order - b.order);
      const decision = require("./program-model-v2-migration-context.cjs").timezoneDecision(
        item.timezone,
      );
      return (
        decision !== false &&
        require("./program-model-v2-timezones.cjs").validTimezone(item.timezone) &&
        members.every(
          (member) =>
            member.prescriptionSnapshot.rest !== true &&
            member.prescriptionSnapshot.kind !== "rest" &&
            validProjection({
              prescription: member.prescriptionSnapshot,
              completion: null,
              componentResults: [],
            }),
        )
      );
    });
  if (!compatible) {
    if (selection.completed.size) fail();
    return null;
  }
  return projected;
};
const assertResult = (snapshot, attempt) => {
  try {
    const projected = require("./program-model-v2-native-projection.cjs").project(
      snapshot,
      attempt,
    );
    if (!require("./program-model-v2-consumer-contract.cjs").validProjection(projected)) fail();
  } catch {
    fail();
  }
};
module.exports = { read, sessions, ready, assertResult };
