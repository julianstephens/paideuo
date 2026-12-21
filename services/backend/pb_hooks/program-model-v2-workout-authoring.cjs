/* oxlint-disable import/no-commonjs */
// Draft-only workout intentions. The separate track authoring transaction
// binds these to rules; unbound workouts remain hard composition conflicts.
const { serialize, validateModelGraph } = require("./program-model-v2-domain.cjs");
const { hydrateV2Graph } = require("./program-model-v2-hydrate.cjs");
const { snapshot } = require("./program-model-v2.cjs");
const hierarchy = require("./program-model-v2-cycle-structure.cjs");
const days = require("./program-model-v2-relative-day-authoring.cjs");
const hash = (x) => $security.sha256(serialize(x));
const same = (a, b) => serialize(a) === serialize(b);
const conflict = () => {
  throw new ApiError(409, "Workout prescriptions require reconciliation or a new preview.");
};
const invalid = () => {
  throw new BadRequestError(
    "Choose a classified training or mixed day and valid distinct workout titles and keys.",
  );
};
const keyPattern = /^session-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const operationPattern = /^workouts:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const receipt = (r) =>
  r?.kind === "structure_edit" && r.after_state?.kind === "native_day_workouts";
const normalizeList = (list) => {
  if (!Array.isArray(list) || list.length > 12) invalid();
  const result = list.map((p) => {
    if (
      !p ||
      typeof p !== "object" ||
      Array.isArray(p) ||
      Object.keys(p).sort().join(",") !== "key,notes,title,type" ||
      typeof p.key !== "string" ||
      !keyPattern.test(p.key) ||
      p.type !== "workout" ||
      typeof p.title !== "string" ||
      !p.title.trim() ||
      p.title.trim().length > 100 ||
      typeof p.notes !== "string" ||
      p.notes.trim().length > 1000
    )
      invalid();
    return { key: p.key, type: "workout", title: p.title.trim(), notes: p.notes.trim() };
  });
  if (new Set(result.map((p) => p.key)).size !== result.length) invalid();
  return result;
};
const normalized = (raw) => {
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    Object.keys(raw).some(
      (k) => !["cycleKey", "dayIndex", "workouts", "operationId", "previewHash"].includes(k),
    ) ||
    typeof raw.cycleKey !== "string" ||
    !Number.isSafeInteger(raw.dayIndex) ||
    raw.dayIndex < 1
  )
    invalid();
  return { cycleKey: raw.cycleKey, dayIndex: raw.dayIndex, workouts: normalizeList(raw.workouts) };
};
const canTrain = (d) => d && !d.protectedRest && ["training", "mixed"].includes(d.kind);
const emptyFor = (state) => state.days.map((d) => ({ dayIndex: d.dayIndex, workouts: [] }));
const currentFor = (source, state) =>
  state.days.map((d) => {
    const row = source.relative_days.find((r) => r.id === d.id);
    if (!row) conflict();
    const raw = row.prescriptions ?? [];
    let workouts;
    try {
      workouts = normalizeList(raw);
    } catch {
      conflict();
    }
    if (!same(raw, workouts) || (!canTrain(d) && workouts.length)) conflict();
    return { dayIndex: d.dayIndex, workouts };
  });
const plan = (programId, state, sequence, before, cmd) => {
  const day = state.days.find((d) => d.dayIndex === cmd.dayIndex);
  if (cmd.cycleKey !== state.micro.key || !canTrain(day)) invalid();
  const previous = before.find((d) => d.dayIndex === cmd.dayIndex)?.workouts;
  if (!previous) conflict();
  if (same(previous, cmd.workouts))
    throw new BadRequestError("Make a workout change before previewing.");
  const otherKeys = new Set(
    before.filter((d) => d.dayIndex !== cmd.dayIndex).flatMap((d) => d.workouts.map((p) => p.key)),
  );
  if (cmd.workouts.some((p) => otherKeys.has(p.key))) invalid();
  const dateAt = (relative) =>
    new Date(Date.parse(state.anchor.startLocalDate + "T00:00:00Z") + (relative - 1) * 86400000)
      .toISOString()
      .slice(0, 10);
  const previewHash = hash({
    programId,
    anchor: state.anchor,
    structureHash: state.structureHash,
    dayReceipts: state.receipts,
    days: state.days,
    sequence,
    before,
    command: cmd,
  });
  return {
    programId,
    command: cmd,
    previewHash,
    before: previous,
    after: cmd.workouts,
    repeatCount: state.instances.length,
    firstDate: dateAt(state.instances[0].start + cmd.dayIndex - 1),
    lastDate: dateAt(state.instances[state.instances.length - 1].start + cmd.dayIndex - 1),
  };
};
const next = (before, cmd) =>
  before.map((d) =>
    d.dayIndex === cmd.dayIndex ? { dayIndex: d.dayIndex, workouts: cmd.workouts } : d,
  );
const auditWorkoutsBase = (source, programId, liveAnchor) => {
  if (!source.revisions.some(days.nativeDayReceipt)) conflict();
  // Re-audit the earlier day and hierarchy chain against actual row IDs and
  // classifications; only the separately audited prescription field is projected out.
  const baseline = {
    ...source,
    revisions: source.revisions.filter((r) => !receipt(r)),
    relative_days: source.relative_days.map((r) => ({ ...r, prescriptions: [] })),
  };
  const dayState = days.auditDaysBase(baseline, programId, liveAnchor);
  const edits = source.revisions
    .filter(receipt)
    .sort((a, b) => a.before_state?.sequence - b.before_state?.sequence);
  let before = emptyFor(dayState);
  const receipts = [...dayState.receipts],
    used = new Set(receipts.map((r) => r.operationId));
  for (const [i, r] of edits.entries()) {
    const prior = r.before_state,
      after = r.after_state;
    let cmd, p;
    try {
      cmd = normalized(after.command);
      p = plan(programId, dayState, i + 1, before, cmd);
    } catch {
      conflict();
    }
    const row = dayState.days.find((d) => d.dayIndex === cmd.dayIndex);
    if (
      !prior ||
      prior.sequence !== i + 1 ||
      !same(prior.anchor, dayState.anchor) ||
      !same(prior.workouts, before) ||
      typeof r.operation_id !== "string" ||
      !operationPattern.test(r.operation_id) ||
      used.has(r.operation_id) ||
      !same(r.affected_ids, [row.id]) ||
      after.previewHash !== p.previewHash ||
      r.request_hash !==
        hash({ operationId: r.operation_id, previewHash: p.previewHash, command: cmd }) ||
      !same(after.workouts, next(before, cmd))
    )
      conflict();
    receipts.push({
      operationId: r.operation_id,
      requestHash: r.request_hash,
      kind: "structure_edit",
      previewHash: p.previewHash,
      sequence: i + 1,
      command: cmd,
    });
    used.add(r.operation_id);
    before = after.workouts;
  }
  if (!same(before, currentFor(source, dayState))) conflict();
  return { dayState, receipts, workouts: before, sequence: edits.length + 1 };
};
const hasTracks = (source) =>
  source.revisions.some((r) => r.after_state?.kind === "native_cycle_tracks");
const auditWorkouts = (source, programId, liveAnchor) =>
  hasTracks(source)
    ? require("./program-model-v2-track-authoring.cjs").auditTracks(source, programId, liveAnchor)
        .workoutState
    : auditWorkoutsBase(source, programId, liveAnchor);
const preview = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id,
    cmd = normalized(event.requestInfo().body);
  let result;
  event.app.runInTransaction((db) => {
    const { source, anchor } = hierarchy.owned(db, programId, owner);
    if (hasTracks(source)) conflict();
    const state = auditWorkouts(source, programId, anchor);
    result = plan(programId, state.dayState, state.sequence, state.workouts, cmd);
  });
  return event.json(200, result);
};
const confirm = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id,
    raw = event.requestInfo().body,
    cmd = normalized(raw);
  if (
    typeof raw.operationId !== "string" ||
    !operationPattern.test(raw.operationId) ||
    typeof raw.previewHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(raw.previewHash)
  )
    invalid();
  const requestHash = hash({
    operationId: raw.operationId,
    previewHash: raw.previewHash,
    command: cmd,
  });
  let result,
    replayed = false;
  event.app.runInTransaction((db) => {
    const { source, anchor } = hierarchy.owned(db, programId, owner);
    const state = auditWorkouts(source, programId, anchor);
    const prior = source.revisions.find((r) => r.operation_id === raw.operationId);
    if (prior) {
      if (!receipt(prior) || prior.request_hash !== requestHash) conflict();
      result = plan(
        programId,
        state.dayState,
        prior.before_state.sequence,
        prior.before_state.workouts,
        cmd,
      );
      replayed = true;
      return;
    }
    if (hasTracks(source)) conflict();
    const p = plan(programId, state.dayState, state.sequence, state.workouts, cmd);
    if (p.previewHash !== raw.previewHash) conflict();
    const day = state.dayState.days.find((d) => d.dayIndex === cmd.dayIndex);
    const row = db.findRecordById("paideuo_v2_relative_days", day.id);
    row.set("prescriptions", cmd.workouts);
    db.save(row);
    validateModelGraph(hydrateV2Graph(snapshot(db, programId, owner), programId));
    const edit = new Record(db.findCollectionByNameOrId("paideuo_v2_revisions"), {
      owner,
      program: programId,
      operation_id: raw.operationId,
      request_hash: requestHash,
      kind: "structure_edit",
      before_state: { anchor, sequence: state.sequence, workouts: state.workouts },
      after_state: {
        kind: "native_day_workouts",
        command: cmd,
        previewHash: p.previewHash,
        workouts: next(state.workouts, cmd),
      },
      affected_ids: [day.id],
      reason: "Edit native relative-day workout intentions",
    });
    db.save(edit);
    auditWorkouts(snapshot(db, programId, owner), programId, anchor);
    result = p;
  });
  return event.json(200, { ...result, replayed });
};
module.exports = { preview, confirm, auditWorkouts, auditWorkoutsBase, receipt, normalizeList };
