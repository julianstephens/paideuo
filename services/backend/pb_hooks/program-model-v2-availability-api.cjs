/* oxlint-disable import/no-commonjs */
const { serialize } = require(__hooks + "/program-model-v2-domain.cjs");
const { validateAvailability } = require(__hooks + "/program-model-v2-availability.cjs");
const find = (db, table, filter, params) =>
  db.findRecordsByFilter(table, filter, "id", 0, 0, params);
const own = (db, programId, owner) => {
  const [program] = find(db, "paideuo_programs", "id = {:programId} && owner = {:owner}", {
    programId,
    owner,
  });
  if (!program) throw new NotFoundError("Program not found.");
  return program;
};
const stored = (db, programId, owner) => {
  const [record] = find(
    db,
    "paideuo_v2_availability",
    "program = {:programId} && owner = {:owner}",
    { programId, owner },
  );
  return record;
};
const visible = (record) => ({
  programId: record.getString("program"),
  revision: record.getInt("revision"),
  spec: JSON.parse(record.getString("spec") || "null"),
});
const read = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  own(event.app, programId, owner);
  const record = stored(event.app, programId, owner);
  if (!record) throw new NotFoundError("Program availability has not been configured.");
  return event.json(200, visible(record));
};
const save = (event, transact = (fn) => event.app.runInTransaction(fn)) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  const input = event.requestInfo().body;
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((k) => !["operationId", "expectedRevision", "spec"].includes(k)) ||
    typeof input.operationId !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(input.operationId) ||
    !Number.isSafeInteger(input.expectedRevision) ||
    input.expectedRevision < 0
  )
    throw new BadRequestError("Invalid availability revision request.");
  try {
    validateAvailability(input.spec);
  } catch (error) {
    throw new BadRequestError(error.message);
  }
  const hash = $security.sha256(serialize(input));
  let result,
    replayed = false;
  transact((tx) => {
    const program = own(tx, programId, owner);
    require("./program-model-v2-draft-authoring.cjs").assertCompatibility(tx, programId);
    if (!["draft", "active"].includes(program.getString("status")))
      throw new ApiError(409, "Program is not editable.");
    const [anchor] = find(
      tx,
      "paideuo_v2_schedule_anchors",
      "program = {:programId} && owner = {:owner}",
      { programId, owner },
    );
    if (!anchor || input.spec.timezone !== anchor.getString("timezone"))
      throw new ApiError(409, "Availability timezone must match the authoritative V2 anchor.");
    const [source] = find(
      tx,
      "paideuo_v2_revisions",
      "program = {:programId} && owner = {:owner} && kind = 'structure_edit'",
      { programId, owner },
    );
    if (!source) throw new ApiError(409, "A versioned V2 draft is required.");
    // Publication-aware availability revisions require impact previews and
    // host/capacity integration. Do not silently change their constraints.
    const contributions = find(
      tx,
      "paideuo_v2_contributions",
      "program = {:programId} && owner = {:owner}",
      { programId, owner },
    );
    const compositions = find(
      tx,
      "paideuo_v2_compositions",
      "program = {:programId} && owner = {:owner}",
      { programId, owner },
    );
    if (contributions.some((c) => c.getString("state") !== "draft") || compositions.length)
      throw new ApiError(409, "Published or composed availability changes require impact preview.");
    // Changing a window or its resources can invalidate explicit host
    // assignments. Require a future impact preview before such edits.
    const bindingRows = find(
      tx,
      "paideuo_v2_composition_bindings",
      "program = {:programId} && owner = {:owner}",
      { programId, owner },
    );
    if (bindingRows.some((r) => JSON.parse(r.getString("bindings") || "[]").length))
      throw new ApiError(409, "Composition-bound availability requires impact review.");
    const prior = stored(tx, programId, owner);
    if (prior && prior.getString("operation_id") === input.operationId) {
      if (prior.getString("request_hash") !== hash)
        throw new ApiError(409, "Operation ID reused with different availability.");
      result = visible(prior);
      replayed = true;
      return;
    }
    if ((prior?.getInt("revision") ?? 0) !== input.expectedRevision)
      throw new ApiError(409, "Availability revision is stale.");
    const next = input.expectedRevision + 1;
    const row =
      prior ??
      new Record(tx.findCollectionByNameOrId("paideuo_v2_availability"), {
        owner,
        program: programId,
      });
    row.set("spec", input.spec);
    row.set("revision", next);
    row.set("operation_id", input.operationId);
    row.set("request_hash", hash);
    tx.save(row);
    result = visible(row);
  });
  return event.json(replayed ? 200 : 201, { ...result, replayed });
};
module.exports = { read, save, visible };

