/* oxlint-disable import/no-commonjs */
// Draft-only phase ledger. The publication anchor is deliberately not created
// until a separate audited publication workflow can bind the complete horizon.
const { serialize, validateModelGraph } = require("./program-model-v2-domain.cjs");
const { snapshot, createDraft } = require("./program-model-v2.cjs");
const {
  normalizeDetails,
  assertRoutineOrder,
  assertReferences,
  normalizeDuration,
  normalizeSessionDetails,
} = require("./program-model-v2-phase-components.cjs");
const { initialPattern } = require("./phase-starting-patterns.cjs");
const hash = (value) => $security.sha256(serialize(value));
const same = (a, b) => serialize(a) === serialize(b);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const conflict = () => {
  throw new ApiError(409, "Draft phase plan requires reconciliation or a fresh preview.");
};
const bad = (message) => {
  throw new BadRequestError(message);
};
const find = (db, table, filter, params) =>
  db.findRecordsByFilter(table, filter, "id", 0, 0, params);
const rows = (db, table, programId, owner) =>
  find(
    db,
    table,
    table === "paideuo_blocks" || table === "paideuo_program_schedules"
      ? "program = {:programId}"
      : "program = {:programId} && owner = {:owner}",
    { programId, owner },
  );
const detailReceipt = (r) =>
  r.getString("kind") === "structure_edit" &&
  r.getString("operation_id").startsWith("phase-details:");
const hasDetails = (db, programId, owner) =>
  rows(db, "paideuo_v2_revisions", programId, owner).some(detailReceipt);
const offset = (date, days) => {
  const result = new Date(Date.parse(date + "T00:00:00Z") + days * 86400000)
    .toISOString()
    .slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result)) bad("The phase is outside the supported calendar.");
  return result;
};
const command = (raw) => {
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    Object.keys(raw).some(
      (k) =>
        ![
          "name",
          "microcycleDays",
          "repeatCount",
          "startingPattern",
          "operationId",
          "previewHash",
        ].includes(k),
    ) ||
    typeof raw.name !== "string" ||
    !raw.name.trim() ||
    raw.name.trim().length > 100 ||
    !Number.isSafeInteger(raw.microcycleDays) ||
    raw.microcycleDays < 1 ||
    raw.microcycleDays > 365 ||
    !Number.isSafeInteger(raw.repeatCount) ||
    raw.repeatCount < 1 ||
    raw.repeatCount > 520 ||
    typeof raw.startingPattern !== "string"
  )
    bad("Enter a phase name, 1–365 days, 1–520 repeats and a valid starting pattern.");
  initialPattern(raw.startingPattern, raw.microcycleDays);
  return {
    name: raw.name.trim(),
    microcycleDays: raw.microcycleDays,
    repeatCount: raw.repeatCount,
    startingPattern: raw.startingPattern,
  };
};
const phaseFor = (details, phases, cmd) => {
  const days = phases.reduce((n, p) => n + p.durationDays, 0),
    durationDays = cmd.microcycleDays * cmd.repeatCount;
  if (
    days + durationDays > 3650 ||
    phases.reduce((n, p) => n + p.repeatCount, 0) + cmd.repeatCount > 520
  )
    bad("A draft may span at most 3650 days and 520 microcycles.");
  const index = phases.length + 1,
    key = "phase-" + index;
  return {
    ...cmd,
    key,
    index,
    durationDays,
    startRelativeDay: days + 1,
    startLocalDate: offset(details.startLocalDate, days),
    endLocalDate: offset(details.startLocalDate, days + durationDays - 1),
  };
};
const modelFor = (programId, timezone, p) => {
  const micro = p.key + "-micro",
    meso = p.key,
    mesoInstance = meso + "-1";
  return {
    modelVersion: 2,
    programKey: programId,
    timezone,
    cycles: [
      {
        key: meso,
        kind: "meso",
        durationDays: p.durationDays,
        position: p.index,
        objectives: [p.name],
      },
      { key: micro, kind: "micro", parentKey: meso, durationDays: p.microcycleDays, position: 1 },
    ],
    instances: [
      {
        key: mesoInstance,
        cycleKey: meso,
        ordinal: 1,
        startRelativeDay: p.startRelativeDay,
        endRelativeDayExclusive: p.startRelativeDay + p.durationDays,
      },
      ...Array.from({ length: p.repeatCount }, (_, i) => ({
        key: micro + "-" + (i + 1),
        cycleKey: micro,
        parentKey: mesoInstance,
        ordinal: i + 1,
        startRelativeDay: p.startRelativeDay + i * p.microcycleDays,
        endRelativeDayExclusive: p.startRelativeDay + (i + 1) * p.microcycleDays,
      })),
    ],
    relativeDays: initialPattern(p.startingPattern, p.microcycleDays).days.map((d) => ({
      cycleKey: micro,
      dayIndex: d.dayIndex,
      kind: d.kind,
      protectedRest: d.protectedRest,
      prescriptions: [],
    })),
    tracks: [],
    contributions: [],
  };
};
const emptyPattern = () => ({ days: [], tracks: [] });
// Optional draft-only composition metadata. Keep old receipts canonical when absent.
const normalizePhaseWorkouts = (list) => {
  if (!Array.isArray(list)) bad("Invalid phase sessions.");
  const base = require("./program-model-v2-workout-authoring.cjs").normalizeList(
    list.map((w) => {
      if (
        !w ||
        typeof w !== "object" ||
        Array.isArray(w) ||
        Object.keys(w).some(
          (k) =>
            ![
              "key",
              "type",
              "title",
              "notes",
              "description",
              "priority",
              "durationMinutes",
              "durationMaxMinutes",
              "plannedIntensity",
              "plannedRpeMin",
              "plannedRpeMax",
              "requiredMeasurements",
              "components",
              "sessionType",
              "trainingPeriod",
            ].includes(k),
        )
      )
        bad("Invalid phase session.");
      return { key: w.key, type: w.type, title: w.title, notes: w.notes };
    }),
  );
  return base.map((w, i) => {
    const { priority, components, sessionType, trainingPeriod, description } = list[i];
    if (
      description !== undefined &&
      (typeof description !== "string" || description.length > 10000)
    )
      bad("Invalid session description.");
    if (trainingPeriod !== undefined && !["am", "midday", "pm"].includes(trainingPeriod))
      bad("Invalid training period.");
    if (
      sessionType !== undefined &&
      !["climbing", "strength", "conditioning", "mobility", "other"].includes(sessionType)
    )
      bad("Invalid session type.");
    if (priority !== undefined && !["required", "optional"].includes(priority))
      bad("Invalid session priority.");
    if (components !== undefined && (!Array.isArray(components) || components.length > 24))
      bad("Invalid session components.");
    const normalized = components?.map((c) => {
      if (
        !c ||
        typeof c !== "object" ||
        Array.isArray(c) ||
        Object.keys(c).some(
          (k) =>
            ![
              "key",
              "title",
              "durationMinutes",
              "durationMaxMinutes",
              "routine",
              "exerciseId",
              "classification",
              "instructions",
              "optional",
              "targets",
              "samplingProtocol",
            ].includes(k),
        ) ||
        typeof c.key !== "string" ||
        !c.key.startsWith("component-") ||
        !uuid.test(c.key.slice(10)) ||
        typeof c.title !== "string" ||
        !c.title.trim() ||
        c.title.trim().length > 100
      )
        bad("Invalid session component.");
      return {
        key: c.key,
        title: c.title.trim(),
        ...normalizeDuration(c),
        ...normalizeDetails(c),
      };
    });
    if (normalized) assertRoutineOrder(normalized);
    if (normalized && new Set(normalized.map((c) => c.key)).size !== normalized.length)
      bad("Duplicate component identity.");
    return {
      ...w,
      ...(description !== undefined ? { description } : {}),
      ...(sessionType !== undefined ? { sessionType } : {}),
      ...(trainingPeriod !== undefined ? { trainingPeriod } : {}),
      ...(priority !== undefined ? { priority } : {}),
      ...normalizeSessionDetails(list[i]),
      ...(normalized !== undefined ? { components: normalized } : {}),
    };
  });
};
const patternCommand = (raw) => {
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    Object.keys(raw).some(
      (k) =>
        !["phaseKey", "days", "tracks", "trackOrder", "operationId", "previewHash"].includes(k),
    ) ||
    typeof raw.phaseKey !== "string" ||
    !Array.isArray(raw.days) ||
    raw.days.length > 365 ||
    !Array.isArray(raw.tracks) ||
    raw.tracks.length > 24
  )
    bad("Invalid phase training pattern.");
  const days = raw.days
    .map((d) => {
      if (
        !d ||
        Object.keys(d).sort().join(",") !== "dayIndex,kind,protectedRest,workouts" ||
        !Number.isSafeInteger(d.dayIndex) ||
        d.dayIndex < 1 ||
        !["training", "rest", "mixed"].includes(d.kind) ||
        typeof d.protectedRest !== "boolean" ||
        (d.protectedRest && d.kind !== "rest")
      )
        bad("Invalid phase day.");
      const workouts = normalizePhaseWorkouts(d.workouts);
      if (d.kind === "rest" && workouts.length) bad("Rest days cannot contain training sessions.");
      return { dayIndex: d.dayIndex, kind: d.kind, protectedRest: d.protectedRest, workouts };
    })
    .sort((a, b) => a.dayIndex - b.dayIndex);
  const known = days.flatMap((d) => d.workouts.map((w) => w.key));
  const components = days.flatMap((d) =>
    d.workouts.flatMap((w) => (w.components ?? []).map((c) => c.key)),
  );
  if (new Set(components).size !== components.length) bad("Component identities must be unique.");
  if (
    new Set(known).size !== known.length ||
    new Set(days.map((d) => d.dayIndex)).size !== days.length
  )
    bad("Day and session identities must be unique.");
  const tracks = raw.tracks
    .map((t) => {
      if (
        !t ||
        Object.keys(t).some(
          (k) => !["key", "name", "workoutKeys", "repeatAssignments"].includes(k),
        ) ||
        typeof t.key !== "string" ||
        !t.key.startsWith("track-") ||
        !uuid.test(t.key.slice(6)) ||
        typeof t.name !== "string" ||
        !t.name.trim() ||
        t.name.trim().length > 100 ||
        !Array.isArray(t.workoutKeys) ||
        t.workoutKeys.some((k) => !known.includes(k))
      )
        bad("Invalid training track or session assignment.");
      const repeats = t.repeatAssignments ?? [];
      if (!Array.isArray(repeats) || repeats.length > t.workoutKeys.length)
        bad("Invalid repeat assignments.");
      const repeatAssignments = repeats
        .map((r) => {
          if (
            !r ||
            Object.keys(r).sort().join(",") !== "ordinals,workoutKey" ||
            !t.workoutKeys.includes(r.workoutKey) ||
            !Array.isArray(r.ordinals) ||
            !r.ordinals.length ||
            r.ordinals.some((n) => !Number.isSafeInteger(n) || n < 1 || n > 520) ||
            new Set(r.ordinals).size !== r.ordinals.length
          )
            bad("Invalid repeat selection.");
          return { workoutKey: r.workoutKey, ordinals: [...r.ordinals].sort((a, b) => a - b) };
        })
        .sort((a, b) => a.workoutKey.localeCompare(b.workoutKey));
      if (new Set(repeatAssignments.map((r) => r.workoutKey)).size !== repeatAssignments.length)
        bad("Duplicate repeat selection.");
      return {
        key: t.key,
        name: t.name.trim(),
        workoutKeys: [...t.workoutKeys].sort(),
        ...(repeatAssignments.length ? { repeatAssignments } : {}),
      };
    })
    .sort((a, b) => a.key.localeCompare(b.key));
  const assigned = tracks.flatMap((t) => t.workoutKeys);
  if (
    new Set(assigned).size !== assigned.length ||
    new Set(tracks.map((t) => t.key)).size !== tracks.length ||
    new Set(tracks.map((t) => t.name.toLowerCase())).size !== tracks.length
  )
    bad("Use distinct tracks and one track per session.");
  if (
    raw.trackOrder !== undefined &&
    (!Array.isArray(raw.trackOrder) ||
      raw.trackOrder.length !== tracks.length ||
      new Set(raw.trackOrder).size !== tracks.length ||
      raw.trackOrder.some((key) => !tracks.some((t) => t.key === key)))
  )
    bad("Track order must contain every track key exactly once.");
  return {
    phaseKey: raw.phaseKey,
    days,
    tracks,
    ...(raw.trackOrder !== undefined ? { trackOrder: [...raw.trackOrder] } : {}),
  };
};
// Keep canonical track records sorted by identity. Display order is an optional
// ledger field: old receipts (including their hashes) remain byte-compatible.
const patternState = (before, cmd) => {
  const keys = cmd.tracks.map((t) => t.key);
  const kept = before.trackOrder?.filter((key) => keys.includes(key));
  const order =
    cmd.trackOrder ?? (kept ? [...kept, ...keys.filter((key) => !kept.includes(key))] : undefined);
  return {
    days: cmd.days,
    tracks: cmd.tracks,
    ...(order !== undefined ? { trackOrder: order } : {}),
  };
};
const patternFor = (state, cmd) => {
  const phase = state.phases.find((p) => p.key === cmd.phaseKey);
  if (
    !phase ||
    cmd.days.some((d) => d.dayIndex > phase.microcycleDays) ||
    cmd.tracks.some((t) =>
      t.repeatAssignments?.some((r) => r.ordinals.some((n) => n > phase.repeatCount)),
    )
  )
    bad("Select days inside the chosen phase.");
  const others = state.phases
    .filter((p) => p.key !== phase.key)
    .map((p) => state.patterns[p.key] ?? emptyPattern());
  if (
    cmd.tracks.some((t) => others.some((p) => p.tracks.some((x) => x.key === t.key))) ||
    cmd.days.some((d) =>
      d.workouts.some((w) =>
        others.some((p) => p.days.some((x) => x.workouts.some((y) => y.key === w.key))),
      ),
    )
  )
    bad("Track and session identities must be distinct across phases.");
  const otherComponents = new Set(
    others.flatMap((p) =>
      p.days.flatMap((d) => d.workouts.flatMap((w) => (w.components ?? []).map((c) => c.key))),
    ),
  );
  if (
    cmd.days.some((d) =>
      d.workouts.some((w) => w.components?.some((c) => otherComponents.has(c.key))),
    )
  )
    bad("Component identities must be distinct across phases.");
  const before = state.patterns[phase.key] ?? emptyPattern();
  if (same(before, patternState(before, cmd))) bad("Make a pattern change before saving.");
  return {
    command: cmd,
    previewHash: hash({ stateHash: state.stateHash, command: cmd }),
    repeatCount: phase.repeatCount,
  };
};
const patternModel = (phase, pattern) => {
  const repeats = (t, key) => t.repeatAssignments?.find((r) => r.workoutKey === key)?.ordinals;
  const cycleKey = phase.key + "-micro";
  return {
    relativeDays: pattern.days.map((d) => ({
      cycleKey,
      dayIndex: d.dayIndex,
      kind: d.kind,
      protectedRest: d.protectedRest,
      prescriptions: d.workouts.map((w) => {
        const t = pattern.tracks.find((x) => x.workoutKeys.includes(w.key));
        return t
          ? {
              ...w,
              binding: {
                trackKey: t.key,
                ruleKey: w.key,
                ...(repeats(t, w.key) ? { activeOrdinals: repeats(t, w.key) } : {}),
              },
            }
          : w;
      }),
    })),
    tracks: pattern.tracks.map((t) => {
      const entries = pattern.days.flatMap((d) =>
        d.workouts
          .filter((w) => t.workoutKeys.includes(w.key))
          .map((w) => ({ dayIndex: d.dayIndex, ...w })),
      );
      return {
        key: t.key,
        name: t.name,
        scopeCycleKey: cycleKey,
        temporalBasis: "cycle_relative",
        range: { mode: "inherit" },
        recurrence: {
          kind: "each_cycle_instance",
          dayIndices: [...new Set(entries.map((w) => w.dayIndex))].sort((a, b) => a - b),
        },
        prescriptionRules: entries.map((w) => ({
          key: w.key,
          version: 1,
          when: {
            dayIndex: w.dayIndex,
            ...(repeats(t, w.key) ? { ordinals: repeats(t, w.key) } : {}),
          },
          snapshot: { title: w.title, notes: w.notes },
        })),
        exceptions: Array.from({ length: phase.repeatCount }, (_, i) => i + 1)
          .flatMap((n) =>
            [...new Set(entries.map((w) => w.dayIndex))]
              .filter(
                (day) =>
                  !entries.some(
                    (w) => w.dayIndex === day && (repeats(t, w.key)?.includes(n) ?? true),
                  ),
              )
              .map((day) => ({
                kind: "omit",
                date: offset(phase.startLocalDate, (n - 1) * phase.microcycleDays + day - 1),
              })),
          )
          .sort((a, b) => a.date.localeCompare(b.date)),
      };
    }),
  };
};
const dayFields = (d, cycle) => ({
  cycle,
  day_index: d.dayIndex,
  day_kind: d.kind,
  protected_rest: d.protectedRest,
  recovery_assignment: null,
  prescriptions: d.prescriptions,
});
const trackFields = (t, cycle, revision) => ({
  track_key: t.key,
  name: t.name,
  scope_cycle: cycle,
  temporal_basis: "cycle_relative",
  range_mode: "inherit",
  start_local_date: "",
  end_local_date: "",
  priority: 0,
  recurrence: t.recurrence,
  prescription_rules: t.prescriptionRules,
  policy_overrides: {},
  composition_rule: {},
  exceptions: t.exceptions,
  revision,
});
const matches = (row, fields) => Object.entries(fields).every(([k, v]) => same(row[k] ?? null, v));
const plan = (programId, details, phases, receiptHashes, patterns = {}) => ({
  programId,
  startLocalDate: details.startLocalDate,
  timezone: details.timezone,
  endLocalDate: phases.length ? phases[phases.length - 1].endLocalDate : null,
  phases,
  patterns,
  revision: receiptHashes.length,
  stateHash: hash({ programId, details, phases, receiptHashes, patterns }),
});
const previewFor = (state, details, cmd) => ({
  phase: phaseFor(details, state.phases, cmd),
  command: cmd,
  ...(cmd.startingPattern !== "empty"
    ? { startingDays: initialPattern(cmd.startingPattern, cmd.microcycleDays).days }
    : {}),
  previewHash: hash({ stateHash: state.stateHash, command: cmd }),
});
const audit = (source, programId) => {
  const initial = source.revisions.filter((r) => r.operation_id.startsWith("phase-details:"));
  if (initial.length !== 1) conflict();
  const r = initial[0],
    details = r.after_state?.details;
  let normalized;
  try {
    normalized = require("./program-model-v2-native-create.cjs").normalizeDetails(details);
  } catch {
    conflict();
  }
  if (
    !same(details, normalized) ||
    r.kind !== "structure_edit" ||
    r.operation_id !== "phase-details:" + details.operationId ||
    r.after_state.kind !== "native_phase_details" ||
    r.request_hash !== hash(details) ||
    !same(r.affected_ids, [programId])
  )
    conflict();
  const phases = [],
    receiptHashes = [r.request_hash],
    models = [],
    receipts = [],
    patterns = {},
    patternRows = {};
  const edits = source.revisions
    .filter((x) => x !== r)
    .sort((a, b) => (a.before_state?.sequence ?? 0) - (b.before_state?.sequence ?? 0));
  for (const edit of edits) {
    const state = plan(programId, details, phases, receiptHashes, patterns);
    if (
      edit.before_state?.sequence !== state.revision ||
      edit.before_state?.stateHash !== state.stateHash ||
      edit.kind !== "structure_edit" ||
      receipts.some((x) => x.operation_id === edit.operation_id)
    )
      conflict();
    if (edit.after_state?.kind === "native_phase_pattern") {
      let cmd, p;
      try {
        cmd = patternCommand(edit.after_state.command);
        p = patternFor(state, cmd);
      } catch {
        conflict();
      }
      if (
        !edit.operation_id.startsWith("phase-pattern:") ||
        !uuid.test(edit.operation_id.slice(14)) ||
        edit.after_state.previewHash !== p.previewHash ||
        edit.request_hash !==
          hash({ operationId: edit.operation_id, previewHash: p.previewHash, command: cmd })
      )
        conflict();
      const prev = patternRows[cmd.phaseKey] ?? { days: [], tracks: [] },
        next = edit.after_state.rows;
      if (
        !next ||
        !Array.isArray(next.days) ||
        !Array.isArray(next.tracks) ||
        !same(
          next.days.map((d) => d.dayIndex),
          cmd.days.map((d) => d.dayIndex),
        ) ||
        !same(
          next.tracks.map((t) => t.key),
          cmd.tracks.map((t) => t.key),
        ) ||
        [...next.days, ...next.tracks].some((x) => typeof x.id !== "string" || !x.id) ||
        new Set([...next.days, ...next.tracks].map((x) => x.id)).size !==
          next.days.length + next.tracks.length ||
        next.days.some((d) => prev.days.some((x) => x.dayIndex === d.dayIndex && x.id !== d.id)) ||
        next.tracks.some((t) => {
          const old = prev.tracks.find((x) => x.key === t.key);
          return old ? t.id !== old.id || t.revision !== old.revision + 1 : t.revision !== 1;
        })
      )
        conflict();
      if (
        !same(
          [
            ...new Set(
              [...prev.days, ...prev.tracks, ...next.days, ...next.tracks].map((x) => x.id),
            ),
          ].sort(),
          [...edit.affected_ids].sort(),
        )
      )
        conflict();
      patternRows[cmd.phaseKey] = next;
      patterns[cmd.phaseKey] = patternState(patterns[cmd.phaseKey] ?? emptyPattern(), cmd);
      receiptHashes.push(edit.request_hash);
      receipts.push(edit);
      continue;
    }
    let p, cmd;
    try {
      cmd = command(edit.after_state.command);
      p = previewFor(state, details, cmd);
    } catch {
      conflict();
    }
    const m = modelFor(programId, details.timezone, p.phase);
    if (
      edit.kind !== "structure_edit" ||
      edit.after_state.kind !== "native_phase_append" ||
      !edit.operation_id.startsWith("phase-append:") ||
      !uuid.test(edit.operation_id.slice(13)) ||
      !same(edit.after_state.phase, p.phase) ||
      !same(edit.after_state.sourceModel, m) ||
      edit.before_state?.stateHash !== state.stateHash ||
      edit.after_state.previewHash !== p.previewHash ||
      edit.request_hash !==
        hash({ operationId: edit.operation_id, previewHash: p.previewHash, command: cmd })
    )
      conflict();
    const seed = initialPattern(cmd.startingPattern, cmd.microcycleDays);
    if (seed.days.length) {
      const initialRows = edit.after_state.startingRows;
      if (
        !Array.isArray(initialRows) ||
        !same(
          initialRows.map((d) => d.dayIndex),
          seed.days.map((d) => d.dayIndex),
        ) ||
        initialRows.some((d) => typeof d.id !== "string" || !d.id) ||
        new Set(initialRows.map((d) => d.id)).size !== initialRows.length
      )
        conflict();
      patternRows[p.phase.key] = { days: initialRows, tracks: [] };
      patterns[p.phase.key] = seed;
    } else if (edit.after_state.startingRows !== undefined) conflict();
    phases.push(p.phase);
    receiptHashes.push(edit.request_hash);
    models.push(m);
    receipts.push(edit);
  }
  if (["contributions", "compositions", "compositionMembers"].some((k) => source[k].length))
    conflict();
  const model = {
    modelVersion: 2,
    programKey: programId,
    timezone: details.timezone,
    cycles: models.flatMap((m) => m.cycles),
    instances: models.flatMap((m) => m.instances),
    relativeDays: phases.flatMap(
      (p) => patternModel(p, patterns[p.key] ?? emptyPattern()).relativeDays,
    ),
    tracks: phases.flatMap((p) => patternModel(p, patterns[p.key] ?? emptyPattern()).tracks),
    contributions: [],
  };
  try {
    validateModelGraph(model);
  } catch {
    conflict();
  }
  if (
    source.cycles.length !== model.cycles.length ||
    source.cycle_instances.length !== model.instances.length
  )
    conflict();
  const cs = new Map(source.cycles.map((c) => [c.key, c])),
    is = new Map(source.cycle_instances.map((i) => [i.instance_key, i]));
  for (const c of model.cycles) {
    const row = cs.get(c.key);
    if (
      !row ||
      row.kind !== c.kind ||
      row.duration_days !== c.durationDays ||
      row.position !== c.position ||
      (row.parent || "") !== (c.parentKey ? cs.get(c.parentKey)?.id : "") ||
      row.revision !== 1 ||
      (row.start_offset_days ?? 0) !== 0 ||
      row.boundary_policy !== "fixed" ||
      !same(row.objectives, c.objectives ?? []) ||
      !same(row.boundary_options, {}) ||
      !same(row.policy_overrides, {})
    )
      conflict();
  }
  for (const i of model.instances) {
    const row = is.get(i.key);
    if (
      !row ||
      row.definition !== cs.get(i.cycleKey)?.id ||
      (row.parent_instance || "") !== (i.parentKey ? is.get(i.parentKey)?.id : "") ||
      row.ordinal !== i.ordinal ||
      row.start_relative_day !== i.startRelativeDay ||
      row.end_relative_day_exclusive !== i.endRelativeDayExclusive ||
      row.definition_revision !== 1
    )
      conflict();
  }
  const appends = receipts.filter((r) => r.after_state.kind === "native_phase_append");
  for (let n = 0; n < models.length; n++) {
    const m = models[n],
      ids = [
        ...m.cycles.map((c) => cs.get(c.key).id),
        ...m.instances.map((i) => is.get(i.key).id),
        ...(appends[n].after_state.startingRows ?? []).map((d) => d.id),
      ].sort();
    if (!same([...appends[n].affected_ids].sort(), ids)) conflict();
  }
  if (
    source.relative_days.length !== model.relativeDays.length ||
    source.tracks.length !== model.tracks.length
  )
    conflict();
  for (const p of phases) {
    const pattern = patterns[p.key] ?? emptyPattern(),
      m = patternModel(p, pattern),
      ids = patternRows[p.key] ?? { days: [], tracks: [] };
    const cycle = cs.get(p.key + "-micro").id;
    for (const d of m.relativeDays) {
      const id = ids.days.find((x) => x.dayIndex === d.dayIndex)?.id,
        row = source.relative_days.find((x) => x.id === id);
      if (!row || !matches(row, dayFields(d, cycle))) conflict();
    }
    for (const t of m.tracks) {
      const evidence = ids.tracks.find((x) => x.key === t.key),
        row = source.tracks.find((x) => x.id === evidence?.id);
      if (
        !row ||
        !Number.isSafeInteger(evidence.revision) ||
        evidence.revision < 1 ||
        !matches(row, trackFields(t, cycle, evidence.revision))
      )
        conflict();
    }
  }
  return {
    state: plan(programId, details, phases, receiptHashes, patterns),
    details,
    model,
    receipts,
    patternRows,
  };
};
const owned = (db, programId, owner) => {
  const [program] = find(db, "paideuo_programs", "id = {:programId} && owner = {:owner}", {
    programId,
    owner,
  });
  if (!program) throw new NotFoundError("Program not found.");
  if (!hasDetails(db, programId, owner)) throw new NotFoundError("Draft phase plan not found.");
  if (program.getString("status") !== "draft") conflict();
  for (const table of [
    "paideuo_blocks",
    "paideuo_program_schedules",
    "paideuo_v2_schedule_anchors",
    "paideuo_v2_execution_staging",
    "paideuo_v2_execution_reservations",
    "paideuo_v2_published_executions",
    "paideuo_v2_availability",
    "paideuo_v2_composition_bindings",
    "paideuo_v2_native_authority",
    "paideuo_v2_cutover_authority",
  ]) {
    if (rows(db, table, programId, owner).length) conflict();
  }
  require("./program-model-v2-draft-authoring.cjs").assertCompatibility(db, programId);
  return audit(snapshot(db, programId, owner), programId);
};
const create = (event) => {
  const details = require("./program-model-v2-native-create.cjs").normalizeDetails(
      event.requestInfo().body,
    ),
    owner = event.auth.id;
  const operationId = "phase-details:" + details.operationId;
  let id,
    replayed = false;
  event.app.runInTransaction((db) => {
    const prior = find(
      db,
      "paideuo_v2_revisions",
      "owner = {:owner} && operation_id = {:operationId}",
      { owner, operationId },
    );
    if (prior.length > 1) conflict();
    if (prior.length) {
      id = prior[0].getString("program");
      if (
        JSON.parse(prior[0].getString("after_state") || "null")?.canonicalTransferHash ||
        prior[0].getString("request_hash") !== hash(details)
      )
        conflict();
      owned(db, id, owner);
      replayed = true;
      return;
    }
    if (
      find(db, "paideuo_programs", "owner = {:owner}", { owner }).some(
        (p) =>
          require("./program-model-v2-lifecycle.cjs").metadata(db, p).name.toLowerCase() ===
          details.name.toLowerCase(),
      )
    )
      bad("A program with that name already exists.");
    const p = new Record(db.findCollectionByNameOrId("paideuo_programs"), {
      owner,
      name: details.name,
      objective: details.objective,
      description: "",
      status: "draft",
    });
    db.save(p);
    id = p.id;
    db.save(
      new Record(db.findCollectionByNameOrId("paideuo_v2_revisions"), {
        owner,
        program: id,
        kind: "structure_edit",
        operation_id: operationId,
        request_hash: hash(details),
        before_state: { empty: true },
        after_state: { kind: "native_phase_details", details },
        affected_ids: [id],
        reason: "Create program details",
      }),
    );
    owned(db, id, owner);
  });
  return event.json(replayed ? 200 : 201, {
    id,
    status: "draft",
    modelVersion: 2,
    startLocalDate: details.startLocalDate,
    timezone: details.timezone,
    replayed,
  });
};
const read = (event) => {
  let state;
  event.app.runInTransaction((db) => {
    state = owned(db, event.request.pathValue("programId"), event.auth.id).state;
  });
  return event.json(200, state);
};
const preview = (event, transact = (fn) => event.app.runInTransaction(fn)) => {
  const cmd = command(event.requestInfo().body);
  let result;
  transact((db) => {
    const a = owned(db, event.request.pathValue("programId"), event.auth.id);
    result = previewFor(a.state, a.details, cmd);
  });
  return event.json(200, result);
};
const confirm = (event, transact = (fn) => event.app.runInTransaction(fn)) => {
  const raw = event.requestInfo().body,
    cmd = command(raw),
    programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  if (
    typeof raw.operationId !== "string" ||
    !raw.operationId.startsWith("phase-append:") ||
    !uuid.test(raw.operationId.slice(13)) ||
    typeof raw.previewHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(raw.previewHash)
  )
    bad("Confirm a current preview with a stable operation ID.");
  const fingerprint = hash({
    operationId: raw.operationId,
    previewHash: raw.previewHash,
    command: cmd,
  });
  let result,
    replayed = false;
  transact((db) => {
    const a = owned(db, programId, owner),
      prior = a.receipts.find((r) => r.operation_id === raw.operationId);
    if (prior) {
      if (prior.request_hash !== fingerprint) conflict();
      result = a.state;
      replayed = true;
      return;
    }
    const p = previewFor(a.state, a.details, cmd);
    if (p.previewHash !== raw.previewHash) conflict();
    const m = modelFor(programId, a.details.timezone, p.phase);
    validateModelGraph(m);
    createDraft(db, programId, owner, m, raw.operationId, fingerprint);
    const [receipt] = find(
      db,
      "paideuo_v2_revisions",
      "program = {:programId} && owner = {:owner} && operation_id = {:operationId}",
      { programId, owner, operationId: raw.operationId },
    );
    receipt.set("before_state", { stateHash: a.state.stateHash, sequence: a.state.revision });
    // The generic draft creator omits relative-day IDs from affected_ids.
    // Bind the actual new seed identities to the append receipt, including
    // when a later pattern edit removes or reclassifies those days.
    let startingRows;
    if (m.relativeDays.length) {
      const source = snapshot(db, programId, owner),
        cycle = source.cycles.find((c) => c.key === p.phase.key + "-micro").id;
      startingRows = source.relative_days
        .filter((d) => d.cycle === cycle)
        .map((d) => ({ dayIndex: d.day_index, id: d.id }))
        .sort((a, b) => a.dayIndex - b.dayIndex);
      receipt.set("affected_ids", [
        ...JSON.parse(receipt.getString("affected_ids")),
        ...startingRows.map((d) => d.id),
      ]);
    }
    receipt.set("after_state", {
      kind: "native_phase_append",
      phase: p.phase,
      sourceModel: m,
      command: cmd,
      previewHash: p.previewHash,
      ...(startingRows ? { startingRows } : {}),
    });
    db.save(receipt);
    result = owned(db, programId, owner).state;
  });
  return event.json(200, { ...result, replayed });
};
// Calendar review expands the audited, saved phase pattern, never an unsaved
// client model. This is a planning projection, not scheduler preflight or a
// grant of publication authority. Return one cycle at a time for long programs.
const scheduleReview = (state, cycleIndex) => {
  if (!Number.isSafeInteger(cycleIndex) || cycleIndex < 1 || cycleIndex > 520)
    bad("Select a valid cycle.");
  let count = 0,
    assignments = 0,
    unassigned = 0,
    protectedRestDays = 0,
    selected = null,
    days = 0;
  for (const phase of state.phases) {
    const pattern = state.patterns[phase.key] ?? emptyPattern(),
      byDay = new Map(pattern.days.map((d) => [d.dayIndex, d]));
    const bySession = new Map(pattern.tracks.flatMap((t) => t.workoutKeys.map((key) => [key, t])));
    for (let ordinal = 1; ordinal <= phase.repeatCount; ordinal++) {
      count++;
      const visible = count === cycleIndex,
        reviewDays = [];
      for (let i = 1; i <= phase.microcycleDays; i++) {
        days++;
        const day = byDay.get(i),
          sessions = [];
        if (day?.protectedRest) protectedRestDays++;
        for (const w of day?.workouts ?? []) {
          const track = bySession.get(w.key);
          if (!track) {
            unassigned++;
            if (visible)
              sessions.push({
                key: w.key,
                title: w.title,
                track: null,
                priority: w.priority ?? "required",
                ...(w.trainingPeriod !== undefined ? { trainingPeriod: w.trainingPeriod } : {}),
                durationMinutes: w.durationMinutes ?? null,
                ...(w.durationMaxMinutes !== undefined
                  ? { durationMaxMinutes: w.durationMaxMinutes }
                  : {}),
              });
            continue;
          }
          const repeats = track.repeatAssignments?.find((r) => r.workoutKey === w.key)?.ordinals;
          if (repeats && !repeats.includes(ordinal)) continue;
          assignments++;
          if (visible)
            sessions.push({
              key: w.key,
              title: w.title,
              track: track.name,
              priority: w.priority ?? "required",
              ...(w.trainingPeriod !== undefined ? { trainingPeriod: w.trainingPeriod } : {}),
              durationMinutes: w.durationMinutes ?? null,
              ...(w.durationMaxMinutes !== undefined
                ? { durationMaxMinutes: w.durationMaxMinutes }
                : {}),
            });
        }
        if (visible)
          reviewDays.push({
            date: offset(phase.startLocalDate, (ordinal - 1) * phase.microcycleDays + i - 1),
            dayIndex: i,
            kind: day?.kind ?? "unplanned",
            protectedRest: day?.protectedRest ?? false,
            sessions,
          });
      }
      if (visible)
        selected = {
          index: cycleIndex,
          phaseKey: phase.key,
          phaseName: phase.name,
          ordinal,
          days: reviewDays,
          startLocalDate: reviewDays[0].date,
          endLocalDate: reviewDays[reviewDays.length - 1].date,
        };
    }
  }
  if (cycleIndex > Math.max(1, count)) bad("Select a cycle within the saved program.");
  return {
    kind: "phase_schedule_review",
    programId: state.programId,
    stateHash: state.stateHash,
    revision: state.revision,
    timezone: state.timezone,
    startLocalDate: state.startLocalDate,
    endLocalDate: state.endLocalDate,
    counts: { microcycles: count, assignments, days, unassigned, protectedRestDays },
    cycle: selected,
    draftSaved: true,
    published: false,
    previewHash: hash({ stateHash: state.stateHash, kind: "phase_schedule_review", cycleIndex }),
  };
};
const previewSchedule = (event) => {
  const raw = event.requestInfo().body;
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    Object.keys(raw).join(",") !== "cycleIndex"
  )
    bad("Select a cycle.");
  let review;
  event.app.runInTransaction((db) => {
    const programId = event.request.pathValue("programId"),
      owner = event.auth.id;
    const publication = require("./program-model-v2-phase-publication.cjs");
    const { canonical, draft, preview: evaluated } = publication.currentDraft(db, programId, owner);
    review = {
      ...(canonical ? require("./program-model-v2-draft-authoring.cjs").scheduleReview(canonical, raw.cycleIndex) : scheduleReview(draft.state, raw.cycleIndex)),
      publicationReady: evaluated.publicationReady,
      blockers: evaluated.blockers,
      publicationPreviewHash: evaluated.publicationPreviewHash,
      placementPolicy: evaluated.policy,
    };
  });
  return event.json(200, review);
};
const previewPattern = (event, transact = (fn) => event.app.runInTransaction(fn)) => {
  const cmd = patternCommand(event.requestInfo().body);
  let p;
  transact((db) => {
    p = patternFor(owned(db, event.request.pathValue("programId"), event.auth.id).state, cmd);
    assertReferences(db, event.auth.id, [cmd]);
  });
  return event.json(200, p);
};
const confirmPattern = (event, transact = (fn) => event.app.runInTransaction(fn)) => {
  const raw = event.requestInfo().body,
    cmd = patternCommand(raw),
    programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  if (
    typeof raw.operationId !== "string" ||
    !raw.operationId.startsWith("phase-pattern:") ||
    !uuid.test(raw.operationId.slice(14)) ||
    !/^[a-f0-9]{64}$/.test(raw.previewHash ?? "")
  )
    bad("Confirm the current phase pattern preview.");
  const requestHash = hash({
    operationId: raw.operationId,
    previewHash: raw.previewHash,
    command: cmd,
  });
  let result,
    replayed = false;
  transact((db) => {
    const a = owned(db, programId, owner),
      prior = a.receipts.find((r) => r.operation_id === raw.operationId);
    if (prior) {
      if (prior.request_hash !== requestHash) conflict();
      result = a.state;
      replayed = true;
      return;
    }
    const p = patternFor(a.state, cmd);
    if (raw.previewHash !== p.previewHash) conflict();
    assertReferences(db, owner, [cmd]);
    const phase = a.state.phases.find((x) => x.key === cmd.phaseKey),
      m = patternModel(phase, cmd),
      before = a.patternRows[phase.key] ?? { days: [], tracks: [] };
    const source = snapshot(db, programId, owner),
      cycle = source.cycles.find((c) => c.key === phase.key + "-micro").id;
    const upsert = (table, old, fields) => {
      const row = old
        ? db.findRecordById(table, old.id)
        : new Record(db.findCollectionByNameOrId(table), { program: programId, owner });
      for (const [field, value] of Object.entries(fields)) row.set(field, value);
      db.save(row);
      return row.id;
    };
    const after = {
      days: m.relativeDays.map((d) => ({
        dayIndex: d.dayIndex,
        id: upsert(
          "paideuo_v2_relative_days",
          before.days.find((x) => x.dayIndex === d.dayIndex),
          dayFields(d, cycle),
        ),
      })),
      tracks: m.tracks.map((t) => {
        const old = before.tracks.find((x) => x.key === t.key),
          revision = old ? old.revision + 1 : 1;
        return {
          key: t.key,
          revision,
          id: upsert("paideuo_v2_tracks", old, trackFields(t, cycle, revision)),
        };
      }),
    };
    for (const [key, table] of [
      ["days", "paideuo_v2_relative_days"],
      ["tracks", "paideuo_v2_tracks"],
    ])
      for (const old of before[key])
        if (!after[key].some((x) => x.id === old.id)) db.delete(db.findRecordById(table, old.id));
    const affected = [
      ...new Set(
        [...before.days, ...before.tracks, ...after.days, ...after.tracks].map((x) => x.id),
      ),
    ].sort();
    db.save(
      new Record(db.findCollectionByNameOrId("paideuo_v2_revisions"), {
        owner,
        program: programId,
        kind: "structure_edit",
        operation_id: raw.operationId,
        request_hash: requestHash,
        before_state: { stateHash: a.state.stateHash, sequence: a.state.revision },
        after_state: {
          kind: "native_phase_pattern",
          command: cmd,
          rows: after,
          previewHash: p.previewHash,
        },
        affected_ids: affected,
        reason: "Edit independent phase training pattern",
      }),
    );
    result = owned(db, programId, owner).state;
  });
  return event.json(200, { ...result, replayed });
};
module.exports = {
  create,
  read,
  preview,
  confirm,
  hasDetails,
  audit,
  owned,
  previewPattern,
  confirmPattern,
  previewSchedule,
};

