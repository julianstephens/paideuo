/* oxlint-disable import/no-commonjs */
// Reuse the verified authored graph, not the executable publication. The
// ordinary native genesis and canonical draft transaction remain authoritative.
const lifecycle = require("./program-model-v2-lifecycle.cjs");
const native = require("./program-model-v2-native-read.cjs");
const structural = require("./program-model-v2-structural-revision.cjs");
const draft = require("./program-model-v2-draft-authoring.cjs");
const creation = require("./program-model-v2-native-create.cjs");
const { serialize } = require("./program-model-v2-domain.cjs");
const hash = (value) => $security.sha256(serialize(value));
const conflict = (message) => {
  throw new ApiError(409, message);
};
const rows = (db, table, filter, params) =>
  db.findRecordsByFilter(table, filter, "id", 0, 0, params);
const source = (db, programId, owner) => {
  const program = lifecycle.owned(db, programId, owner);
  const selected = native.read(db, programId, owner) ?? draft.selection(db, programId, owner);
  const structure = structural.baseline(db, programId, owner, selected);
  const { name, objective } = lifecycle.metadata(db, program);
  const model = structure.model;
  const definitions = new Map(model.cycles.map((c) => [c.key, c]));
  return {
    structure,
    preview: {
      programId,
      name,
      objective,
      publicationVersion: selected.authorityVersion,
      basisHash: hash({ authority: selected.basis.basisHash, structure, name, objective }),
      timezone: structure.anchor.timezone,
      startLocalDate: structure.anchor.startLocalDate,
      endLocalDate: structure.anchor.endLocalDate,
      microcycles: model.instances.filter((i) => definitions.get(i.cycleKey)?.kind === "micro")
        .length,
    },
  };
};
const preview = (event) => {
  let result;
  event.app.runInTransaction((db) => {
    result = source(db, event.request.pathValue("programId"), event.auth.id).preview;
  });
  return event.json(200, result);
};
// Run the existing handlers in the *same* transaction, not independent
// commits. A failed reference check or graph replay rolls back even genesis.
const invoke = (db, owner, programId, handler, body) =>
  handler({
    app: { runInTransaction: (fn) => fn(db) },
    auth: { id: owner },
    request: { pathValue: () => programId },
    requestInfo: () => ({ body }),
    json: (_status, result) => result,
  });
const reuse = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  const body = event.requestInfo().body;
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new BadRequestError("Supply a program reuse request.");
  const { expectedBasisHash, ...details } = body;
  if (!/^[a-f0-9]{64}$/.test(expectedBasisHash ?? ""))
    throw new BadRequestError("Review the current source program before reusing it.");
  const input = creation.normalizeDetails(details);
  const requestHash = hash({ programId, expectedBasisHash, input });
  let result,
    replayed = false;
  event.app.runInTransaction((db) => {
    lifecycle.owned(db, programId, owner);
    const anchors = rows(
      db,
      "paideuo_v2_schedule_anchors",
      "owner = {:owner} && operation_id = {:operationId}",
      { owner, operationId: "native-create:" + input.operationId },
    );
    if (anchors.length) {
      if (anchors.length !== 1) conflict("Reuse operation requires reconciliation.");
      const id = anchors[0].getString("program");
      lifecycle.owned(db, id, owner);
      const receipts = rows(
        db,
        "paideuo_v2_revisions",
        "program = {:programId} && owner = {:owner} && operation_id = {:operationId}",
        { programId: id, owner, operationId: "native-draft:" + input.operationId },
      );
      if (receipts.length !== 1) conflict("Reuse operation requires reconciliation.");
      const receipt = JSON.parse(receipts[0].getString("after_state"));
      if (receipt.nativeReuseHash !== requestHash || receipt.reusedFrom !== programId)
        conflict("Reuse operation identity was reused.");
      result = { id, sourceProgramId: programId };
      replayed = true;
      return;
    }
    const current = source(db, programId, owner);
    if (current.preview.basisHash !== expectedBasisHash)
      conflict("The source program has changed. Review it again.");
    const model = JSON.parse(serialize(current.structure.model));
    // Goal bindings refer to specific dated athlete goals, not reusable intent.
    // Day-relative policies, placements and immutable prescription references
    // are reusable; no dated availability, execution, reviews or season links.
    if (model.planning) model.planning.goalBindings = [];
    const created = invoke(db, owner, null, creation.create, {
      ...input,
      microcycleDays: 1,
      repeatCount: 1,
    });
    const id = created.id;
    model.programKey = id;
    model.timezone = input.timezone;
    model.contributions = [];
    const baseline = draft.selection(db, id, owner);
    const normalized = structural.normalize(model, baseline.structure, input.startLocalDate);
    require("./program-model-v2-athlete-planning.cjs").assertReferences(
      db,
      owner,
      normalized.model,
    );
    draft.assertReferences(db, owner, normalized.model);
    const original = structural.normalize(
      baseline.structure.model,
      baseline.structure,
      input.startLocalDate,
    );
    if (serialize(normalized) !== serialize(original)) {
      const saved = invoke(db, owner, id, structural.save, {
        operationId: "reuse-draft:" + input.operationId,
        expectedPublicationVersion: 0,
        expectedAuthorityBasis: baseline.basis.basisHash,
        effectiveLocalDate: input.startLocalDate,
        model,
      });
      const review = invoke(db, owner, id, structural.preview, { draftId: saved.draftId });
      invoke(db, owner, id, structural.commit, {
        draftId: saved.draftId,
        operationId: "reuse-commit:" + input.operationId,
        previewId: review.previewId,
        previewHash: review.previewHash,
      });
    }
    const receipt = rows(
      db,
      "paideuo_v2_revisions",
      "program = {:programId} && owner = {:owner} && operation_id = {:operationId}",
      { programId: id, owner, operationId: "native-draft:" + input.operationId },
    )[0];
    receipt.set("after_state", {
      ...JSON.parse(receipt.getString("after_state")),
      nativeReuseHash: requestHash,
      reusedFrom: programId,
    });
    db.save(receipt);
    // Replay the selected draft after marking provenance. Nothing was published.
    draft.selection(db, id, owner);
    result = { id, sourceProgramId: programId };
  });
  return event.json(replayed ? 200 : 201, { ...result, replayed });
};
module.exports = { preview, reuse };
