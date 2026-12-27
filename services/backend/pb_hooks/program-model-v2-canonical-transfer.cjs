/* oxlint-disable import/no-commonjs */
// Portable authoring only. Never transfer publication authority, execution
// identities, occurrence edits, device receipts, or athlete evidence.
const { serialize } = require("./program-model-v2-domain.cjs");
const draft = require("./program-model-v2-draft-authoring.cjs");
const structural = require("./program-model-v2-structural-revision.cjs");
const lifecycle = require("./program-model-v2-lifecycle.cjs");
const planning = require("./program-model-v2-athlete-planning.cjs");
const library = require("./program-model-v2-planning-library.cjs");
const creation = require("./program-model-v2-native-create.cjs");
const { schemas, validProjection } = require("./program-model-v2-consumer-contract.cjs");
const hash = (v) => $security.sha256(serialize(v));
const same = (a, b) => serialize(a) === serialize(b);
const copy = (v) => JSON.parse(serialize(v));
const bad = (message) => {
  throw new BadRequestError(message);
};
const conflict = (message) => {
  throw new ApiError(409, message);
};
const fields = library.fields;
const kind = "v2_canonical_draft_transfer";
const groups = ["exercises", "sessionPrescriptions", "trainingGoals", "recoveryProtocols"];
const exerciseId = (v) => typeof v === "string" && /^[a-z0-9]{15}$/.test(v);
const identity = (v) => serialize(v);
const known = (value, keys) => fields(value, [], keys.split(" "));
const optionalInt = (value, min = 0) =>
  value === undefined || (Number.isSafeInteger(value) && value >= min);
const optionalText = (value) => value === undefined || typeof value === "string";
const unsupported = () =>
  bad(
    "The canonical transfer contains unsupported content. Recovery assignments, occurrence changes and non-fixed scheduling are not portable in version 1.",
  );
const rows = (db, owner, operationId) =>
  db.findRecordsByFilter(
    "paideuo_v2_revisions",
    "owner = {:owner} && operation_id = {:operationId}",
    "id",
    0,
    0,
    { owner, operationId },
  );
// The execution contract permits additive fields for readers. Portability is
// stricter: never pass through unknown data that may contain private IDs.
const knownSnapshotFields = (value, schema) => {
  if (schema.$ref) return knownSnapshotFields(value, schemas[schema.$ref.split("/").pop()]);
  if (schema.anyOf) return schema.anyOf.some((s) => knownSnapshotFields(value, s));
  if (value === null) return [].concat(schema.type).includes("null");
  if (Array.isArray(value))
    return schema.type === "array" && value.every((v) => knownSnapshotFields(v, schema.items));
  if (typeof value === "object")
    return (
      schema.type === "object" &&
      !!schema.properties &&
      Object.entries(value).every(
        ([k, v]) =>
          Object.hasOwn(schema.properties, k) && knownSnapshotFields(v, schema.properties[k]),
      )
    );
  return schema.type !== "object" && schema.type !== "array" && schema.type !== "null";
};
const snapshots = (model) => [
  ...model.tracks.flatMap((t) => (t.prescriptionRules ?? []).map((r) => r.snapshot)),
  ...model.relativeDays.flatMap((d) =>
    (d.prescriptions ?? []).filter((a) => !a.binding).map((a) => a.prescription),
  ),
];
// Run after structural validation, which establishes shapes, hierarchy and
// supported fixed-day scheduling. Explicitly reject content not covered by the
// V1 dependency walker instead of silently stripping or rewriting it.
const assertPortable = (model) => {
  for (const c of model.cycles)
    if (
      !known(
        c,
        "key kind durationDays position startOffsetDays parentKey boundaryPolicy boundaryOptions schedulingPolicy objectives revision",
      ) ||
      (c.objectives ?? []).some((o) => typeof o !== "string") ||
      !optionalInt(c.position) ||
      !optionalInt(c.revision, 1) ||
      Object.keys(c.boundaryOptions ?? {}).length ||
      (c.schedulingPolicy ?? "fixed") !== "fixed"
    )
      unsupported();
  for (const i of model.instances)
    if (
      !known(
        i,
        "key cycleKey parentKey ordinal startRelativeDay endRelativeDayExclusive definitionRevision",
      ) ||
      !optionalInt(i.definitionRevision, 1)
    )
      unsupported();
  for (const d of model.relativeDays)
    if (
      !known(d, "cycleKey dayIndex kind protectedRest recoveryAssignment prescriptions") ||
      d.recoveryAssignment != null ||
      (d.protectedRest !== undefined && typeof d.protectedRest !== "boolean") ||
      (d.prescriptions ?? []).some((a) => a.type !== "workout")
    )
      unsupported();
  for (const t of model.tracks) {
    if (
      !known(
        t,
        "key name priority scopeCycleKey temporalBasis range recurrence prescriptionRules schedulingPolicy constraints compositionRule exceptions revision",
      ) ||
      !optionalText(t.name) ||
      !optionalInt(t.revision, 1) ||
      (t.range && !known(t.range, "mode")) ||
      !known(t.recurrence, "kind dayIndices") ||
      (t.exceptions ?? []).some((e) => !known(e, "kind date")) ||
      (t.prescriptionRules ?? []).some(
        (r) => !known(r, "key version when snapshot schedulingPolicy constraints dependencies"),
      )
    )
      unsupported();
  }
  for (const p of snapshots(model))
    if (
      !validProjection({ prescription: p, completion: null, componentResults: [] }) ||
      !knownSnapshotFields(p, schemas.PrescriptionSnapshot) ||
      p.components.some((c) => c.exerciseId !== undefined && !exerciseId(c.exerciseId))
    )
      unsupported();
};
const visitReferences = (model, visit) => {
  for (const p of snapshots(model))
    for (const c of p.components)
      if (c.exerciseId !== undefined) c.exerciseId = visit("exercises", c.exerciseId);
  const p = planning.data(model);
  for (const l of p.prescriptionLinks)
    l.prescription = visit("sessionPrescriptions", l.prescription);
  for (const g of p.goalBindings) g.goal = visit("trainingGoals", g.goal);
  for (const d of p.dayPolicies)
    if (d.recoveryProtocol) d.recoveryProtocol = visit("recoveryProtocols", d.recoveryProtocol);
};
const manifest = (model) => {
  const found = Object.fromEntries(groups.map((g) => [g, new Map()]));
  visitReferences(model, (g, v) => {
    found[g].set(identity(v), v);
    return v;
  });
  return Object.fromEntries(
    groups.map((g) => [
      g,
      [...found[g]].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map((pair) => pair[1]),
    ]),
  );
};
const validateGraph = (model, anchor) => {
  const normalized = structural.normalize(
    model,
    { model, anchor: { ...anchor, revision: 0 } },
    anchor.startLocalDate,
  );
  assertPortable(model);
  // The only derived fields are local definition revisions and recurrence
  // omissions. Reject non-derived exceptions rather than losing an edit.
  if (
    normalized.anchor.endLocalDate !== anchor.endLocalDate ||
    model.tracks.some((t, i) => !same(t.exceptions ?? [], normalized.model.tracks[i].exceptions))
  )
    unsupported();
};
const validateDocument = (document) => {
  if (
    !fields(document, [
      "schemaVersion",
      "kind",
      "metadata",
      "anchor",
      "model",
      "references",
      "transferHash",
    ]) ||
    document.schemaVersion !== 1 ||
    document.kind !== kind ||
    !fields(document.metadata, ["name", "objective", "description"]) ||
    typeof document.metadata.name !== "string" ||
    !document.metadata.name.trim() ||
    document.metadata.name.length > 200 ||
    ["objective", "description"].some(
      (k) => typeof document.metadata[k] !== "string" || document.metadata[k].length > 10000,
    ) ||
    !fields(document.anchor, ["startLocalDate", "endLocalDate", "timezone"]) ||
    !exerciseId(document.model?.programKey) ||
    document.model.timezone !== document.anchor.timezone ||
    typeof document.anchor.startLocalDate !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(document.anchor.startLocalDate) ||
    !Number.isFinite(Date.parse(document.anchor.startLocalDate + "T00:00:00Z")) ||
    new Date(document.anchor.startLocalDate + "T00:00:00Z").toISOString().slice(0, 10) !==
      document.anchor.startLocalDate ||
    !fields(document.references, groups) ||
    typeof document.transferHash !== "string"
  )
    bad("Invalid canonical draft transfer document.");
  const { transferHash, ...payload } = document;
  if (JSON.stringify(payload).length > 1800000)
    throw new ApiError(413, "Canonical transfer exceeds size limit.");
  if (hash(payload) !== transferHash) bad("Canonical draft transfer hash differs.");
  validateGraph(document.model, document.anchor);
  if (!same(manifest(document.model), document.references))
    bad("Canonical transfer reference manifest differs from its graph.");
};
const exportTransfer = (event) => {
  const owner = event.auth.id,
    programId = event.request.pathValue("programId");
  let document;
  event.app.runInTransaction((db) => {
    const program = lifecycle.owned(db, programId, owner);
    if (lifecycle.status(db, program) !== "draft")
      conflict("Only an unpublished native draft is portable.");
    const current = draft.selection(db, programId, owner);
    const { model, anchor } = current.structure;
    const payload = {
      schemaVersion: 1,
      kind,
      metadata: lifecycle.metadata(db, program),
      anchor: {
        startLocalDate: anchor.startLocalDate,
        endLocalDate: anchor.endLocalDate,
        timezone: anchor.timezone,
      },
      model: copy(model),
      references: null,
    };
    validateGraph(payload.model, payload.anchor);
    planning.assertReferences(db, owner, model);
    draft.assertReferences(db, owner, model);
    payload.references = manifest(payload.model);
    document = { ...payload, transferHash: hash(payload) };
    validateDocument(document);
  });
  return event.json(200, document);
};
const remap = (document, mappings) => {
  if (!fields(mappings, groups))
    bad("Supply explicit mappings for every reference group, including empty groups.");
  const maps = {};
  for (const g of groups) {
    const valid = g === "exercises" ? exerciseId : library.ref;
    if (
      !Array.isArray(mappings[g]) ||
      mappings[g].length !== document.references[g].length ||
      mappings[g].some(
        (m) => !fields(m, ["source", "target"]) || !valid(m.source) || !valid(m.target),
      )
    )
      bad("Supply exactly one mapping per private reference.");
    maps[g] = new Map(mappings[g].map((m) => [identity(m.source), m.target]));
    if (
      maps[g].size !== mappings[g].length ||
      document.references[g].some((v) => !maps[g].has(identity(v)))
    )
      bad("Reference mappings are missing, duplicated or unused.");
  }
  const model = copy(document.model);
  visitReferences(model, (g, v) => maps[g].get(identity(v)));
  return model;
};
const invoke = (db, owner, programId, handler, body) =>
  handler({
    app: { runInTransaction: (fn) => fn(db) },
    auth: { id: owner },
    request: { pathValue: () => programId },
    requestInfo: () => ({ body }),
    json: (_status, result) => result,
  });
const importTransfer = (event) => {
  const owner = event.auth.id,
    input = event.requestInfo().body;
  if (!fields(input, ["name", "operationId", "document", "mappings"]))
    bad("Invalid canonical draft import request.");
  const { document, mappings } = input;
  if (JSON.stringify(input).length > 3600000)
    throw new ApiError(413, "Canonical import exceeds size limit.");
  validateDocument(document);
  const details = creation.normalizeDetails({
    name: input.name,
    objective: document.metadata.objective,
    startLocalDate: document.anchor.startLocalDate,
    timezone: document.anchor.timezone,
    operationId: input.operationId,
  });
  const model = remap(document, mappings);
  const requestHash = hash({ details, transferHash: document.transferHash, mappings });
  const operationId = "phase-details:" + details.operationId;
  let result,
    replayed = false;
  event.app.runInTransaction((db) => {
    const prior = rows(db, owner, operationId);
    if (prior.length) {
      if (prior.length !== 1) conflict("Canonical import requires reconciliation.");
      const after = JSON.parse(prior[0].getString("after_state") || "null");
      const programId = prior[0].getString("program");
      if (
        after?.kind !== "native_phase_details" ||
        after.canonicalTransferHash !== requestHash ||
        prior[0].getString("request_hash") !== hash(details)
      )
        conflict("Canonical import operation identity was reused.");
      lifecycle.owned(db, programId, owner);
      result = { programId, transferHash: document.transferHash };
      replayed = true;
      return;
    }
    // Resolve only destination-owned exact versions. Source IDs are data, not
    // lookup authority. Both bound and unassigned session snapshots must match
    // the destination pins after exercise remapping.
    planning.assertReferences(db, owner, model);
    draft.assertReferences(db, owner, model);
    const created = invoke(
      db,
      owner,
      null,
      require("./program-model-v2-phase-plan.cjs").create,
      details,
    );
    const programId = created.id;
    if (created.replayed) conflict("Canonical import operation identity was reused.");
    model.programKey = programId;
    const baseline = draft.selection(db, programId, owner);
    const normalized = structural.normalize(model, baseline.structure, details.startLocalDate);
    const original = structural.normalize(
      baseline.structure.model,
      baseline.structure,
      details.startLocalDate,
    );
    if (!same(normalized, original)) {
      const saved = invoke(db, owner, programId, structural.save, {
        operationId: "canonical-import-draft:" + details.operationId,
        expectedPublicationVersion: 0,
        expectedAuthorityBasis: baseline.basis.basisHash,
        effectiveLocalDate: details.startLocalDate,
        model,
      });
      const review = invoke(db, owner, programId, structural.preview, { draftId: saved.draftId });
      invoke(db, owner, programId, structural.commit, {
        draftId: saved.draftId,
        operationId: "canonical-import-commit:" + details.operationId,
        previewId: review.previewId,
        previewHash: review.previewHash,
      });
    }
    const selected = draft.selection(db, programId, owner);
    if (
      !same(selected.structure.model, normalized.model) ||
      selected.structure.anchor.endLocalDate !== document.anchor.endLocalDate
    )
      conflict("Imported canonical graph does not match the verified draft.");
    const program = lifecycle.owned(db, programId, owner);
    program.set("description", document.metadata.description);
    db.save(program);
    const receipt = rows(db, owner, operationId)[0];
    receipt.set("after_state", {
      ...JSON.parse(receipt.getString("after_state")),
      canonicalTransferHash: requestHash,
    });
    db.save(receipt);
    draft.selection(db, programId, owner);
    result = { programId, transferHash: document.transferHash };
  });
  return event.json(replayed ? 200 : 201, { ...result, publicationVersion: 0, replayed });
};
module.exports = { exportTransfer, importTransfer };
