/* oxlint-disable import/no-commonjs */
const { serialize } = require("./program-model-v2-domain.cjs");
const { verifiedEvidence } = require("./program-model-v2-result-integrity.cjs");
const { hasActual, projectedExecution } = require("./component-execution.cjs");
const digest = (value) => $security.sha256(serialize(value));
const fail = () => {
  throw new ApiError(409, "Migrated calendar requires reconciliation.");
};
const read = (db, table, filter, params) =>
  db.findRecordsByFilter(table, filter, "id", 0, 0, params);
const json = (row, key) => JSON.parse(row.getString(key) || "null");

// GPP migration materializes exactly one member per original dated identity.
// Never silently flatten arbitrary future multi-member publications.
const projectResult = (published, attempt) => {
  if (published.members.length !== 1) throw Error("Expected a single migrated member.");
  const prescription = published.members[0].prescriptionSnapshot;
  if (!attempt) return { prescription, status: "planned", completion: null, componentResults: [] };
  const result = attempt.componentResults[0].result;
  const completion = {
    ...result.completion,
    actualDurationMin: Math.round(result.completion.timing.activeDurationMs / 60000),
    sessionRpe: result.completion.sessionRpe ?? null,
  };
  const componentResults = result.components.filter(hasActual).map(({ actual: a }) => ({
    componentKey: a.componentKey,
    load: a.load ?? null,
    sets: a.sets ?? null,
    reps: a.reps ?? null,
    rpe: a.rpe ?? null,
    durationMin: a.durationMin ?? null,
    rounds: a.rounds ?? null,
    runningMin: null,
    walkingMin: null,
    continuousBoutMin: null,
    aerobicModality: null,
    notes: a.notes ?? "",
    observation: null,
    ...(a.strengthSets?.length
      ? {
          strengthSets: a.strengthSets.map((s) => ({
            ...s,
            load: s.load ?? null,
            reps: s.reps ?? null,
            rpe: s.rpe ?? null,
            recordedAt: s.recordedAt ?? null,
            notes: s.notes ?? "",
          })),
        }
      : {}),
  }));
  const componentExecutions = result.components
    .map((c) => projectedExecution(c, c.componentKey))
    .filter(Boolean);
  return {
    prescription,
    status: "completed",
    completion,
    componentResults,
    ...(componentExecutions.length ? { componentExecutions } : {}),
  };
};

const reader = (db, owner) => {
  const programs = new Map(),
    schedules = new Map();
  // Restored schemas may not have applied V2 migrations yet.
  try {
    db.findCollectionByNameOrId("paideuo_v2_cutover_authority");
  } catch {
    return {
      project: (_row, base) => base,
      activated: () => false,
      planning: () => [],
      completedSessions: () => [],
    };
  }
  const authorityRows = read(
    db,
    "paideuo_v2_cutover_authority",
    "owner = {:owner} || program.owner = {:owner}",
    { owner },
  );
  if (!authorityRows.length)
    return {
      project: (_row, base) => base,
      activated: () => false,
      planning: () => [],
      completedSessions: () => [],
    };
  for (const authority of authorityRows) {
    const programId = authority.getString("program");
    if (programs.has(programId)) fail();
    const plan = require(__hooks + "/program-model-v2-published-consumer.cjs").inventory(
      db,
      programId,
      owner,
    );
    require(__hooks + "/program-model-v2-cutover.cjs").verify(
      db,
      programId,
      owner,
      authority,
      plan,
    );
    const published = new Map(plan.items.map((p) => [p.executionId, p]));
    const seals = new Map(plan.seals.map((s) => [s.executionId, s.snapshotHash]));
    const history = new Map();
    for (const r of read(
      db,
      "paideuo_v2_legacy_history",
      "program = {:programId} && owner = {:owner}",
      { programId, owner },
    )) {
      const body = json(r, "payload"),
        id = r.getString("claim");
      if (
        history.has(id) ||
        published.has(id) ||
        r.id !== id ||
        body?.executionId !== id ||
        digest(body) !== r.getString("payload_hash")
      )
        fail();
      history.set(id, body);
    }
    const completed = new Map();
    const receipts = new Map();
    for (const r of read(
      db,
      "paideuo_v2_execution_results",
      "program = {:programId} && owner = {:owner}",
      { programId, owner },
    )) {
      const id = r.getString("execution"),
        attempt = json(r, "evidence"),
        snapshot = published.get(id);
      try {
        if (completed.has(id) || !snapshot || r.getString("request_hash") !== digest(attempt))
          fail();
        verifiedEvidence(attempt, snapshot, seals.get(id), (value) => $security.sha256(value));
        if (
          !require(__hooks + "/program-model-v2-runtime.cjs").validateRuntimeEvidence(
            attempt,
            snapshot,
          )
        )
          fail();
      } catch {
        fail();
      }
      completed.set(id, attempt);
      receipts.set(r.id, { row: r, projection: projectResult(snapshot, attempt) });
    }
    const corrections = require("./program-model-v2-component-corrections.cjs").readProgram(
      db,
      programId,
      owner,
      receipts,
    );
    programs.set(programId, { plan, published, seals, history, completed, corrections });
    const ownedSchedules = read(db, "paideuo_program_schedules", "program = {:programId}", {
      programId,
    });
    if (ownedSchedules.length !== 1) fail();
    schedules.set(ownedSchedules[0].id, programId);
    // Audit the complete dated partition, not just the currently visible range.
    const rows = read(db, "paideuo_scheduled_sessions", "schedule = {:scheduleId}", {
      scheduleId: ownedSchedules[0].id,
    });
    if (
      rows.length !== published.size + history.size ||
      rows.some((r) => published.has(r.id) === history.has(r.id))
    )
      fail();
    // Audit the retained dates and archived prescriptions before exposing the
    // planning window, even for requests that don't include calendar rows.
    for (const row of rows) {
      const item = published.get(row.id);
      const archived = history.get(row.id);
      if ((item ?? archived).plannedLocalDate !== row.getString("scheduled_date")) fail();
      if (archived && digest(json(row, "prescription_snapshot")) !== archived.archivedSnapshotHash)
        fail();
    }
    programs.get(programId).rows = rows;
  }
  const project = (row, base) => {
    const programId = schedules.get(row.getString("schedule"));
    if (!programId) return base;
    const { published, seals, history, completed, corrections } = programs.get(programId);
    const p = published.get(row.id),
      h = history.get(row.id);
    if (h) {
      if (
        h.plannedLocalDate !== base.scheduledDate ||
        digest(base.prescription) !== h.archivedSnapshotHash
      )
        fail();
      // Legacy evidence is deliberately retained, not converted into fake results.
      return { ...base, id: "v2-history:" + row.id, revision: "v2-history:" + programId };
    }
    if (!p || p.plannedLocalDate !== base.scheduledDate || p.members.length !== 1) fail();
    const projected = require("./program-model-v2-component-corrections.cjs").overlay(
      projectResult(p, completed.get(row.id)),
      corrections.get(row.id),
    );
    const { sessionLoad } = require(__hooks + "/training-load.js");
    const { evaluateCompleteness } = require(__hooks + "/measurement-completeness.cjs");
    return {
      ...base,
      ...projected,
      id: "v2-runtime:" + p.executionId,
      revision: "v2-runtime:" + programId + ":" + seals.get(row.id),
      timezone: p.timezone,
      sessionLoad: sessionLoad(projected.completion, projected.prescription),
      measurementCompleteness: evaluateCompleteness(projected),
    };
  };
  const planning = () =>
    [...programs].map(([programId, { plan, rows }]) => {
      const program = db.findRecordById("paideuo_programs", programId);
      if (program.getString("owner") !== owner) fail();
      const workspace = require("./program-model-v2-published-workspace.cjs").workspace(
        db,
        programId,
        owner,
        plan,
      );
      return {
        programId,
        name: require("./program-model-v2-lifecycle.cjs").metadata(db, program).name,
        active: program.getString("status") === "active",
        workspace,
        plan,
        // Retained completed workouts can coexist with a planned execution;
        // retained explicit rest must not suppress the protected-rest context.
        occupiedDates: rows
          .filter(
            (row) =>
              !row.getBool("deleted") &&
              require("./calendar-sessions.js").statusFor(row) !== "rest",
          )
          .map((row) => row.getString("scheduled_date")),
      };
    });
  const completedSessions = () =>
    [...programs].flatMap(([programId, { published, completed, seals, corrections }]) =>
      [...completed].map(([id, attempt]) => {
        const item = published.get(id);
        return {
          id: "v2-runtime:" + id,
          programId,
          scheduledDate: item.plannedLocalDate,
          revision: "v2-runtime:" + programId + ":" + seals.get(id),
          ...require("./program-model-v2-component-corrections.cjs").overlay(
            projectResult(item, attempt),
            corrections.get(id),
          ),
        };
      }),
    );
  return {
    project,
    activated: (programId) => programs.has(programId),
    planning,
    completedSessions,
  };
};
module.exports = { reader, projectResult };
