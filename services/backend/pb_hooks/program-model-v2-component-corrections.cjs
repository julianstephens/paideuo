/* oxlint-disable import/no-commonjs */
const { serialize } = require("./program-model-v2-domain.cjs");
const { normalizeForSnapshot } = require("./component-execution.cjs");
const table = "paideuo_v2_component_corrections";
const hash = (value) => $security.sha256(serialize(value));
const same = (a, b) => serialize(a) === serialize(b);
const conflict = (message = "Native component correction history requires reconciliation.") => {
  throw new ApiError(409, message);
};
const installed = (db) => {
  if (typeof db.hasTable === "function") return db.hasTable(table);
  try {
    db.findCollectionByNameOrId(table);
    return true;
  } catch {
    return false;
  }
};
const anchor = (row) => ({
  owner: row.getString("owner"),
  programId: row.getString("program"),
  executionId: row.getString("execution"),
  receiptId: row.id,
  snapshotHash: row.getString("snapshot_hash"),
  requestHash: row.getString("request_hash"),
});
const root = (identity) => hash({ kind: "v2_component_correction_root", ...identity });
const normalize = (entries, prescription) => normalizeForSnapshot(entries, prescription);
const validTime = (v) => Number.isSafeInteger(v) && v > 0 && Number.isFinite(new Date(v).getTime());

// The caller has already verified the sealed completion and its exact projected
// prescription. Audit the complete correction chain before exposing any head.
const readProgram = (db, programId, owner, receipts) => {
  if (!installed(db)) return new Map();
  const chains = new Map();
  for (const row of db.findRecordsByFilter(
    table,
    "program = {:programId} || receipt.program = {:programId}",
    "version,id",
    0,
    0,
    { programId },
  )) {
    const id = row.getString("receipt");
    const context = receipts.get(id);
    if (!context || row.getString("program") !== programId || row.getString("owner") !== owner)
      conflict();
    if (!chains.has(id)) chains.set(id, []);
    chains.get(id).push(row);
  }
  const heads = new Map();
  for (const [id, { row, projection }] of receipts) {
    const identity = anchor(row);
    if (
      identity.owner !== owner ||
      identity.programId !== programId ||
      !identity.snapshotHash ||
      !identity.requestHash
    )
      conflict();
    let revision = root(identity);
    let previousRevision = null;
    let outcomes = normalizeForSnapshot(
      projection.componentExecutions ?? [],
      projection.prescription,
      false,
      Infinity,
    );
    let version = 0;
    for (const record of chains.get(id) ?? []) {
      try {
        const payload = JSON.parse(record.getString("payload"));
        const normalized = normalize(payload.componentExecutions, projection.prescription);
        const expected = {
          kind: "v2_component_correction",
          ...identity,
          version: version + 1,
          previousRevision: revision,
          recordedAt: payload.recordedAt,
          componentExecutions: normalized,
        };
        if (
          !validTime(payload.recordedAt) ||
          !same(payload, expected) ||
          record.getInt("version") !== expected.version ||
          record.getString("previous_hash") !== revision ||
          record.getString("content_hash") !== hash(expected) ||
          same(outcomes, normalized)
        )
          conflict();
        previousRevision = revision;
        revision = hash(expected);
        outcomes = normalized;
        version++;
      } catch {
        conflict();
      }
    }
    if (heads.has(identity.executionId)) conflict();
    heads.set(identity.executionId, { revision, previousRevision, version, outcomes });
  }
  return heads;
};

const overlay = (projection, head) =>
  !head
    ? projection
    : {
        ...projection,
        ...(head.version > 0 ? { componentExecutions: head.outcomes } : {}),
        componentExecutionRevision: head.revision,
        componentExecutionCorrectionCount: head.version,
      };

const state = (session) => {
  const { sessionLoad, measurementCompleteness } =
    require("./program-model-v2-native-calendar.cjs").enrich(session);
  return {
    revision: session.revision,
    status: session.status,
    completion: session.completion,
    componentResults: session.componentResults,
    componentExecutions: session.componentExecutions ?? [],
    componentExecutionRevision: session.componentExecutionRevision,
    componentExecutionCorrectionCount: session.componentExecutionCorrectionCount,
    sessionLoad,
    measurementCompleteness,
  };
};

const correct = (app, owner, { id, revision, componentExecutions }) => {
  let result;
  app.runInTransaction((db) => {
    const session = require("./program-model-v2-completed-consumer.cjs").completed(db, owner, id);
    if (!session.componentExecutionRevision)
      conflict("This completed workout does not support native receipt corrections.");
    const rows = db.findRecordsByFilter(
      "paideuo_v2_execution_results",
      "execution = {:execution} && owner = {:owner} && program = {:programId}",
      "id",
      2,
      0,
      { execution: id.slice("v2-runtime:".length), owner, programId: session.programId },
    );
    if (rows.length !== 1) conflict();
    const receipt = rows[0];
    let desired;
    try {
      desired = normalize(componentExecutions, session.prescription);
    } catch (error) {
      throw new BadRequestError(error.message);
    }
    const current = normalizeForSnapshot(
      session.componentExecutions ?? [],
      session.prescription,
      false,
      Infinity,
    );
    const version = session.componentExecutionCorrectionCount;
    const currentRevision = session.componentExecutionRevision;
    if (revision !== currentRevision) {
      // Only an exact retry of the direct predecessor may return the current
      // head. Older operations cannot revert a later correction.
      const prior =
        version > 0
          ? db.findRecordsByFilter(
              table,
              "receipt = {:receipt} && version = {:version}",
              "id",
              2,
              0,
              { receipt: receipt.id, version },
            )
          : [];
      if (
        prior.length !== 1 ||
        prior[0].getString("previous_hash") !== revision ||
        !same(current, desired)
      )
        conflict("Component outcomes changed; refresh before editing.");
      result = state(session);
      return;
    }
    if (same(current, desired)) {
      result = state(session);
      return;
    }
    const payload = {
      kind: "v2_component_correction",
      ...anchor(receipt),
      version: version + 1,
      previousRevision: currentRevision,
      recordedAt: Date.now(),
      componentExecutions: desired,
    };
    if (serialize(payload).length > 1000000)
      throw new ApiError(413, "Component correction is too large.");
    const contentHash = hash(payload);
    db.save(
      new Record(db.findCollectionByNameOrId(table), {
        owner,
        program: session.programId,
        receipt: receipt.id,
        version: payload.version,
        previous_hash: currentRevision,
        content_hash: contentHash,
        payload,
      }),
    );
    result = state({
      ...session,
      componentExecutions: desired,
      componentExecutionRevision: contentHash,
      componentExecutionCorrectionCount: payload.version,
    });
  });
  return result;
};
module.exports = { readProgram, overlay, correct };
