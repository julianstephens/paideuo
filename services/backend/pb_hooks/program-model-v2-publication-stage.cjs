/* oxlint-disable import/no-commonjs */
const { serialize } = require(__hooks + "/program-model-v2-domain.cjs");
const { assessPreview, snapshot } = require(__hooks + "/program-model-v2.cjs");
const rows = (db, table, filter, params) =>
  db.findRecordsByFilter(table, filter, "created,id", 0, 0, params);

// This is a draft-only staging transaction. No V1 scheduled session,
// published composition, or execution evidence is created or changed.
const stageDraft = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  const input = event.requestInfo().body;
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((k) => !["operationId", "revisionHash"].includes(k)) ||
    typeof input.operationId !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(input.operationId) ||
    typeof input.revisionHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(input.revisionHash)
  )
    throw new BadRequestError("Invalid V2 staging request.");
  const hash = $security.sha256(serialize(input));
  let result,
    replayed = false;
  event.app.runInTransaction((tx) => {
    const [program] = rows(tx, "paideuo_programs", "id = {:programId} && owner = {:owner}", {
      programId,
      owner,
    });
    if (!program) throw new NotFoundError("Program not found.");
    require("./program-model-v2-draft-authoring.cjs").assertCompatibility(tx, programId);
    const revisions = rows(
      tx,
      "paideuo_v2_revisions",
      "program = {:programId} && owner = {:owner}",
      { programId, owner },
    );
    const prior = revisions.find((r) => r.getString("operation_id") === input.operationId);
    if (prior) {
      if (prior.getString("kind") !== "stage" || prior.getString("request_hash") !== hash)
        throw new ApiError(409, "Operation ID reused with different content.");
      const after = JSON.parse(prior.getString("after_state") || "null");
      if (!after?.result || !Array.isArray(after.result.stagingIds))
        throw new ApiError(409, "Staging receipt is incomplete.");
      result = after.result;
      replayed = true;
      return;
    }
    const source = snapshot(tx, programId, owner);
    if (
      source.contributions.some((c) => c.state !== "draft") ||
      source.compositions.length ||
      source.compositionMembers.length
    )
      throw new ApiError(409, "Only unhosted draft prescriptions may be staged.");
    // Read the same server-owned fingerprint as the authenticated preview,
    // INSIDE the transaction. Never trust caller-provided candidates, IDs,
    // durations, capacity or history.
    const evaluated = assessPreview(tx, programId, owner, {});
    if (
      !evaluated.publication.ready ||
      evaluated.revisionHash !== input.revisionHash ||
      !evaluated.authoritativeAnchor ||
      !evaluated.publication.candidates.length
    )
      throw new ApiError(409, "Publication preflight is stale or not ready.");
    result = writeStage(tx, programId, owner, input, evaluated);
  });
  return event.json(replayed ? 200 : 201, { ...result, replayed });
};
// Shared staging writer. Call only with a verified server-owned preflight inside a transaction.
const writeStage = (tx, programId, owner, input, evaluated, phasePublication) => {
  const hash = $security.sha256(serialize(input));
  const stagingIds = [];
  const keys = new Set();
  for (const candidate of evaluated.publication.candidates) {
    if (keys.has(candidate.logicalKey))
      throw new ApiError(409, "Duplicate logical execution identity.");
    keys.add(candidate.logicalKey);
    const row = new Record(tx.findCollectionByNameOrId("paideuo_v2_execution_staging"), {
      owner,
      program: programId,
      logical_key: candidate.logicalKey,
      host_identity: candidate.hostIdentity,
      planned_local_date: candidate.plannedLocalDate,
      timezone: candidate.timezone,
      preflight_hash: input.revisionHash,
      member_snapshots: candidate.members,
      state: "staged",
      revision: 1,
      operation_id: input.operationId,
    });
    tx.save(row);
    stagingIds.push(row.id);
  }
  const result = {
    status: "staged",
    operationId: input.operationId,
    revisionHash: input.revisionHash,
    stagingIds,
    stagedCount: stagingIds.length,
    published: false,
  };
  tx.save(
    new Record(tx.findCollectionByNameOrId("paideuo_v2_revisions"), {
      owner,
      program: programId,
      operation_id: input.operationId,
      request_hash: hash,
      kind: "stage",
      reason: "Draft V2 execution staging",
      before_state: { stageCount: 0, revisionHash: input.revisionHash },
      after_state: {
        result,
        candidates: evaluated.publication.candidates,
        ...(phasePublication ? { phasePublication } : {}),
      },
      affected_ids: stagingIds,
    }),
  );
  return result;
};
module.exports = { stageDraft, writeStage };

