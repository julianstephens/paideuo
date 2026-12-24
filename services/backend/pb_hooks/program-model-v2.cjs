/* oxlint-disable import/no-commonjs */
const { validateModelGraph, serialize } = require("./program-model-v2-domain.cjs");

const find = (db, table, filter, params, sort = "") =>
  db.findRecordsByFilter(table, filter, sort, 0, 0, params);

const ownProgram = (db, programId, owner) => {
  const [program] = find(db, "paideuo_programs", "id = {:programId} && owner = {:owner}", {
    programId,
    owner,
  });
  if (!program) throw new NotFoundError("Program not found.");
  return program;
};
const rows = (db, type, programId, owner) =>
  find(
    db,
    "paideuo_v2_" + type,
    "program = {:programId} && owner = {:owner}",
    { programId, owner },
    "created,id",
  );

const save = (db, type, fields) => {
  const record = new Record(db.findCollectionByNameOrId("paideuo_v2_" + type), fields);
  db.save(record);
  return record;
};
const readJson = (record, field) => JSON.parse(record.getString(field) || "null");

// No mutation of existing model versions: this endpoint establishes the first
// validated V2 draft. Subsequent updates require #127 revision previews.
const snapshot = (db, programId, owner) => {
  const kinds = [
    "cycles",
    "cycle_instances",
    "relative_days",
    "tracks",
    "contributions",
    "compositions",
    "composition_members",
    "revisions",
  ];
  const result = {};
  for (const kind of kinds) {
    if (kind === "composition_members") {
      const compositions = rows(db, "compositions", programId, owner);
      // Membership records have no program field. Resolve through owned
      // compositions, never an unscoped collection query.
      result.compositionMembers = compositions.flatMap((composition) =>
        find(
          db,
          "paideuo_v2_composition_members",
          "composition = {:compositionId} && owner = {:owner}",
          { compositionId: composition.id, owner },
          "position,id",
        ).map((member) => ({
          id: member.id,
          compositionId: composition.id,
          contributionId: member.getString("contribution"),
          position: member.getInt("position"),
        })),
      );
      continue;
    }
    result[kind] = rows(db, kind, programId, owner).map((record) => {
      const obj = {
        id: record.id,
        program: record.getString("program"),
        updated: record.getString("updated"),
      };
      const fields = {
        cycles: [
          "key",
          "kind",
          "position",
          "duration_days",
          "start_offset_days",
          "boundary_policy",
          "parent",
          "revision",
        ],
        cycle_instances: [
          "instance_key",
          "definition",
          "ordinal",
          "parent_instance",
          "start_relative_day",
          "end_relative_day_exclusive",
          "definition_revision",
        ],
        relative_days: ["cycle", "day_index", "day_kind", "protected_rest"],
        tracks: [
          "track_key",
          "name",
          "scope_cycle",
          "temporal_basis",
          "range_mode",
          "start_local_date",
          "end_local_date",
          "priority",
          "revision",
        ],
        contributions: [
          "track",
          "cycle_instance",
          "source_rule_key",
          "recurrence_ordinal",
          "relative_day_index",
          "original_local_date",
          "planned_local_date",
          "schedule_timezone",
          "prescription_version",
          "state",
        ],
        compositions: [
          "scheduled_session",
          "composition_key",
          "planned_local_date",
          "state",
          "revision",
        ],
        revisions: ["operation_id", "request_hash", "kind", "reason"],
      }[kind];
      for (const field of fields) obj[field] = record.get(field);
      const jsonFields =
        {
          cycles: ["boundary_options", "objectives", "policy_overrides"],
          relative_days: ["recovery_assignment", "prescriptions"],
          tracks: [
            "recurrence",
            "prescription_rules",
            "policy_overrides",
            "composition_rule",
            "exceptions",
          ],
          contributions: ["prescription_snapshot"],
          compositions: ["host_binding"],
          revisions: ["before_state", "after_state", "affected_ids"],
        }[kind] || [];
      for (const field of jsonFields) obj[field] = readJson(record, field);
      return obj;
    });
  }
  return result;
};

const createDraft = (db, programId, owner, model, operationId, fingerprint) => {
  if (model.planning !== undefined)
    throw new BadRequestError("Athlete planning requires canonical structural authoring; legacy imports cannot preserve its references.");
  const common = { owner, program: programId };
  const ids = {
    cycles: new Map(),
    instances: new Map(),
    tracks: new Map(),
    contributions: new Map(),
  };
  for (const c of model.cycles ?? []) {
    const r = save(db, "cycles", {
      ...common,
      key: c.key,
      kind: c.kind,
      position: c.position ?? 1,
      duration_days: c.durationDays,
      start_offset_days: c.startOffsetDays ?? 0,
      boundary_policy: c.boundaryPolicy ?? "fixed",
      boundary_options: c.boundaryOptions ?? {},
      objectives: c.objectives ?? [],
      policy_overrides: c.schedulingPolicy == null ? {} : { schedulingPolicy: c.schedulingPolicy },
      revision: c.revision ?? 1,
    });
    ids.cycles.set(c.key, r);
  }
  // Resolve self-relations only after all cycle definitions exist.
  for (const c of model.cycles ?? []) {
    if (!c.parentKey) continue;
    const r = ids.cycles.get(c.key);
    r.set("parent", ids.cycles.get(c.parentKey).id);
    db.save(r);
  }

  for (const i of model.instances ?? []) {
    const r = save(db, "cycle_instances", {
      ...common,
      definition: ids.cycles.get(i.cycleKey).id,
      instance_key: i.key,
      ordinal: i.ordinal,
      start_relative_day: i.startRelativeDay,
      end_relative_day_exclusive: i.endRelativeDayExclusive,
      definition_revision: i.definitionRevision ?? 1,
    });
    ids.instances.set(i.key, r);
  }
  for (const i of model.instances ?? []) {
    if (!i.parentKey) continue;
    const r = ids.instances.get(i.key);
    r.set("parent_instance", ids.instances.get(i.parentKey).id);
    db.save(r);
  }

  for (const d of model.relativeDays ?? []) {
    save(db, "relative_days", {
      ...common,
      cycle: ids.cycles.get(d.cycleKey).id,
      day_index: d.dayIndex,
      day_kind: d.kind,
      protected_rest: d.protectedRest ?? false,
      recovery_assignment: d.recoveryAssignment ?? null,
      prescriptions: d.prescriptions ?? [],
    });
  }

  for (const t of model.tracks ?? []) {
    const range = t.range ?? { mode: "inherit" };
    const r = save(db, "tracks", {
      ...common,
      track_key: t.key,
      name: t.name ?? t.key,
      scope_cycle: t.scopeCycleKey ? ids.cycles.get(t.scopeCycleKey).id : "",
      temporal_basis: t.temporalBasis,
      range_mode: range.mode,
      start_local_date: range.startLocalDate ?? "",
      end_local_date: range.endLocalDate ?? "",
      priority: t.priority ?? 0,
      recurrence: t.recurrence,
      prescription_rules: t.prescriptionRules ?? [],
      policy_overrides: {
        ...(t.schedulingPolicy == null ? {} : { schedulingPolicy: t.schedulingPolicy }),
        ...(t.constraints == null ? {} : { constraints: t.constraints }),
      },
      composition_rule: t.compositionRule ?? {},
      exceptions: t.exceptions ?? [],
      revision: t.revision ?? 1,
    });
    ids.tracks.set(t.key, r);
  }

  for (const c of model.contributions ?? []) {
    const r = save(db, "contributions", {
      ...common,
      track: ids.tracks.get(c.trackKey).id,
      cycle_instance: c.cycleInstanceKey ? ids.instances.get(c.cycleInstanceKey).id : "",
      source_rule_key: c.ruleKey,
      recurrence_ordinal: c.ordinal,
      relative_day_index: c.relativeDayIndex ?? 0,
      original_local_date: c.originalLocalDate ?? "",
      planned_local_date: c.plannedLocalDate ?? "",
      schedule_timezone: c.scheduleTimezone ?? model.timezone ?? "",
      prescription_snapshot: c.prescriptionSnapshot,
      prescription_version: c.prescriptionVersion,
      state: "draft",
    });
    ids.contributions.set(c.trackKey + ":" + c.ruleKey + ":" + c.ordinal, r);
  }

  // Initial drafts do not publish executable sessions or composition hosts.
  const all = [
    ...ids.cycles.values(),
    ...ids.instances.values(),
    ...ids.tracks.values(),
    ...ids.contributions.values(),
  ].map((r) => r.id);
  save(db, "revisions", {
    ...common,
    operation_id: operationId,
    request_hash: fingerprint,
    kind: "structure_edit",
    before_state: { modelVersion: 2, empty: true },
    after_state: { draft: true, sourceModel: model },
    affected_ids: all,
    reason: "Initial PMV2 draft",
  });
  return {
    programId,
    modelVersion: 2,
    draft: true,
    operationId,
    counts: {
      cycles: ids.cycles.size,
      instances: ids.instances.size,
      days: (model.relativeDays ?? []).length,
      tracks: ids.tracks.size,
      contributions: ids.contributions.size,
    },
  };
};

const read = (event) => {
  const programId = event.request.pathValue("programId");
  const owner = event.auth.id;
  ownProgram(event.app, programId, owner);
  return event.json(200, snapshot(event.app, programId, owner));
};

const draft = (event) => {
  const programId = event.request.pathValue("programId");
  const owner = event.auth.id;
  const body = event.requestInfo().body ?? {};
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new BadRequestError("Expected an object.");
  const { model, operationId } = body;
  if (typeof operationId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(operationId))
    throw new BadRequestError("A stable operationId is required.");
  try {
    validateModelGraph(model);
  } catch (error) {
    throw new BadRequestError(error.message);
  }
  if (model.programKey !== programId)
    throw new BadRequestError("Model programKey must equal the requested program ID.");
  const fingerprint = $security.sha256(serialize({ model, operationId }));
  let result;
  event.app.runInTransaction((tx) => {
    const program = ownProgram(tx, programId, owner);
    if (!["active", "draft"].includes(program.getString("status")))
      throw new BadRequestError("Completed or archived programs cannot be edited.");

    const revisions = rows(tx, "revisions", programId, owner);
    const replay = revisions.find((r) => r.getString("operation_id") === operationId);
    if (replay) {
      if (replay.getString("request_hash") !== fingerprint)
        throw new ApiError(409, "Operation ID was reused with a different payload.");
      const prior = readJson(replay, "after_state");
      result = { ...prior.result, replayed: true };
      return;
    }
    if (
      revisions.length ||
      rows(tx, "cycles", programId, owner).length ||
      rows(tx, "tracks", programId, owner).length
    )
      throw new ApiError(409, "A V2 draft exists; use a versioned revision to edit it.");
    const created = createDraft(tx, programId, owner, model, operationId, fingerprint);
    // The persisted after-state provides idempotent replay evidence without
    // relying on any mutable client values.
    const [receipt] = rows(tx, "revisions", programId, owner);
    receipt.set("after_state", { result: created, sourceModel: model });
    tx.save(receipt);
    result = created;
  });
  return event.json(result.replayed ? 200 : 201, result);
};

const assessPreview = (db, programId, owner, body = {}) => {
  require("./program-model-v2-draft-authoring.cjs").assertCompatibility(db, programId);
  const { active, publicAnchor } = require(__hooks + "/program-model-v2-anchor.cjs");
  const anchor = active(db, programId, owner);
  const anchored = anchor ? publicAnchor(anchor) : null;
  if (
    !anchored &&
    (!body.program || typeof body.program !== "object" || Array.isArray(body.program))
  ) {
    throw new BadRequestError(
      "An unanchored draft requires explicit date context for read-only projection.",
    );
  }
  if (
    anchored &&
    body.program &&
    (body.program.startLocalDate !== anchored.startLocalDate ||
      body.program.endLocalDate !== anchored.endLocalDate ||
      body.program.timezone !== anchored.timezone)
  ) {
    throw new ApiError(
      409,
      "Client-provided schedule context conflicts with the persisted anchor.",
    );
  }
  const source = snapshot(db, programId, owner);
  if (!source.cycles.length || !source.tracks.length) {
    throw new BadRequestError("Create a V2 draft before projecting the schedule.");
  }
  const { hydrateV2Graph } = require(__hooks + "/program-model-v2-hydrate.cjs");
  const { projectSchedule } = require(__hooks + "/program-model-v2-projection.cjs");
  try {
    const model = hydrateV2Graph(source, programId);
    const plan = projectSchedule({
      program: { ...(anchored ?? body.program), key: programId },
      model,
      throughLocalDate: body.throughLocalDate,
    });
    // Availability is server-owned; client-supplied placement and budgets
    // must never be treated as authoritative scheduling evidence.
    const availabilityRows = db.findRecordsByFilter(
      "paideuo_v2_availability",
      "program = {:programId} && owner = {:owner}",
      "id",
      0,
      0,
      { programId, owner },
    );
    if (availabilityRows.length > 1)
      throw new ApiError(409, "Duplicate program availability requires reconciliation.");
    const availabilityRow = availabilityRows[0];
    const availabilitySpec = availabilityRow
      ? JSON.parse(availabilityRow.getString("spec") || "null")
      : null;
    const { inspectProjectedAvailability } = require(
      __hooks + "/program-model-v2-availability-preview.cjs",
    );
    const availability = inspectProjectedAvailability({
      spec: availabilitySpec,
      timezone: plan.timezone,
      occurrences: plan.prescriptionContributions.length
        ? plan.prescriptionContributions
        : plan.occurrences,
    });
    availability.revision = availabilityRow?.getInt("revision") ?? null;
    const compositionRows = db.findRecordsByFilter(
      "paideuo_v2_composition_bindings",
      "program = {:programId} && owner = {:owner}",
      "id",
      0,
      0,
      { programId, owner },
    );
    if (compositionRows.length > 1)
      throw new ApiError(409, "Duplicate composition bindings require reconciliation.");
    const compositionRow = compositionRows[0];
    const compositionBindings = compositionRow
      ? JSON.parse(compositionRow.getString("bindings") || "[]")
      : null;
    const { previewComposition } = require(__hooks + "/program-model-v2-composition-preview.cjs");
    const composition = previewComposition({
      model,
      plan,
      programStartLocalDate: plan.range.start,
      availability: availabilitySpec,
      storedBindings: compositionBindings,
      revision: compositionRow?.getInt("revision") ?? null,
    });
    const schedules = db.findRecordsByFilter(
      "paideuo_program_schedules",
      "program = {:programId}",
      "id",
      0,
      0,
      { programId },
    );
    const { publicationPreflight } = require(
      __hooks + "/program-model-v2-publication-preflight.cjs",
    );
    const program = ownProgram(db, programId, owner);
    const executionStaging = db.findRecordsByFilter(
      "paideuo_v2_execution_staging",
      "program = {:programId} && owner = {:owner}",
      "id",
      0,
      0,
      { programId, owner },
    );
    const executionReservations = db.findRecordsByFilter(
      "paideuo_v2_execution_reservations",
      "program = {:programId} && owner = {:owner}",
      "id",
      0,
      0,
      { programId, owner },
    );
    const publishedExecutions = db.findRecordsByFilter(
      "paideuo_v2_published_executions",
      "program = {:programId} && owner = {:owner}",
      "id",
      0,
      0,
      { programId, owner },
    );
    const legacyIdentityClaims = db.findRecordsByFilter(
      "paideuo_v2_legacy_execution_identities",
      "program = {:programId}",
      "id",
      1,
      0,
      { programId },
    );
    const publication = publicationPreflight({
      composition,
      projection: plan,
      anchor: anchored,
      programStatus: program.getString("status"),
      existingCompositions: source.compositions,
      existingExecutionStaging: executionStaging.map((row) => ({ id: row.id })),
      existingExecutionReservations: executionReservations.map((row) => ({ id: row.id })),
      existingPublishedExecutions: publishedExecutions.map((row) => ({ id: row.id })),
      existingLegacyIdentityClaims: legacyIdentityClaims.map((row) => ({ id: row.id })),
      existingSchedule: schedules.length !== 0,
    });
    return {
      publication,
      composition,
      availability,
      draft: true,
      authoritativeAnchor: Boolean(anchored),
      commitEnabled: false,
      timezone: plan.timezone,
      range: plan.range,
      occurrences: plan.occurrences,
      prescriptionContributions: plan.prescriptionContributions,
      relativeDayBindings: plan.relativeDayBindings,
      conflicts: plan.conflicts,
      warnings: plan.warnings,
      unknown: plan.unknown,
      alternatives: plan.alternatives,
      revisionHash: $security.sha256(
        serialize({
          projection: plan.revisionInput,
          anchor: anchored,
          availability: availabilityRow
            ? [availabilityRow.id, availabilityRow.getInt("revision"), availabilitySpec]
            : null,
          composition: compositionRow
            ? [compositionRow.id, compositionRow.getInt("revision"), compositionBindings]
            : null,
          publication: publication.candidates,
          publicationConflicts: publication.conflicts,
          publicationUnknown: publication.unknown,
          existingScheduleIds: schedules.map((s) => s.id).sort(),
          existingCompositionIds: source.compositions.map((c) => c.id).sort(),
          existingExecutionStagingIds: executionStaging.map((row) => row.id).sort(),
          existingExecutionReservationIds: executionReservations.map((row) => row.id).sort(),
          existingPublishedExecutions: publishedExecutions
            .map((row) => [
              row.id,
              row.getString("reservation"),
              row.getString("snapshot_hash"),
              row.getInt("revision"),
            ])
            .sort((a, b) => a[0].localeCompare(b[0])),
          revisionReceipts: source.revisions.map((r) => [r.id, r.operation_id, r.request_hash]),
        }),
      ),
    };
  } catch (error) {
    throw new BadRequestError(error.message);
  }
};

const preview = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  ownProgram(event.app, programId, owner);
  const body = event.requestInfo().body ?? {};
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new BadRequestError("Invalid V2 schedule preview payload.");
  return event.json(200, assessPreview(event.app, programId, owner, body));
};

// oxlint-disable-next-line import/no-commonjs
module.exports = { read, draft, preview, snapshot, assessPreview, createDraft };

