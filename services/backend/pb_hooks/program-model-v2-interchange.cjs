/* oxlint-disable import/no-commonjs */
// Portable V2 draft graph interchange. This intentionally does not flatten
// variable-length cycles, independent tracks, or composed prescriptions to V1 weeks.
const { validateModelGraph, serialize } = require(__hooks + "/program-model-v2-domain.cjs");
const v2 = require(__hooks + "/program-model-v2.cjs");
const digest = (value) => $security.sha256(serialize(value));
const maxBytes = 2 * 1024 * 1024;
const keys = (value, allowed) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).every((key) => allowed.includes(key));
const validHash = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const normalize = (document, programId) => {
  if (
    !keys(document, ["schemaVersion", "kind", "sourceProgramKey", "model", "modelHash"]) ||
    document.schemaVersion !== 2 ||
    document.kind !== "v2_program_interchange" ||
    typeof document.sourceProgramKey !== "string" ||
    !document.sourceProgramKey.trim() ||
    !validHash(document.modelHash) ||
    !keys(document.model, Object.keys(document.model || {})) ||
    document.model.programKey !== document.sourceProgramKey
  )
    throw new BadRequestError("Invalid V2 program interchange envelope.");
  if (JSON.stringify(document).length > maxBytes)
    throw new ApiError(413, "V2 program interchange exceeds the 2 MB limit.");
  if (digest(document.model) !== document.modelHash)
    throw new BadRequestError("V2 program interchange content hash does not match.");
  const model = { ...document.model, programKey: programId };
  try {
    validateModelGraph(model);
  } catch (error) {
    throw new BadRequestError(error.message);
  }
  return model;
};
const exportDraft = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  let result;
  event.app.runInTransaction((tx) => {
    const source = require(__hooks + "/program-model-v2-revision-export.cjs").draftSource(
      tx,
      programId,
      owner,
    );
    for (const table of [
      "schedule_anchors",
      "availability",
      "composition_bindings",
      "compositions",
    ]) {
      if (
        tx.findRecordsByFilter(
          "paideuo_v2_" + table,
          "program = {:programId} && owner = {:owner}",
          "id",
          0,
          0,
          { programId, owner },
        ).length
      )
        throw new ApiError(409, "Configured V2 drafts require revision transfer.");
    }
    // Exporting the initial source graph is safe only while it still represents
    // the entire revision history. Never mislabel changed or published work.
    if (
      source.revisions.length !== 1 ||
      source.revisions[0].kind !== "structure_edit" ||
      !source.revisions[0].after_state?.sourceModel
    )
      throw new ApiError(409, "Only an unchanged initial V2 draft can be exported.");
    const model = source.revisions[0].after_state.sourceModel;
    if (model.programKey !== programId)
      throw new ApiError(409, "V2 draft source identity requires reconciliation.");
    try {
      validateModelGraph(model);
    } catch {
      throw new ApiError(409, "Stored V2 source graph cannot be safely exported.");
    }
    result = {
      schemaVersion: 2,
      kind: "v2_program_interchange",
      sourceProgramKey: programId,
      model,
      modelHash: digest(model),
    };
  });
  return event.json(200, result);
};
const importDraft = (event) => {
  const programId = event.request.pathValue("programId");
  const body = event.requestInfo().body;
  if (
    !keys(body, ["operationId", "document"]) ||
    typeof body.operationId !== "string" ||
    !body.operationId.trim()
  )
    throw new BadRequestError("A V2 interchange document and stable operationId are required.");
  const model = normalize(body.document, programId);
  // Delegate ownership, idempotency, draft-only editing, and transactional
  // persistence to the canonical V2 authoring entrypoint.
  return v2.draft({
    app: event.app,
    auth: event.auth,
    request: event.request,
    requestInfo: () => ({ body: { operationId: body.operationId, model } }),
    json: (status, value) => event.json(status, value),
  });
};
module.exports = { normalize, exportDraft, importDraft };
