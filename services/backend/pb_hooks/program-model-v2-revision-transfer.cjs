/* oxlint-disable import/no-commonjs */
// Portable draft revision transfer. Preserves source provenance while creating
// new target record identities; never copies executable or offline evidence.
const { serialize, validateModelGraph } = require(__hooks + "/program-model-v2-domain.cjs");
const { audit, draftSource } = require(__hooks + "/program-model-v2-revision-export.cjs");
const v2 = require(__hooks + "/program-model-v2.cjs");
const digest = (x) => $security.sha256(serialize(x));
const operationKey = (x) => typeof x === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(x);
const own = (db, programId, owner) => {
  const programs = db.findRecordsByFilter(
    "paideuo_programs",
    "id = {:programId} && owner = {:owner}",
    "id",
    0,
    0,
    { programId, owner },
  );
  if (!programs.length) throw new NotFoundError("Program not found.");
  if (!["active", "draft"].includes(programs[0].getString("status")))
    throw new ApiError(409, "Target program is not editable.");
  return programs[0];
};
const rows = (db, table, programId, owner) =>
  db.findRecordsByFilter(table, "program = {:programId} && owner = {:owner}", "created,id", 0, 0, {
    programId,
    owner,
  });
const identity = (c) => c.trackKey + ":" + c.ruleKey + ":" + c.ordinal;
const placements = (model) =>
  (model.contributions || [])
    .map((c) => ({
      contributionIdentity: identity(c),
      plannedLocalDate: c.plannedLocalDate || null,
    }))
    .sort((a, b) => a.contributionIdentity.localeCompare(b.contributionIdentity));
const portable = (
  sourceProgramKey,
  initialModel,
  anchor,
  receipts,
  finalPlacements,
  configuration,
  phasePlan,
) => ({
  sourceProgramKey,
  initialModel,
  anchor,
  receipts,
  finalPlacements,
  ...(configuration === undefined ? {} : { configuration }),
  ...(phasePlan === undefined ? {} : { phasePlan }),
});
const validateAnchor = (anchor, model) => {
  if (anchor === null) return;
  if (
    !anchor ||
    typeof anchor !== "object" ||
    Array.isArray(anchor) ||
    Object.keys(anchor).some((k) => !["startLocalDate", "endLocalDate", "timezone"].includes(k)) ||
    !date(anchor.startLocalDate) ||
    !date(anchor.endLocalDate) ||
    anchor.startLocalDate > anchor.endLocalDate ||
    typeof anchor.timezone !== "string" ||
    anchor.timezone !== model.timezone ||
    !(
      anchor.timezone === "UTC" ||
      new RegExp("^[A-Za-z_]+(?:/[A-Za-z0-9_+-]+)+$").test(anchor.timezone)
    )
  )
    throw new BadRequestError("Invalid V2 revision transfer anchor.");
  const days =
    Math.floor(
      (Date.parse(anchor.endLocalDate + "T00:00:00Z") -
        Date.parse(anchor.startLocalDate + "T00:00:00Z")) /
        86400000,
    ) + 1;
  if ((model.instances || []).some((i) => i.endRelativeDayExclusive - 1 > days))
    throw new BadRequestError("V2 revision transfer anchor does not contain cycle instances.");
};
const maxBytes = 2 * 1024 * 1024;
const date = (x) =>
  typeof x === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(x) &&
  Number.isFinite(Date.parse(x + "T00:00:00Z")) &&
  new Date(x + "T00:00:00Z").toISOString().slice(0, 10) === x;
// Optional extension: old schema-v2 documents retain their original hash.
const validateConfiguration = (configuration, anchor) => {
  if (configuration === undefined) return;
  if (
    !anchor ||
    !configuration ||
    typeof configuration !== "object" ||
    Array.isArray(configuration) ||
    Object.keys(configuration).sort().join(",") !== "availability,compositionBindings" ||
    (configuration.availability === null && configuration.compositionBindings === null) ||
    (configuration.compositionBindings !== null &&
      !Array.isArray(configuration.compositionBindings))
  )
    throw new BadRequestError("Invalid V2 transfer configuration.");
  if (configuration.availability !== null) {
    try {
      require(__hooks + "/program-model-v2-availability.cjs").validateAvailability(
        configuration.availability,
      );
    } catch (error) {
      throw new BadRequestError(error.message);
    }
    if (configuration.availability.timezone !== anchor.timezone)
      throw new BadRequestError("V2 transfer availability timezone does not match anchor.");
  }
};
const readConfiguration = (tx, source, programId, owner, anchor) => {
  const availabilityRows = rows(tx, "paideuo_v2_availability", programId, owner);
  const bindingRows = rows(tx, "paideuo_v2_composition_bindings", programId, owner);
  const receipts = source.revisions.filter((r) => r.kind === "composition_edit");
  if (!availabilityRows.length && !bindingRows.length && !receipts.length) return undefined;
  const fail = () => {
    throw new ApiError(409, "V2 configuration evidence requires reconciliation.");
  };
  if (availabilityRows.length > 1 || bindingRows.length > 1) fail();
  let availability = null,
    compositionBindings = null;
  try {
    if (availabilityRows.length) {
      const row = availabilityRows[0];
      availability = JSON.parse(row.getString("spec"));
      const revision = row.getInt("revision"),
        operationId = row.getString("operation_id");
      if (
        !operationKey(operationId) ||
        !Number.isSafeInteger(revision) ||
        revision < 1 ||
        row.getString("request_hash") !==
          digest({ operationId, expectedRevision: revision - 1, spec: availability })
      )
        fail();
    }
    let before = { programId, revision: 0, bindings: [] };
    const seen = new Set();
    for (const receipt of receipts) {
      const after = receipt.after_state?.result;
      if (
        !after ||
        after.programId !== programId ||
        after.revision !== before.revision + 1 ||
        !Array.isArray(after.bindings) ||
        after.publishEnabled !== false ||
        digest(receipt.before_state) !== digest(before) ||
        !operationKey(receipt.operation_id) ||
        seen.has(receipt.operation_id) ||
        receipt.request_hash !==
          digest({
            operationId: receipt.operation_id,
            expectedRevision: before.revision,
            bindings: after.bindings,
          })
      )
        fail();
      seen.add(receipt.operation_id);
      before = { programId, revision: after.revision, bindings: after.bindings };
    }
    if (bindingRows.length !== (receipts.length ? 1 : 0)) fail();
    if (bindingRows.length) {
      const row = bindingRows[0];
      compositionBindings = JSON.parse(row.getString("bindings"));
      if (
        row.getInt("revision") !== before.revision ||
        digest(compositionBindings) !== digest(before.bindings)
      )
        fail();
    }
    const configuration = { availability, compositionBindings };
    validateConfiguration(configuration, anchor);
    return configuration;
  } catch {
    return fail();
  }
};
const validate = (document, targetId) => {
  if (
    !document ||
    typeof document !== "object" ||
    Array.isArray(document) ||
    Object.keys(document).some(
      (k) =>
        ![
          "schemaVersion",
          "kind",
          "sourceProgramKey",
          "initialModel",
          "anchor",
          "receipts",
          "finalPlacements",
          "transferHash",
          "configuration",
          "phasePlan",
        ].includes(k),
    ) ||
    document.schemaVersion !== 2 ||
    document.kind !== "v2_program_revision_transfer" ||
    !operationKey(document.sourceProgramKey) ||
    !Array.isArray(document.receipts) ||
    !Array.isArray(document.finalPlacements) ||
    typeof document.transferHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(document.transferHash)
  )
    throw new BadRequestError("Invalid V2 revision transfer envelope.");
  if (JSON.stringify(document).length > maxBytes)
    throw new ApiError(413, "V2 revision transfer exceeds the 2 MB limit.");
  const {
    sourceProgramKey,
    initialModel,
    anchor,
    receipts,
    finalPlacements,
    configuration,
    phasePlan,
  } = document;
  if (!initialModel || initialModel.programKey !== sourceProgramKey)
    throw new BadRequestError("Transfer source model identity is invalid.");
  if (
    digest(
      portable(
        sourceProgramKey,
        initialModel,
        anchor,
        receipts,
        finalPlacements,
        configuration,
        phasePlan,
      ),
    ) !== document.transferHash
  )
    throw new BadRequestError("V2 revision transfer hash mismatch.");
  const model = { ...initialModel, programKey: targetId };
  try {
    validateModelGraph(model);
  } catch (error) {
    throw new BadRequestError(error.message);
  }
  validateAnchor(anchor, initialModel);
  validateConfiguration(configuration, anchor);
  if (phasePlan !== undefined) {
    if (
      anchor !== null ||
      receipts.length ||
      configuration !== undefined ||
      finalPlacements.length ||
      model.contributions.length
    )
      throw new BadRequestError("Phase transfer must contain only a draft phase ledger.");
    require(__hooks + "/program-model-v2-phase-transfer.cjs").validate(phasePlan, model);
  }
  if (receipts.length && !anchor)
    throw new BadRequestError("Rescheduled V2 drafts require their schedule anchor.");
  const current = new Map(
    placements(initialModel).map((x) => [x.contributionIdentity, x.plannedLocalDate]),
  );
  if (current.size !== (initialModel.contributions || []).length)
    throw new BadRequestError("Duplicate contribution identity.");
  const seen = new Set();
  for (const r of receipts) {
    if (
      !r ||
      typeof r !== "object" ||
      Array.isArray(r) ||
      Object.keys(r).some(
        (k) =>
          ![
            "operationId",
            "requestHash",
            "kind",
            "contributionIdentity",
            "beforeLocalDate",
            "afterLocalDate",
            "undoOf",
          ].includes(k),
      ) ||
      !operationKey(r.operationId) ||
      seen.has(r.operationId) ||
      typeof r.requestHash !== "string" ||
      !/^[a-f0-9]{64}$/.test(r.requestHash) ||
      r.kind !== "reschedule" ||
      typeof r.contributionIdentity !== "string" ||
      !current.has(r.contributionIdentity) ||
      !date(r.beforeLocalDate) ||
      !date(r.afterLocalDate) ||
      (r.undoOf !== null && r.undoOf !== undefined && !operationKey(r.undoOf))
    )
      throw new BadRequestError("Invalid V2 revision receipt.");
    seen.add(r.operationId);
    const previous = current.get(r.contributionIdentity);
    if (previous !== null && previous !== r.beforeLocalDate)
      throw new BadRequestError("V2 revision dates do not form a continuous chain.");
    current.set(r.contributionIdentity, r.afterLocalDate);
  }
  if (
    finalPlacements.length !== current.size ||
    new Set(finalPlacements.map((x) => x.contributionIdentity)).size !== current.size ||
    finalPlacements.some(
      (x) =>
        !x ||
        Object.keys(x).some((k) => !["contributionIdentity", "plannedLocalDate"].includes(k)) ||
        !current.has(x.contributionIdentity) ||
        current.get(x.contributionIdentity) !== x.plannedLocalDate,
    )
  )
    throw new BadRequestError("Final placement manifest disagrees with revisions.");
  return {
    model,
    anchor,
    receipts,
    configuration,
    phasePlan,
    sourceProgramKey,
    transferHash: document.transferHash,
  };
};
const exportTransfer = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  let result;
  // The source graph, anchor, receipts and exclusions must be observed
  // together; separate reads could silently export incompatible revisions.
  event.app.runInTransaction((tx) => {
    own(tx, programId, owner);
    const source = draftSource(tx, programId, owner);
    require("./program-model-v2-draft-authoring.cjs").assertCompatibility(tx, programId);
    if (source.compositions.length || source.compositionMembers.length)
      throw new ApiError(409, "Composed execution evidence cannot be transferred.");
    if (source.revisions.some((r) => r.operation_id.startsWith("phase-details:"))) {
      const phase = require(__hooks + "/program-model-v2-phase-transfer.cjs").exportPhase(
        tx,
        programId,
        owner,
      );
      const manifest = portable(programId, phase.model, null, [], [], undefined, phase.phasePlan);
      result = {
        schemaVersion: 2,
        kind: "v2_program_revision_transfer",
        ...manifest,
        transferHash: digest(manifest),
      };
      return;
    }
    const anchors = rows(tx, "paideuo_v2_schedule_anchors", programId, owner);
    if (anchors.length > 1)
      throw new ApiError(409, "Multiple V2 schedule anchors require reconciliation.");
    const anchor = anchors.length
      ? {
          startLocalDate: anchors[0].getString("start_local_date"),
          endLocalDate: anchors[0].getString("end_local_date"),
          timezone: anchors[0].getString("timezone"),
        }
      : null;
    const initialModel = source.revisions[0]?.after_state?.sourceModel;
    if (!initialModel || initialModel.programKey !== programId)
      throw new ApiError(409, "Initial V2 revision source model is missing.");
    try {
      validateModelGraph(initialModel);
    } catch {
      throw new ApiError(409, "Invalid initial V2 revision source model.");
    }
    const configuration = readConfiguration(tx, source, programId, owner, anchor);
    const current = audit(
      {
        ...source,
        revisions: source.revisions.filter((r) => r.kind !== "composition_edit"),
      },
      programId,
    );
    const finalPlacements = placements(current.model);
    const receipts = current.receipts;
    if (receipts.some((r) => r.kind !== "reschedule"))
      throw new ApiError(409, "Cycle hierarchy revisions require structural interchange support.");
    validateAnchor(anchor, initialModel);
    if (receipts.length && !anchor)
      throw new ApiError(409, "Confirmed moves require an authoritative schedule anchor.");
    const manifest = portable(
      programId,
      initialModel,
      anchor,
      receipts,
      finalPlacements,
      configuration,
    );
    result = {
      schemaVersion: 2,
      kind: "v2_program_revision_transfer",
      ...manifest,
      transferHash: digest(manifest),
    };
  });
  return event.json(200, result);
};
const importTransfer = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  const input = event.requestInfo().body;
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((k) => !["operationId", "document"].includes(k)) ||
    !operationKey(input.operationId)
  )
    throw new BadRequestError("Stable V2 transfer operation ID is required.");
  const transfer = validate(input.document, programId);
  const requestHash = digest({
    operationId: input.operationId,
    transferHash: transfer.transferHash,
  });
  let result,
    status = 201;
  event.app.runInTransaction((tx) => {
    const program = own(tx, programId, owner);
    const previous = rows(tx, "paideuo_v2_revisions", programId, owner);
    const existing = previous.find(
      (r) =>
        r.getString("operation_id") === input.operationId ||
        (r.getString("operation_id").startsWith("phase-details:") &&
          JSON.parse(r.getString("after_state") || "null")?.transfer?.operationId ===
            input.operationId),
    );
    if (existing) {
      const state = JSON.parse(existing.getString("after_state") || "null");
      if (
        existing.getString("kind") !== "structure_edit" ||
        state?.transfer?.requestHash !== requestHash
      )
        throw new ApiError(409, "Transfer operation reused with different evidence.");
      result = { ...state.transfer.result, replayed: true };
      status = 200;
      return;
    }
    if (
      previous.length ||
      ["cycles", "cycle_instances", "relative_days", "tracks", "contributions"].some(
        (type) => rows(tx, "paideuo_v2_" + type, programId, owner).length,
      )
    )
      throw new ApiError(409, "Target already has V2 draft or revision evidence.");
    for (const table of [
      "paideuo_program_schedules",
      "paideuo_v2_execution_staging",
      "paideuo_v2_execution_reservations",
      "paideuo_v2_published_executions",
    ]) {
      const filter =
        table === "paideuo_program_schedules"
          ? "program = {:programId}"
          : "program = {:programId} && owner = {:owner}";
      if (tx.findRecordsByFilter(table, filter, "id", 0, 0, { programId, owner }).length)
        throw new ApiError(409, "Target has scheduled or published evidence.");
    }
    if (
      ["schedule_anchors", "availability", "composition_bindings", "compositions"].some(
        (table) => rows(tx, "paideuo_v2_" + table, programId, owner).length,
      )
    )
      throw new ApiError(409, "Target already has anchor or configuration evidence.");
    if (transfer.phasePlan) {
      result = require(__hooks + "/program-model-v2-phase-transfer.cjs").importPhase(
        tx,
        program,
        owner,
        input.operationId,
        transfer,
        requestHash,
      );
      return;
    }
    const initial = v2.createDraft(
      tx,
      programId,
      owner,
      transfer.model,
      input.operationId,
      digest({ model: transfer.model, operationId: input.operationId }),
    );
    const first = rows(tx, "paideuo_v2_revisions", programId, owner).find(
      (r) => r.getString("operation_id") === input.operationId,
    );
    if (transfer.anchor) {
      const a = transfer.anchor;
      tx.save(
        new Record(tx.findCollectionByNameOrId("paideuo_v2_schedule_anchors"), {
          owner,
          program: programId,
          start_local_date: a.startLocalDate,
          end_local_date: a.endLocalDate,
          timezone: a.timezone,
          revision: 1,
          operation_id: "transfer:" + digest([input.operationId, "anchor"]).slice(0, 64),
          request_hash: digest(a),
        }),
      );
    }
    const tracks = new Map(
      rows(tx, "paideuo_v2_tracks", programId, owner).map((r) => [r.id, r.getString("track_key")]),
    );
    const contributions = new Map(
      rows(tx, "paideuo_v2_contributions", programId, owner).map((r) => [
        tracks.get(r.getString("track")) +
          ":" +
          r.getString("source_rule_key") +
          ":" +
          r.getInt("recurrence_ordinal"),
        r,
      ]),
    );
    for (const [index, receipt] of transfer.receipts.entries()) {
      const row = contributions.get(receipt.contributionIdentity);
      if (!row) throw new ApiError(409, "Import contribution identity unavailable.");
      if (
        row.getString("planned_local_date") &&
        row.getString("planned_local_date") !== receipt.beforeLocalDate
      )
        throw new ApiError(409, "Target contribution conflicts with source revision chain.");
      const before = {
        recordId: row.id,
        identity: receipt.contributionIdentity,
        originalLocalDate: row.getString("original_local_date") || receipt.beforeLocalDate,
        plannedLocalDate: receipt.beforeLocalDate,
        state: "draft",
        prescriptionVersion: row.getInt("prescription_version"),
        prescriptionSnapshot: row.get("prescription_snapshot"),
      };
      const after = { ...before, plannedLocalDate: receipt.afterLocalDate };
      if (!row.getString("original_local_date"))
        row.set("original_local_date", receipt.beforeLocalDate);
      row.set("planned_local_date", receipt.afterLocalDate);
      tx.save(row);
      // Imported receipts receive distinct target operation IDs. Source
      // operation IDs and request hashes are provenance, not replay authority.
      const targetOperation =
        "transfer:" + digest([input.operationId, index, receipt.operationId]).slice(0, 64);
      tx.save(
        new Record(tx.findCollectionByNameOrId("paideuo_v2_revisions"), {
          owner,
          program: programId,
          operation_id: targetOperation,
          request_hash: digest({ requestHash, receipt, index }),
          kind: "reschedule",
          before_state: before,
          after_state: {
            changes: [
              {
                identity: receipt.contributionIdentity,
                before: { plannedLocalDate: receipt.beforeLocalDate },
                after: { plannedLocalDate: receipt.afterLocalDate },
              },
            ],
            after,
            sourceProvenance: {
              sourceProgramKey: transfer.sourceProgramKey,
              operationId: receipt.operationId,
              requestHash: receipt.requestHash,
              undoOf: receipt.undoOf || null,
            },
          },
          affected_ids: [row.id],
          reason: "Imported V2 draft revision",
        }),
      );
    }
    // Use the same validators and receipt writers as ordinary authoring.
    // The callbacks reuse this transaction, so a failed binding rolls back
    // the entire graph, anchor, moves and availability.
    const applyConfiguration = (name, body) =>
      require(__hooks + "/program-model-v2-" + name + "-api.cjs").save(
        {
          auth: event.auth,
          request: event.request,
          requestInfo: () => ({ body }),
          json: (_status, value) => value,
        },
        (fn) => fn(tx),
      );
    const configuration = transfer.configuration;
    if (configuration && configuration.availability !== null)
      applyConfiguration("availability", {
        operationId: "transfer:" + digest([input.operationId, "availability"]),
        expectedRevision: 0,
        spec: configuration.availability,
      });
    if (configuration && configuration.compositionBindings !== null)
      applyConfiguration("composition", {
        operationId: "transfer:" + digest([input.operationId, "composition"]),
        expectedRevision: 0,
        bindings: configuration.compositionBindings,
      });
    result = {
      programId,
      revisionCount:
        1 +
        transfer.receipts.length +
        (configuration && configuration.compositionBindings !== null ? 1 : 0),
      ...(configuration ? { configurationImported: true } : {}),
      importedContributionCount: contributions.size,
      transferHash: transfer.transferHash,
      executionEnabled: false,
      completionEnabled: false,
      offlineSyncAuthority: "unverified",
      replayed: false,
    };
    first.set("after_state", {
      result: initial,
      sourceModel: transfer.model,
      transfer: { requestHash, result, sourceProgramKey: transfer.sourceProgramKey },
    });
    tx.save(first);
  });
  return event.json(status, result);
};
module.exports = { placements, validate, exportTransfer, importTransfer, readConfiguration };

