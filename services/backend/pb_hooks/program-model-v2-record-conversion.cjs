/* oxlint-disable import/no-commonjs */
// Stopped-database maintenance only. Run from the release migration or an
// isolated rehearsal. Never expose this helper as an authenticated endpoint.
const { serialize } = require("./program-model-v2-domain.cjs");
const records = require("./program-model-v2-recorded-workouts.cjs");
const phase = require("./program-model-v2-phase-plan.cjs");
const publication = require("./program-model-v2-phase-publication.cjs");
const activation = require("./program-model-v2-native-activation.cjs");
const hash = (x) => $security.sha256(serialize(x));
const assert = (ok, label) => {
  if (!ok) throw Error("Native conversion blocked: " + label);
};
const uuid = (key) => {
  const h = hash(key);
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20, 32)].join(
    "-",
  );
};
const json = (r, key) => JSON.parse(r.getString(key) || "null");
const rows = (db, table, filter, params) =>
  db.hasTable(table) ? db.findRecordsByFilter(table, filter, "id", 0, 0, params) : [];
const programRows = (db, suffix, programId) =>
  rows(db, "paideuo_v2_" + suffix, "program = {:programId}", { programId });
const remove = (db, list) => {
  for (const row of list) db.delete(row);
};
const attachmentTables = {
  heartRateSummaries: "paideuo_heart_rate_recordings",
  componentRanges: "paideuo_heart_rate_component_ranges",
  providerChecks: "paideuo_google_health_workout_checks",
  providerRecordings: "paideuo_google_health_recordings",
  providerLinks: "paideuo_google_health_exercise_links",
  localRecordings: "paideuo_health_connect_recordings",
};
const capture = (r) => JSON.parse(JSON.stringify({ id: r.id, ...r.fieldsData() }));
const nonNull = (obj, keys) =>
  Object.fromEntries(keys.filter((k) => obj[k] != null).map((k) => [k, obj[k]]));
const durations = (min, max) => ({
  ...(min != null ? { durationMinutes: min } : {}),
  ...(max != null || min != null ? { durationMaxMinutes: max ?? null } : {}),
});
const workout = (key, p) => {
  assert(p && Array.isArray(p.components) && p.components.length, "empty training prescription");
  assert(
    !p.rest && p.kind !== "rest" && p.sessionType !== "rest",
    "rest cannot be an executable session",
  );
  return {
    key: "session-" + uuid(key),
    type: "workout",
    title: p.title,
    notes: p.notes ?? "",
    ...(p.description ? { description: p.description } : {}),
    sessionType: p.sessionType,
    priority: p.optional ? "optional" : "required",
    ...durations(p.plannedDurationMin, p.plannedDurationMax),
    ...nonNull(p, [
      "plannedRpeMin",
      "plannedRpeMax",
      "plannedIntensity",
      "requiredMeasurements",
      "trainingPeriod",
    ]),
    components: p.components.map((c, i) => ({
      key: "component-" + uuid([key, i]),
      title: c.name,
      ...durations(c.durationMin, c.durationMax),
      ...nonNull(c, [
        "classification",
        "instructions",
        "optional",
        "targets",
        "exerciseId",
        "samplingProtocol",
      ]),
      ...(c.routine ? { routine: { ...c.routine, id: uuid([key, c.routine.id]) } } : {}),
    })),
  };
};
// Compare actual authored publication with original dated prescriptions. IDs
// are intentionally regenerated; routine grouping, order and targets are not.
const semanticPrescription = (p) => {
  const routines = new Map();
  const clean = (value) =>
    Array.isArray(value)
      ? value.map(clean)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value)
              .filter(([, v]) => v != null)
              .map(([k, v]) => [k, clean(v)]),
          )
        : value;
  return clean({
    title: p.title,
    sessionType: p.sessionType,
    description: p.description ?? "",
    notes: p.notes ?? "",
    requiredMeasurements: p.requiredMeasurements ?? [],
    optional: !!p.optional,
    ...nonNull(p, [
      "plannedDurationMin",
      "plannedDurationMax",
      "plannedIntensity",
      "plannedRpeMin",
      "plannedRpeMax",
      "trainingPeriod",
    ]),
    components: p.components.map((c) => {
      const { key: _key, routine, ...rest } = c;
      if (routine && !routines.has(routine.id)) routines.set(routine.id, routines.size);
      return {
        ...rest,
        instructions: c.instructions ?? "",
        classification: c.classification ?? "other",
        optional: !!c.optional,
        ...(routine ? { routine: { ...routine, id: routines.get(routine.id) } } : {}),
      };
    }),
  });
};
const parity = (planned, candidates) => {
  const expected = planned
    .map((p) => serialize([p.date, semanticPrescription(p.prescription)]))
    .sort();
  const actual = candidates
    .map((c) => {
      assert(c.members.length === 1, "native composition changed");
      return serialize([
        c.plannedLocalDate,
        semanticPrescription(c.members[0].prescriptionSnapshot),
      ]);
    })
    .sort();
  assert(serialize(expected) === serialize(actual), "dated prescription parity");
};
// Keep concrete microcycles and group compatible consecutive cycles within the
// original phase. Different prescriptions get explicit repeat assignments.
// Split only when the native shared day pattern cannot represent the source.
const makePatterns = (workspace, planned, history, restStart, restEnd) => {
  const dates = new Set(),
    selected = new Set();
  const phases = workspace.cycles.map((cycle, i) => {
    const tracks = new Map();
    const days = cycle.days.flatMap((day, j) => {
      assert(!dates.has(day.date), "overlapping cycle dates");
      dates.add(day.date);
      const rest = day.date >= restStart && day.date <= restEnd;
      const matched = planned.filter((x) => x.date === day.date);
      assert(!rest || !matched.length, "rest week still has executable sessions");
      const workouts = matched.map((item) => {
        assert(!selected.has(item.id), "duplicate execution");
        selected.add(item.id);
        const w = workout(item.id, item.prescription);
        const label = item.prescription.sessionType;
        if (!tracks.has(label))
          tracks.set(label, {
            key: "track-" + uuid([i, label]),
            name: label[0].toUpperCase() + label.slice(1),
            workoutKeys: [],
          });
        tracks.get(label).workoutKeys.push(w.key);
        return w;
      });
      const completed = history.some(
        (x) => x.scheduledDate === day.date && x.status === "completed",
      );
      assert(!rest || !completed, "completed evidence within authorized rest interval");
      if (!workouts.length && !completed && day.kind === "unspecified" && !rest) return [];
      const kind = rest
        ? "rest"
        : workouts.length || completed
          ? day.kind === "mixed"
            ? "mixed"
            : "training"
          : day.kind;
      assert(["training", "mixed", "rest"].includes(kind), "unknown day classification");
      return [
        {
          dayIndex: j + 1,
          kind,
          protectedRest: kind === "rest" && (rest || day.protectedRest),
          workouts,
        },
      ];
    });
    const name = cycle.cycleName || cycle.phaseName || "Cycle " + (i + 1);
    return {
      name,
      phaseName: cycle.phaseName,
      phaseKey: cycle.phaseKey,
      days,
      tracks: [...tracks.values()],
      microcycleDays: cycle.days.length,
      startLocalDate: cycle.startLocalDate,
      endLocalDate: cycle.endLocalDate,
    };
  });
  assert(selected.size === planned.length, "planned execution outside anchored phase");
  assert(
    history.every((r) => dates.has(r.scheduledDate)),
    "recorded workout outside anchored phase",
  );
  const groups = [];
  const shape = (p) =>
    serialize(
      p.days.map(({ dayIndex, kind, protectedRest }) => ({ dayIndex, kind, protectedRest })),
    );
  for (let i = 0; i < phases.length; i++) {
    const p = phases[i],
      previous = groups.at(-1);
    const compatible =
      previous &&
      p.phaseKey &&
      p.phaseKey === previous.phaseKey &&
      p.microcycleDays === previous.microcycleDays &&
      shape(p) === shape(previous) &&
      p.days.every(
        (d) =>
          d.workouts.length +
            previous.days.find((x) => x.dayIndex === d.dayIndex).workouts.length <=
          12,
      );
    if (!compatible) {
      groups.push({
        ...p,
        startLocalDate: p.startLocalDate,
        repeatCount: 1,
        days: p.days.map((d) => ({ ...d, workouts: [...d.workouts] })),
        tracks: p.tracks.map((t) => ({
          ...t,
          workoutKeys: [...t.workoutKeys],
          repeatAssignments: t.workoutKeys.map((workoutKey) => ({ workoutKey, ordinals: [1] })),
        })),
      });
      continue;
    }
    previous.repeatCount++;
    previous.name = p.phaseName || previous.name;
    previous.endLocalDate = p.endLocalDate;
    for (const day of p.days)
      previous.days.find((d) => d.dayIndex === day.dayIndex).workouts.push(...day.workouts);
    for (const track of p.tracks) {
      let target = previous.tracks.find((t) => t.name === track.name);
      if (!target) {
        target = { key: track.key, name: track.name, workoutKeys: [], repeatAssignments: [] };
        previous.tracks.push(target);
      }
      target.workoutKeys.push(...track.workoutKeys);
      target.repeatAssignments.push(
        ...track.workoutKeys.map((workoutKey) => ({
          workoutKey,
          ordinals: [previous.repeatCount],
        })),
      );
    }
  }
  return groups.map((g) => ({
    ...g,
    tracks: g.tracks.map((t) => {
      if (g.repeatCount === 1) {
        const { repeatAssignments: _unused, ...rest } = t;
        return rest;
      }
      return t;
    }),
  }));
};
const event = (db, programId, owner, body = {}) => ({
  app: { runInTransaction: (fn) => fn(db) },
  auth: { id: owner },
  request: { pathValue: () => programId },
  requestInfo: () => ({ body }),
  json: (_status, value) => value,
});
const oldProjection = (db, row, owner, programId, timezone) => {
  const { completionData, statusFor } = require("./calendar-sessions.js");
  const completionRows = rows(db, "paideuo_session_completions", "session = {:id}", { id: row.id });
  const resultRows = rows(db, "paideuo_workout_component_results", "session = {:id}", {
    id: row.id,
  });
  assert(completionRows.length <= 1, "multiple session completions");
  const status = row.getBool("deleted") ? "deleted" : statusFor(row);
  if (!["completed", "skipped", "deleted"].includes(status)) {
    assert(!completionRows.length && !resultRows.length, "unaccounted non-completed evidence");
    return null;
  }
  assert((status === "completed") === !!completionRows.length, "status/completion mismatch");
  const p = json(row, "prescription_snapshot");
  // Older snapshots may omit optional empty text/nullable values. Supply only
  // neutral defaults, never fabricate timing or a measured result.
  const prescription = {
    ...p,
    description: p.description ?? "",
    notes: p.notes ?? "",
    plannedDurationMin: p.plannedDurationMin ?? null,
    plannedIntensity: p.plannedIntensity ?? null,
    components: p.components.map((c) => ({
      ...c,
      instructions: c.instructions ?? "",
      durationMin: c.durationMin ?? null,
    })),
  };
  const componentExecutions = require("./component-execution-store.cjs").read(
    completionRows[0],
    prescription,
  );
  return {
    id: row.id,
    owner,
    programId,
    timezone,
    status,
    prescription,
    ...(componentExecutions !== undefined ? { componentExecutions } : {}),
    scheduledDate: row.getString("scheduled_date"),
    originalDate: row.getString("original_date"),
    manuallyMoved: row.getBool("manually_moved"),
    completion: completionRows.length ? completionData(completionRows[0]) : null,
    evidence: { completion: completionRows.map(capture), components: resultRows.map(capture) },
    componentResults: resultRows
      .sort((a, b) => a.getInt("planned_position") - b.getInt("planned_position"))
      .map(require("./component-results.js").resultData),
  };
};
const clearSource = (db, programId, schedule, sessions) => {
  // Drop only the cutover marker delete fence, then restore its exact SQL.
  // All other program-write fences remain unchanged throughout the transaction.
  const trigger = new DynamicModel({ sql: "" });
  db.db()
    .newQuery("SELECT sql FROM sqlite_schema WHERE type='trigger' AND name='pmv2_authority_delete'")
    .one(trigger);
  assert(
    trigger.sql ===
      "CREATE TRIGGER pmv2_authority_delete BEFORE DELETE ON paideuo_v2_cutover_authority BEGIN SELECT RAISE(ABORT, 'Restore pre-cutover backup'); END",
    "cutover fence",
  );
  db.db().newQuery("DROP TRIGGER pmv2_authority_delete").execute();
  remove(db, programRows(db, "cutover_authority", programId));
  db.db().newQuery(trigger.sql).execute();
  // Exact scoped graph; no collection/table drops, no unrelated records.
  for (const suffix of [
    "legacy_history",
    "legacy_execution_identities",
    "legacy_occurrence_evidence",
    "execution_results",
    "published_executions",
    "execution_reservations",
    "execution_staging",
    "composition_members",
    "compositions",
    "contributions",
    "composition_bindings",
    "availability",
    "relative_days",
    "tracks",
    "cycle_instances",
    "cycles",
    "schedule_anchors",
    "revisions",
  ])
    remove(db, programRows(db, suffix, programId));
  for (const r of sessions) {
    const params = { id: r.id };
    for (const table of [
      "paideuo_session_completions",
      "paideuo_workout_component_results",
      ...Object.values(attachmentTables),
    ])
      remove(db, rows(db, table, "session = {:id}", params));
    db.delete(r);
  }
  remove(
    db,
    rows(db, "paideuo_schedule_revision_receipts", "schedule = {:id}", { id: schedule.id }),
  );
  db.delete(schedule);
  const blocks = rows(db, "paideuo_blocks", "program = {:programId}", { programId });
  for (const block of blocks) {
    const params = { id: block.id };
    const prescriptions = rows(
      db,
      "paideuo_session_prescriptions",
      "program_week.block = {:id} || slot.block = {:id}",
      params,
    );
    for (const p of prescriptions) {
      remove(db, rows(db, "paideuo_training_components", "prescription = {:id}", { id: p.id }));
      db.delete(p);
    }
    remove(db, rows(db, "paideuo_program_weeks", "block = {:id}", params));
    remove(db, rows(db, "paideuo_session_slots", "block = {:id}", params));
    db.delete(block);
  }
};
const convertProgram = (db, { programId, restStart, restEnd, expectedTimezone }) => {
  const program = db.findRecordById("paideuo_programs", programId),
    owner = program.getString("owner");
  assert(program.getString("status") === "active", "expected active program");
  const source = require("./program-model-v2-calendar-read.cjs").reader(db, owner);
  const entry = source.planning().find((e) => e.programId === programId);
  assert(entry && entry.active, "verified cutover source");
  const schedules = rows(db, "paideuo_program_schedules", "program = {:programId}", { programId });
  assert(schedules.length === 1, "expected one schedule");
  const schedule = schedules[0],
    timezone = entry.workspace.anchor.timezone;
  assert(
    (expectedTimezone === undefined || timezone === expectedTimezone) &&
      schedule.getString("timezone") === timezone &&
      entry.plan.items.every((item) => item.timezone === timezone),
    "source timezone mismatch",
  );
  const sessions = rows(db, "paideuo_scheduled_sessions", "schedule = {:id}", { id: schedule.id });
  // No fabricated reconciliation: release operators must sync devices before
  // deployment; persisted download authority or unconverted
  // evidence is a hard blocker.
  for (const suffix of [
    "download_authority",
    "device_sync_reports",
    "device_registry",
    "device_lifecycle",
    "device_credentials",
    "device_roster_assertions",
    "rehearsal_results",
    "health_connect_recordings",
    "native_authority",
    "activation_receipts",
    "publication_selections",
  ])
    assert(!programRows(db, suffix, programId).length, "unexpected " + suffix);
  assert(
    !rows(db, "paideuo_program_duplications", "source = {:programId} || copy = {:programId}", {
      programId,
    }).length,
    "program duplication relations",
  );
  const reviews = rows(db, "paideuo_weekly_reviews", "program = {:programId}", { programId });
  const reviewCycles = reviews.map((r) => {
    const cycle = entry.workspace.cycles.find(
      (c) => c.key === "legacy-week-" + r.getString("source_week") + "-instance",
    );
    assert(cycle, "review source cycle unavailable");
    return { row: r, start: cycle.startLocalDate, end: cycle.endLocalDate };
  });
  const byId = new Map(sessions.map((r) => [r.id, r]));
  const completed = new Map(
    source
      .completedSessions()
      .filter((x) => x.programId === programId)
      .map((x) => [x.id.slice("v2-runtime:".length), x]),
  );
  const history = [],
    recordings = [];
  for (const row of sessions) {
    const captured = completed.get(row.id);
    let historical = oldProjection(db, row, owner, programId, timezone);
    if (captured) {
      assert(!historical, "dual completion evidence");
      const attemptRow = programRows(db, "execution_results", programId).find(
        (r) => r.getString("execution") === row.id,
      );
      const item = entry.plan.items.find((x) => x.executionId === row.id);
      const projection = require("./program-model-v2-native-projection.cjs").project(
        item,
        json(attemptRow, "evidence"),
      );
      historical = {
        id: row.id,
        owner,
        programId,
        timezone,
        scheduledDate: row.getString("scheduled_date"),
        originalDate: row.getString("original_date"),
        manuallyMoved: row.getBool("manually_moved"),
        ...projection,
        evidence: {
          capture: json(attemptRow, "evidence"),
          acknowledgement: json(attemptRow, "acknowledgement"),
        },
      };
    }
    if (historical) {
      assert(
        !(
          historical.status === "completed" &&
          historical.scheduledDate >= restStart &&
          historical.scheduledDate <= restEnd
        ),
        "completed workout in requested rest week",
      );
      records.validate(historical, historical.id, programId, owner);
      history.push(historical);
    }
    // Preserve actual linked observations with their original record IDs.
    // Do not leave any relation to an obsolete scheduled session.
    for (const [kind, t] of Object.entries(attachmentTables)) {
      const linked = rows(db, t, "session = {:id}", { id: row.id });
      assert(!linked.length || historical, "attached evidence without historical record");
      if (!linked.length) continue;
      historical.evidence[kind] = linked.map(capture);
      if (kind === "providerLinks") {
        const cloud = linked.flatMap((link) =>
          rows(
            db,
            attachmentTables.providerRecordings,
            "exercise = {:exercise} && owner = {:owner}",
            { exercise: link.getString("exercise"), owner },
          ),
        );
        if (cloud.length) historical.evidence.linkedProviderRecordings = cloud.map(capture);
      }
    }
    for (const r of rows(db, "paideuo_health_connect_recordings", "session = {:id}", {
      id: row.id,
    })) {
      assert(
        historical?.status === "completed" && r.getString("owner") === owner,
        "health recording without completion",
      );
      const recording = json(r, "recording"),
        timing = historical.completion.timing;
      if (
        timing &&
        recording.startedAt === timing.startedAt &&
        recording.stoppedAt === timing.stoppedAt
      )
        recordings.push({ id: r.id, recording, executionId: row.id });
    }
  }
  const planned = entry.plan.items
    .filter(
      (item) =>
        !completed.has(item.executionId) &&
        !(item.plannedLocalDate >= restStart && item.plannedLocalDate <= restEnd),
    )
    .map((item) => {
      assert(
        item.members.length === 1 && byId.has(item.executionId),
        "unresolved planned composition",
      );
      return {
        id: item.executionId,
        date: item.plannedLocalDate,
        prescription: item.members[0].prescriptionSnapshot,
      };
    });
  const phases = makePatterns(entry.workspace, planned, history, restStart, restEnd);
  const details = require("./program-model-v2-native-create.cjs").normalizeDetails({
    name: entry.name,
    objective: program.getString("objective"),
    startLocalDate: entry.workspace.anchor.startLocalDate,
    timezone,
    operationId: uuid([programId, "details"]),
  });
  clearSource(db, programId, schedule, sessions);
  program.set("status", "draft");
  db.save(program);
  db.save(
    new Record(db.findCollectionByNameOrId("paideuo_v2_revisions"), {
      owner,
      program: programId,
      kind: "structure_edit",
      operation_id: "phase-details:" + details.operationId,
      request_hash: hash(details),
      before_state: { empty: true },
      after_state: { kind: "native_phase_details", details },
      affected_ids: [programId],
      reason: "Create program details",
    }),
  );
  for (const [i, p] of phases.entries()) {
    const append = {
      name: p.name,
      microcycleDays: p.microcycleDays,
      repeatCount: p.repeatCount,
      startingPattern: "empty",
    };
    const a = phase.preview(event(db, programId, owner, append));
    const state = phase.confirm(
      event(db, programId, owner, {
        ...append,
        operationId: "phase-append:" + uuid([programId, i, "append"]),
        previewHash: a.previewHash,
      }),
    );
    const phaseKey = state.phases[state.phases.length - 1].key;
    const pattern = { phaseKey, days: p.days, tracks: p.tracks };
    if (pattern.days.length || pattern.tracks.length) {
      const b = phase.previewPattern(event(db, programId, owner, pattern));
      phase.confirmPattern(
        event(db, programId, owner, {
          ...pattern,
          operationId: "phase-pattern:" + uuid([programId, i, "pattern"]),
          previewHash: b.previewHash,
        }),
      );
    }
  }
  const evaluated = publication.evaluate(phase.owned(db, programId, owner), db, owner);
  assert(
    evaluated.publicationReady && evaluated.candidates.length === planned.length,
    "native publication preflight",
  );
  parity(planned, evaluated.candidates);
  publication.confirm(
    event(db, programId, owner, {
      expectedPreviewHash: evaluated.publicationPreviewHash,
      operationId: "phase-publish:" + uuid([programId, "publish"]),
    }),
  );
  const basis = activation.previewRuntime(event(db, programId, owner));
  assert(basis.status === "ready", "native activation preview");
  const active = activation.confirmRuntime(
    event(db, programId, owner, {
      operationId: uuid([programId, "activate"]),
      expectedBasisHash: basis.basisHash,
      expectedAuthorityVersion: 0,
    }),
  );
  assert(active.executionEnabled, "native activation");
  for (const h of history) records.insert(db, h);
  for (const r of recordings) {
    db.save(
      new Record(db.findCollectionByNameOrId("paideuo_v2_health_connect_recordings"), {
        id: r.id,
        owner,
        program: programId,
        execution_key: r.executionId,
        snapshot_hash: records.digest(history.find((h) => h.id === r.executionId)),
        recording: r.recording,
        content_hash: hash([
          r.recording.startedAt,
          r.recording.stoppedAt,
          r.recording.series.map((s) => [s.source.id, s.samples]),
        ]),
      }),
    );
  }
  const native = require("./program-model-v2-native-read.cjs").read(db, programId, owner);
  parity(planned, native.plan.items);
  const workspace = require("./program-model-v2-published-workspace.cjs").workspace(
    db,
    programId,
    owner,
    native.plan,
  );
  const calendar = require("./program-model-v2-native-calendar.cjs").read(db, { owner, programId });
  const { reviewId } = require("./program-model-v2-review-evidence.cjs");
  for (const { row, start, end } of reviewCycles) {
    const cycle = workspace.cycles.find(
      (c) => c.startLocalDate === start && c.endLocalDate === end,
    );
    assert(cycle, "native review cycle unavailable");
    row.set("source_week", reviewId(cycle.key, { start, end }));
    row.set("source_block", reviewId(cycle.phaseKey || cycle.key));
    row.set("start_date", start);
    row.set("end_date", end);
    db.save(row);
  }
  assert(
    native.plan.items.length === planned.length &&
      calendar.length === planned.length + history.filter((h) => h.status !== "deleted").length,
    "native record count",
  );
  assert(
    expectedTimezone === undefined || workspace.anchor.timezone === expectedTimezone,
    "source timezone mismatch",
  );
  const rest = workspace.cycles
    .flatMap((c) => c.days)
    .filter((d) => d.date >= restStart && d.date <= restEnd);
  assert(
    rest.length === 7 &&
      rest.every((d) => d.kind === "rest" && d.protectedRest) &&
      !calendar.some((c) => c.scheduledDate >= restStart && c.scheduledDate <= restEnd),
    "protected rest verification",
  );
  return {
    programId,
    planned: planned.length,
    recorded: history.length,
    protectedRestDays: rest.length,
  };
};
// The release migration is journaled by PocketBase. Handle a previously
// converted stopped-copy candidate without trying to republish its workouts.
// A partially converted target is not a fresh program: fail before mutation.
const convertReleaseProgram = (db, spec) => {
  const { programId, restStart, restEnd, expectedTimezone } = spec;
  const cutover = programRows(db, "cutover_authority", programId);
  if (cutover.length === 1) return convertProgram(db, spec);
  assert(!cutover.length, "multiple cutover authorities");
  const owner = db.findRecordById("paideuo_programs", programId).getString("owner");
  assert(programRows(db, "native_authority", programId).length === 1, "missing native authority");
  for (const suffix of [
    "legacy_history",
    "legacy_execution_identities",
    "legacy_occurrence_evidence",
  ])
    assert(!programRows(db, suffix, programId).length, "obsolete program evidence");
  for (const table of ["paideuo_program_schedules", "paideuo_blocks"])
    assert(
      !rows(db, table, "program = {:programId}", { programId }).length,
      "obsolete program hierarchy",
    );
  const selection = require("./program-model-v2-native-read.cjs").read(db, programId, owner);
  assert(selection, "native authority verification");
  assert(
    require("./program-model-v2-native-read.cjs").ready(selection, programId),
    "native record verification",
  );
  // This also verifies imported recorded-workout hashes and disjoint IDs.
  const calendar = require("./program-model-v2-native-calendar.cjs").read(db, { owner, programId });
  const workspace = require("./program-model-v2-published-workspace.cjs").workspace(
    db,
    programId,
    owner,
    selection.plan,
  );
  assert(
    expectedTimezone === undefined || workspace.anchor.timezone === expectedTimezone,
    "source timezone mismatch",
  );
  const rest = workspace.cycles
    .flatMap((c) => c.days)
    .filter((d) => d.date >= restStart && d.date <= restEnd);
  assert(
    rest.length === 7 &&
      rest.every((d) => d.kind === "rest" && d.protectedRest) &&
      !calendar.some((c) => c.scheduledDate >= restStart && c.scheduledDate <= restEnd),
    "protected rest verification",
  );
  return { programId, alreadyNative: true };
};
const { run } = require("./program-model-v2-migration-context.cjs");
const convert = (db, spec) => run(spec.expectedTimezone, () => convertProgram(db, spec));
const convertRelease = (db, spec) =>
  run(spec.expectedTimezone, () => convertReleaseProgram(db, spec));
module.exports = { convert, convertRelease, makePatterns, workout, parity };
