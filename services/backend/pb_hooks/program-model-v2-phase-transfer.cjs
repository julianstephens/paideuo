/* oxlint-disable import/no-commonjs */
// Phase ledgers have their own sequence and state hashes. Re-author each
// command through the canonical draft APIs instead of copying source row IDs.
const { serialize } = require("./program-model-v2-domain.cjs");
const phase = require("./program-model-v2-phase-plan.cjs");
const { normalizeDetails } = require("./program-model-v2-native-create.cjs");
const hash = (value) => $security.sha256(serialize(value));
const strict = (value, keys) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join(",") === keys.slice().sort().join(",");
const uuid = (seed) => {
  const h = hash(seed);
  return (
    h.slice(0, 8) +
    "-" +
    h.slice(8, 12) +
    "-4" +
    h.slice(13, 16) +
    "-8" +
    h.slice(17, 20) +
    "-" +
    h.slice(20, 32)
  );
};
const kinds = { native_phase_append: "phase-append:", native_phase_pattern: "phase-pattern:" };
const validate = (document, model) => {
  const invalid = () => {
    throw new BadRequestError("Invalid portable phase ledger.");
  };
  if (
    !strict(document, ["details", "edits"]) ||
    !Array.isArray(document.edits) ||
    !strict(document.details, ["name", "objective", "startLocalDate", "timezone", "operationId"])
  )
    invalid();
  const details = normalizeDetails(document.details);
  if (serialize(details) !== serialize(document.details) || details.timezone !== model.timezone)
    invalid();
  const seen = new Set();
  for (const edit of document.edits) {
    if (
      !strict(edit, ["kind", "operationId", "requestHash", "command"]) ||
      !Object.prototype.hasOwnProperty.call(kinds, edit.kind) ||
      typeof edit.operationId !== "string" ||
      !edit.operationId.startsWith(kinds[edit.kind]) ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(
        edit.operationId.slice(kinds[edit.kind].length),
      ) ||
      seen.has(edit.operationId) ||
      !/^[a-f0-9]{64}$/.test(edit.requestHash) ||
      !edit.command ||
      typeof edit.command !== "object" ||
      Array.isArray(edit.command)
    )
      invalid();
    seen.add(edit.operationId);
  }
};
const exportPhase = (db, programId, owner) => {
  const audited = phase.owned(db, programId, owner);
  return {
    model: audited.model,
    phasePlan: {
      details: audited.details,
      edits: audited.receipts.map((r) => ({
        kind: r.after_state.kind,
        operationId: r.operation_id,
        requestHash: r.request_hash,
        command: r.after_state.command,
      })),
    },
  };
};
const importPhase = (db, program, owner, operationId, transfer, requestHash) => {
  const programId = program.id;
  if (program.getString("status") !== "draft")
    throw new ApiError(409, "Native phase transfers require an empty draft target.");
  const source = transfer.phasePlan;
  // Keep the chosen destination's name. Copy the training objective and dates,
  // but give the new ledger fresh operation identities scoped to this target.
  const details = normalizeDetails({
    ...source.details,
    name: program.getString("name"),
    operationId: uuid([programId, operationId, "details"]),
  });
  program.set("objective", details.objective);
  db.save(program);
  const first = new Record(db.findCollectionByNameOrId("paideuo_v2_revisions"), {
    owner,
    program: programId,
    kind: "structure_edit",
    operation_id: "phase-details:" + details.operationId,
    request_hash: hash(details),
    before_state: { empty: true },
    after_state: { kind: "native_phase_details", details },
    affected_ids: [programId],
    reason: "Import program details",
  });
  db.save(first);
  const invoke = (method, body) =>
    phase[method](
      {
        auth: { id: owner },
        request: { pathValue: () => programId },
        requestInfo: () => ({ body }),
        json: (_status, data) => data,
      },
      (fn) => fn(db),
    );
  phase.owned(db, programId, owner);
  for (const [index, edit] of source.edits.entries()) {
    const append = edit.kind === "native_phase_append";
    const preview = invoke(append ? "preview" : "previewPattern", edit.command);
    const targetOperation =
      kinds[edit.kind] + uuid([programId, operationId, index, edit.operationId]);
    invoke(append ? "confirm" : "confirmPattern", {
      ...edit.command,
      operationId: targetOperation,
      previewHash: preview.previewHash,
    });
    const [receipt] = db.findRecordsByFilter(
      "paideuo_v2_revisions",
      "program = {:programId} && owner = {:owner} && operation_id = {:operationId}",
      "id",
      0,
      0,
      { programId, owner, operationId: targetOperation },
    );
    receipt.set("after_state", {
      ...JSON.parse(receipt.getString("after_state")),
      sourceProvenance: {
        sourceProgramKey: transfer.sourceProgramKey,
        operationId: edit.operationId,
        requestHash: edit.requestHash,
      },
    });
    db.save(receipt);
  }
  const audited = phase.owned(db, programId, owner);
  if (serialize(audited.model) !== serialize(transfer.model))
    throw new ApiError(409, "Replayed phase ledger differs from the transferred graph.");
  const result = {
    programId,
    revisionCount: audited.state.revision,
    importedContributionCount: 0,
    transferHash: transfer.transferHash,
    executionEnabled: false,
    completionEnabled: false,
    offlineSyncAuthority: "unverified",
    replayed: false,
  };
  first.set("after_state", {
    kind: "native_phase_details",
    details,
    transfer: { operationId, requestHash, result, sourceProgramKey: transfer.sourceProgramKey },
  });
  db.save(first);
  return result;
};
module.exports = { validate, exportPhase, importPhase };
