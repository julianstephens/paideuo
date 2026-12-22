/* oxlint-disable import/no-commonjs */
// Draft-only relative-day classification. No prescriptions, contributions,
// schedule, execution identities or runtime authority are written here.
const { serialize, validateModelGraph } = require("./program-model-v2-domain.cjs");
const { hydrateV2Graph } = require("./program-model-v2-hydrate.cjs");
const { snapshot } = require("./program-model-v2.cjs");
const hierarchy = require("./program-model-v2-cycle-structure.cjs");
const hash = (x) => $security.sha256(serialize(x));
const same = (a, b) => serialize(a) === serialize(b);
const conflict = () => {
  throw new ApiError(409, "Relative-day structure requires reconciliation or a new preview.");
};
const invalid = () => {
  throw new BadRequestError(
    "Choose unique relative days within the microcycle and valid day types.",
  );
};
const dayKind = new Set(["training", "mixed", "rest"]);
const nativeDayReceipt = (r) =>
  r?.kind === "structure_edit" && r.after_state?.kind === "native_relative_days";
const ordered = (xs) => [...xs].sort((a, b) => a.dayIndex - b.dayIndex);
const normalized = (raw) => {
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    Object.keys(raw).some((k) => !["cycleKey", "days", "operationId", "previewHash"].includes(k)) ||
    typeof raw.cycleKey !== "string" ||
    !Array.isArray(raw.days) ||
    raw.days.length > 365
  )
    invalid();
  const days = raw.days.map((d) => {
    if (
      !d ||
      typeof d !== "object" ||
      Array.isArray(d) ||
      Object.keys(d).sort().join(",") !== "dayIndex,kind,protectedRest" ||
      !Number.isSafeInteger(d.dayIndex) ||
      d.dayIndex < 1 ||
      d.dayIndex > 365 ||
      !dayKind.has(d.kind) ||
      typeof d.protectedRest !== "boolean" ||
      (d.protectedRest && d.kind !== "rest")
    )
      invalid();
    return { dayIndex: d.dayIndex, kind: d.kind, protectedRest: d.protectedRest };
  });
  if (new Set(days.map((d) => d.dayIndex)).size !== days.length) invalid();
  return { cycleKey: raw.cycleKey, days: ordered(days) };
};
const classification = (d) => ({
  dayIndex: d.dayIndex,
  kind: d.kind,
  protectedRest: d.protectedRest,
});
const recordDays = (source, micro) =>
  ordered(
    source.relative_days.map((d) => {
      if (
        d.cycle !== micro.id ||
        !d.id ||
        d.recovery_assignment != null ||
        !same(d.prescriptions ?? [], [])
      )
        conflict();
      return {
        id: d.id,
        dayIndex: d.day_index,
        kind: d.day_kind,
        protectedRest: Boolean(d.protected_rest),
      };
    }),
  );
const eligible = (source) =>
  Array.isArray(source.revisions) &&
  source.revisions.some(hierarchy.nativeInitial) &&
  source.cycles.filter((c) => c.kind === "micro").length === 1 &&
  ["tracks", "contributions", "compositions"].every(
    (k) => Array.isArray(source[k]) && source[k].length === 0,
  );
const checkRows = (rows, micro) => {
  if (
    !Array.isArray(rows) ||
    rows.some(
      (d) =>
        !d ||
        typeof d.id !== "string" ||
        !d.id ||
        !Number.isSafeInteger(d.dayIndex) ||
        d.dayIndex < 1 ||
        d.dayIndex > micro.duration ||
        !dayKind.has(d.kind) ||
        typeof d.protectedRest !== "boolean" ||
        (d.protectedRest && d.kind !== "rest"),
    ) ||
    new Set(rows.map((d) => d.id)).size !== rows.length ||
    new Set(rows.map((d) => d.dayIndex)).size !== rows.length ||
    !same(rows, ordered(rows))
  )
    conflict();
};
const changed = (before, cmd) =>
  Array.from(new Set([...before.map((d) => d.dayIndex), ...cmd.days.map((d) => d.dayIndex)]))
    .sort((a, b) => a - b)
    .flatMap((dayIndex) => {
      const old = before.find((d) => d.dayIndex === dayIndex),
        next = cmd.days.find((d) => d.dayIndex === dayIndex);
      const left = old ? classification(old) : null,
        right = next ?? null;
      return same(left, right) ? [] : [{ dayIndex, before: left, after: right }];
    });
const affected = (before, after, cmd) =>
  [
    ...new Set(
      changed(before, cmd).flatMap((c) =>
        [
          before.find((d) => d.dayIndex === c.dayIndex)?.id,
          after.find((d) => d.dayIndex === c.dayIndex)?.id,
        ].filter(Boolean),
      ),
    ),
  ].sort();
const checkTransition = (before, after, cmd, micro) => {
  checkRows(before, micro);
  checkRows(after, micro);
  if (
    !same(after.map(classification), cmd.days) ||
    after.some((d) => {
      const old = before.find((x) => x.dayIndex === d.dayIndex);
      return old ? old.id !== d.id : before.some((x) => x.id === d.id);
    })
  )
    conflict();
};
const plan = (programId, anchor, structureHash, sequence, before, cmd, micro, instances) => {
  if (cmd.cycleKey !== micro.key || cmd.days.some((d) => d.dayIndex > micro.duration)) invalid();
  const changes = changed(before, cmd);
  if (!changes.length) throw new BadRequestError("Make a relative-day change before previewing.");
  const dateAt = (relative) =>
    new Date(Date.parse(anchor.startLocalDate + "T00:00:00Z") + (relative - 1) * 86400000)
      .toISOString()
      .slice(0, 10);
  return {
    programId,
    cycleKey: cmd.cycleKey,
    durationDays: micro.duration,
    instanceCount: instances.length,
    command: cmd,
    previewHash: hash({ programId, anchor, structureHash, sequence, before, command: cmd }),
    changes: changes.map((c) => ({
      ...c,
      firstDate: dateAt(instances[0].start + c.dayIndex - 1),
      lastDate: dateAt(instances[instances.length - 1].start + c.dayIndex - 1),
    })),
    affectedOccurrences: changes.length * instances.length,
  };
};
// Explicit receipt sequence, rather than timestamp ordering, distinguishes
// successive day edits made close together. The hierarchy audit remains intact.
const auditDaysBase = (source, programId, liveAnchor) => {
  if (!eligible(source)) conflict();
  const initialRows = source.revisions.filter(hierarchy.nativeInitial);
  const wraps = source.revisions.filter(
    (r) => r.kind === "structure_edit" && r.after_state?.kind === "native_cycle_hierarchy",
  );
  const edits = source.revisions
    .filter(nativeDayReceipt)
    .sort((a, b) => a.before_state?.sequence - b.before_state?.sequence);
  if (
    initialRows.length !== 1 ||
    wraps.length > 1 ||
    source.revisions.length !== 1 + wraps.length + edits.length
  )
    conflict();
  const initial = initialRows[0];
  const anchor = liveAnchor ?? edits[0]?.before_state?.anchor ?? wraps[0]?.before_state?.anchor;
  if (!anchor || anchor.programId !== programId || anchor.revision !== 1) conflict();
  const shape = hierarchy.structure(source),
    structureHash = hash(shape),
    micro = shape.cycles.find((c) => c.kind === "micro");
  const instances = shape.instances
    .filter((i) => i.definition === micro.id)
    .sort((a, b) => a.start - b.start);
  if (!instances.length || initial.after_state.sourceModel.relativeDays?.length !== 0) conflict();
  const receipts = [];
  if (wraps.length) {
    if (!same(wraps[0].before_state.anchor, anchor)) conflict();
    receipts.push(
      hierarchy.auditStructure({ ...source, revisions: [initial, wraps[0]] }, programId),
    );
  } else hierarchy.assertInitial(shape, initial, anchor);
  let before = [];
  for (const [index, edit] of edits.entries()) {
    const prior = edit.before_state,
      after = edit.after_state?.days;
    let cmd;
    try {
      cmd = normalized(edit.after_state?.command);
    } catch {
      conflict();
    }
    if (
      !prior ||
      prior.sequence !== index + 1 ||
      !same(prior.anchor, anchor) ||
      prior.structureHash !== structureHash ||
      !same(prior.days, before) ||
      !Array.isArray(after) ||
      !Array.isArray(edit.affected_ids) ||
      typeof edit.operation_id !== "string" ||
      !/^relative-days:[0-9a-f-]{36}$/i.test(edit.operation_id)
    )
      conflict();
    checkTransition(before, after, cmd, micro);
    const preview = plan(
      programId,
      anchor,
      structureHash,
      index + 1,
      before,
      cmd,
      micro,
      instances,
    );
    if (
      edit.after_state.previewHash !== preview.previewHash ||
      edit.request_hash !==
        hash({ operationId: edit.operation_id, previewHash: preview.previewHash, command: cmd }) ||
      !same([...edit.affected_ids].sort(), affected(before, after, cmd))
    )
      conflict();
    receipts.push({
      operationId: edit.operation_id,
      requestHash: edit.request_hash,
      kind: "structure_edit",
      previewHash: preview.previewHash,
      sequence: index + 1,
      command: cmd,
    });
    before = after;
  }
  const current = recordDays(source, micro);
  checkRows(current, micro);
  if (!same(current, before)) conflict();
  return {
    receipts,
    sequence: edits.length + 1,
    days: current,
    structureHash,
    anchor,
    micro,
    instances,
  };
};
const hasWorkouts = (source) =>
  source.revisions.some((r) =>
    ["native_day_workouts", "native_cycle_tracks"].includes(r.after_state?.kind),
  );
const auditDays = (source, programId, liveAnchor) =>
  hasWorkouts(source)
    ? require("./program-model-v2-workout-authoring.cjs").auditWorkouts(
        source,
        programId,
        liveAnchor,
      ).dayState
    : auditDaysBase(source, programId, liveAnchor);
const preview = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id,
    cmd = normalized(event.requestInfo().body);
  let result;
  event.app.runInTransaction((db) => {
    const { source, anchor } = hierarchy.owned(db, programId, owner);
    if (hasWorkouts(source)) conflict();
    const state = auditDays(source, programId, anchor);
    result = plan(
      programId,
      anchor,
      state.structureHash,
      state.sequence,
      state.days,
      cmd,
      state.micro,
      state.instances,
    );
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
    !/^relative-days:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(raw.operationId) ||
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
    const state = auditDays(source, programId, anchor);
    const prior = source.revisions.find((r) => r.operation_id === raw.operationId);
    if (prior) {
      if (!nativeDayReceipt(prior) || prior.request_hash !== requestHash) conflict();
      result = plan(
        programId,
        anchor,
        state.structureHash,
        prior.before_state.sequence,
        prior.before_state.days,
        cmd,
        state.micro,
        state.instances,
      );
      replayed = true;
      return;
    }
    if (hasWorkouts(source)) conflict();
    const p = plan(
      programId,
      anchor,
      state.structureHash,
      state.sequence,
      state.days,
      cmd,
      state.micro,
      state.instances,
    );
    if (raw.previewHash !== p.previewHash) conflict();
    const save = (table, fields) => {
      const row = new Record(db.findCollectionByNameOrId(table), {
        owner,
        program: programId,
        ...fields,
      });
      db.save(row);
      return row;
    };
    for (const change of p.changes) {
      const old = state.days.find((d) => d.dayIndex === change.dayIndex),
        next = change.after;
      if (old) {
        const row = db.findRecordById("paideuo_v2_relative_days", old.id);
        if (!next) db.delete(row);
        else {
          row.set("day_kind", next.kind);
          row.set("protected_rest", next.protectedRest);
          db.save(row);
        }
      } else
        save("paideuo_v2_relative_days", {
          cycle: state.micro.id,
          day_index: next.dayIndex,
          day_kind: next.kind,
          protected_rest: next.protectedRest,
          recovery_assignment: null,
          prescriptions: [],
        });
    }
    const current = snapshot(db, programId, owner),
      after = recordDays(current, state.micro);
    checkTransition(state.days, after, cmd, state.micro);
    validateModelGraph(hydrateV2Graph(current, programId));
    save("paideuo_v2_revisions", {
      operation_id: raw.operationId,
      request_hash: requestHash,
      kind: "structure_edit",
      before_state: {
        anchor,
        structureHash: state.structureHash,
        sequence: state.sequence,
        days: state.days,
      },
      after_state: {
        kind: "native_relative_days",
        days: after,
        command: cmd,
        previewHash: p.previewHash,
      },
      affected_ids: affected(state.days, after, cmd),
      reason: "Edit native relative-day pattern",
    });
    auditDays(snapshot(db, programId, owner), programId, anchor);
    result = p;
  });
  return event.json(200, { ...result, replayed });
};
module.exports = {
  preview,
  confirm,
  eligible,
  auditDays,
  auditDaysBase,
  nativeDayReceipt,
  normalized,
};
