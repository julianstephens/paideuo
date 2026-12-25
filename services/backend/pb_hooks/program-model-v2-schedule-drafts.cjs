/* oxlint-disable import/no-commonjs */
const { serialize } = require("./program-model-v2-domain.cjs");
const { validatePreviewInput } = require("./program-model-v2-successor-revision.cjs");
const nativeRead = require("./program-model-v2-native-read.cjs");
const lifecycle = require("./program-model-v2-lifecycle.cjs");
const table = "paideuo_v2_schedule_revision_drafts";
const pattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const hash = (value) => $security.sha256(serialize(value));

const owned = (db, programId, owner) => {
  const program = db.findRecordsByFilter(
    "paideuo_programs",
    "id = {:programId} && owner = {:owner}",
    "",
    1,
    0,
    { programId, owner },
  )[0];
  if (!program) throw new NotFoundError("Program not found.");
  return program;
};
const records = (db, programId, owner) => {
  const result = db.findRecordsByFilter(table, "program = {:programId}", "-created,-id", 0, 0, {
    programId,
  });
  if (result.some((record) => record.getString("owner") !== owner))
    throw new ApiError(409, "Schedule draft ownership requires reconciliation.");
  return result;
};
const current = (selection, status, input) =>
  !!selection &&
  !["completed", "archived"].includes(status) &&
  selection.authorityVersion === input.expectedPublicationVersion &&
  selection.basis.basisHash === input.expectedAuthorityBasis;
const view = (record, selection, status) => {
  const input = validatePreviewInput(JSON.parse(record.getString("draft")));
  if (hash(input) !== record.getString("request_hash"))
    throw new ApiError(409, "Schedule draft requires reconciliation.");
  return {
    draftId: record.id,
    operationId: record.getString("operation_id"),
    created: record.getString("created"),
    state: current(selection, status, input) ? "current" : "stale",
    ...input,
  };
};
const list = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  let result;
  event.app.runInTransaction((db) => {
    const program = owned(db, programId, owner);
    const drafts = records(db, programId, owner);
    if (!drafts.length) {
      result = [];
      return;
    }
    const selection = nativeRead.read(db, programId, owner);
    const status = lifecycle.status(db, program);
    result = drafts.map((record) => view(record, selection, status));
  });
  return event.json(200, result);
};
const save = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  const body = event.requestInfo().body;
  if (!body || typeof body.operationId !== "string" || !pattern.test(body.operationId))
    throw new BadRequestError("Invalid schedule draft operation ID.");
  const { operationId, ...input } = body;
  validatePreviewInput(input);
  const requestHash = hash(input);
  let result;
  event.app.runInTransaction((db) => {
    const program = owned(db, programId, owner);
    const prior = records(db, programId, owner).find(
      (record) => record.getString("operation_id") === operationId,
    );
    const selection = nativeRead.read(db, programId, owner);
    const status = lifecycle.status(db, program);
    if (prior) {
      if (prior.getString("request_hash") !== requestHash)
        throw new ApiError(409, "Schedule draft operation ID reused with different content.");
      result = view(prior, selection, status);
      return;
    }
    if (!current(selection, status, input))
      throw new ApiError(
        409,
        "Schedule draft authority changed. Start a new revision against the current publication.",
      );
    const record = new Record(db.findCollectionByNameOrId(table), {
      owner,
      program: programId,
      operation_id: operationId,
      request_hash: requestHash,
      draft: input,
    });
    db.save(record);
    result = view(record, selection, status);
  });
  return event.json(200, result);
};
module.exports = { list, save };
