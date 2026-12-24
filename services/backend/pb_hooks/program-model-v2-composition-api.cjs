/* oxlint-disable import/no-commonjs */
const { serialize } = require(__hooks + "/program-model-v2-domain.cjs");
const { composeProjectedWorkouts } = require(__hooks + "/program-model-v2-composition.cjs");
const { hydrateV2Graph } = require(__hooks + "/program-model-v2-hydrate.cjs");
const { projectSchedule } = require(__hooks + "/program-model-v2-projection.cjs");
const { active, publicAnchor } = require(__hooks + "/program-model-v2-anchor.cjs");
const find = (db, table, filter, params) =>
  db.findRecordsByFilter(table, filter, "created,id", 0, 0, params);
const programFor = (db, programId, owner) => {
  const [program] = find(db, "paideuo_programs", "id = {:programId} && owner = {:owner}", {
    programId,
    owner,
  });
  if (!program) throw new NotFoundError("Program not found.");
  return program;
};
const stored = (db, programId, owner) => {
  const [row] = find(
    db,
    "paideuo_v2_composition_bindings",
    "program = {:programId} && owner = {:owner}",
    { programId, owner },
  );
  return row;
};
const visible = (row) => ({
  programId: row.getString("program"),
  revision: row.getInt("revision"),
  bindings: JSON.parse(row.getString("bindings") || "[]"),
});
const read = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  programFor(event.app, programId, owner);
  const row = stored(event.app, programId, owner);
  if (!row) throw new NotFoundError("Composition bindings have not been configured.");
  return event.json(200, visible(row));
};
const save = (event, transact = (fn) => event.app.runInTransaction(fn)) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  const input = event.requestInfo().body;
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((k) => !["operationId", "expectedRevision", "bindings"].includes(k)) ||
    typeof input.operationId !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(input.operationId) ||
    !Number.isSafeInteger(input.expectedRevision) ||
    input.expectedRevision < 0 ||
    !Array.isArray(input.bindings)
  )
    throw new BadRequestError("Invalid composition revision request.");
  const allowed = [
    "contributionIdentity",
    "mode",
    "hostIdentity",
    "windowKey",
    "required",
    "order",
    "durationMinutes",
    "equipment",
  ];
  for (const binding of input.bindings) {
    if (
      !binding ||
      typeof binding !== "object" ||
      Array.isArray(binding) ||
      Object.keys(binding).some((k) => !allowed.includes(k))
    )
      throw new BadRequestError("Composition binding has unsupported fields.");
  }
  const hash = $security.sha256(serialize(input));
  let result,
    replayed = false;
  transact((tx) => {
    const program = programFor(tx, programId, owner);
    require("./program-model-v2-draft-authoring.cjs").assertCompatibility(tx, programId);
    if (!["draft", "active"].includes(program.getString("status")))
      throw new ApiError(409, "Program is not editable.");
    const receipts = find(
      tx,
      "paideuo_v2_revisions",
      "program = {:programId} && owner = {:owner}",
      { programId, owner },
    );
    const replay = receipts.find((r) => r.getString("operation_id") === input.operationId);
    if (replay) {
      if (
        replay.getString("kind") !== "composition_edit" ||
        replay.getString("request_hash") !== hash
      )
        throw new ApiError(409, "Operation ID reused with different content.");
      const state = JSON.parse(replay.getString("after_state") || "null");
      if (!state?.result) throw new ApiError(409, "Composition receipt is incomplete.");
      result = state.result;
      replayed = true;
      return;
    }
    const anchor = active(tx, programId, owner);
    if (!anchor) throw new ApiError(409, "An authoritative V2 anchor is required.");
    const source = require(__hooks + "/program-model-v2.cjs").snapshot(tx, programId, owner);
    if (!source.revisions.some((r) => r.kind === "structure_edit"))
      throw new ApiError(409, "A versioned V2 draft is required.");
    if (
      source.contributions.some((c) => c.state !== "draft") ||
      source.compositions.length ||
      source.compositionMembers.length
    )
      throw new ApiError(409, "Published or composed work requires an impact review.");
    if (
      find(tx, "paideuo_v2_execution_staging", "program = {:programId} && owner = {:owner}", {
        programId,
        owner,
      }).length
    )
      throw new ApiError(409, "Staged execution identities require impact review.");
    const prior = stored(tx, programId, owner);
    if ((prior?.getInt("revision") ?? 0) !== input.expectedRevision)
      throw new ApiError(409, "Composition revision is stale.");
    const anchored = publicAnchor(anchor);
    const model = hydrateV2Graph(source, programId);
    const projection = projectSchedule({
      program: { ...anchored, key: programId },
      model,
    });
    const availabilityRows = find(
      tx,
      "paideuo_v2_availability",
      "program = {:programId} && owner = {:owner}",
      { programId, owner },
    );
    const availability =
      availabilityRows.length === 1
        ? JSON.parse(availabilityRows[0].getString("spec") || "null")
        : null;
    let assessment;
    try {
      assessment = composeProjectedWorkouts({
        contributions: projection.prescriptionContributions,
        bindings: input.bindings,
        availability,
        protectedDates: projection.relativeDayBindings
          .filter((b) => b.protectedRest === true)
          .map((b) => b.date),
      });
    } catch (error) {
      throw new BadRequestError(error.message);
    }
    if (assessment.conflicts.length)
      throw new ApiError(409, "Composition bindings conflict with authoritative schedule.");
    // Unknown assignments are draftable but cannot be published.
    const next = input.expectedRevision + 1;
    const row =
      prior ??
      new Record(tx.findCollectionByNameOrId("paideuo_v2_composition_bindings"), {
        owner,
        program: programId,
      });
    const before = prior ? visible(prior) : { programId, revision: 0, bindings: [] };
    row.set("bindings", input.bindings);
    row.set("revision", next);
    tx.save(row);
    result = {
      ...visible(row),
      assessment: {
        ready: assessment.ready,
        conflicts: assessment.conflicts,
        unknown: assessment.unknown,
        warnings: assessment.warnings,
      },
      publishEnabled: false,
    };
    tx.save(
      new Record(tx.findCollectionByNameOrId("paideuo_v2_revisions"), {
        owner,
        program: programId,
        operation_id: input.operationId,
        request_hash: hash,
        kind: "composition_edit",
        reason: "Draft composition binding revision",
        before_state: before,
        after_state: { result },
        affected_ids: input.bindings.map((b) => b.contributionIdentity),
      }),
    );
  });
  return event.json(replayed ? 200 : 201, { ...result, replayed });
};
module.exports = { read, save, stored, visible };

