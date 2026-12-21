/* oxlint-disable import/no-commonjs */
// Native draft cycle-relative tracks. Only source rules and explicit bindings
// are written; contributions, publication and execution are not materialized.
const { serialize, validateModelGraph } = require("./program-model-v2-domain.cjs");
const { hydrateV2Graph } = require("./program-model-v2-hydrate.cjs");
const { snapshot } = require("./program-model-v2.cjs");
const hierarchy = require("./program-model-v2-cycle-structure.cjs");
const workouts = require("./program-model-v2-workout-authoring.cjs");
const hash = (x) => $security.sha256(serialize(x));
const same = (a, b) => serialize(a) === serialize(b);
const conflict = () => {
  throw new ApiError(409, "Programming tracks require reconciliation or a new preview.");
};
const invalid = () => {
  throw new BadRequestError(
    "Choose distinct named tracks with unique assignments to existing draft workouts.",
  );
};
const trackKey = /^track-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const workoutKey = /^session-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const operation = /^tracks:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const digest = /^[a-f0-9]{64}$/;
const receipt = (r) =>
  r?.kind === "structure_edit" && r.after_state?.kind === "native_cycle_tracks";
const ordered = (xs) => [...xs].sort((a, b) => a.key.localeCompare(b.key));
const normalized = (raw) => {
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    Object.keys(raw).some(
      (k) => !["cycleKey", "tracks", "dayEdit", "operationId", "previewHash"].includes(k),
    ) ||
    typeof raw.cycleKey !== "string" ||
    !Array.isArray(raw.tracks) ||
    raw.tracks.length > 24
  )
    invalid();
  const tracks = raw.tracks.map((t) => {
    if (
      !t ||
      typeof t !== "object" ||
      Array.isArray(t) ||
      Object.keys(t).some(
        (k) => !["key", "name", "workoutKeys", "repeatAssignments"].includes(k),
      ) ||
      typeof t.key !== "string" ||
      !trackKey.test(t.key) ||
      typeof t.name !== "string" ||
      !t.name.trim() ||
      t.name.trim().length > 100 ||
      !Array.isArray(t.workoutKeys) ||
      t.workoutKeys.length > 4380 ||
      t.workoutKeys.some((k) => typeof k !== "string" || !workoutKey.test(k))
    )
      invalid();
    const repeats = t.repeatAssignments;
    if (
      Object.hasOwn(t, "repeatAssignments") &&
      (!Array.isArray(repeats) || !repeats.length || repeats.length > t.workoutKeys.length)
    )
      invalid();
    const repeatAssignments = (repeats ?? [])
      .map((r) => {
        if (
          !r ||
          typeof r !== "object" ||
          Array.isArray(r) ||
          Object.keys(r).sort().join(",") !== "ordinals,workoutKey" ||
          !t.workoutKeys.includes(r.workoutKey) ||
          !Array.isArray(r.ordinals) ||
          !r.ordinals.length ||
          r.ordinals.length > 520 ||
          r.ordinals.some((n) => !Number.isSafeInteger(n) || n < 1 || n > 520) ||
          new Set(r.ordinals).size !== r.ordinals.length
        )
          invalid();
        return { workoutKey: r.workoutKey, ordinals: [...r.ordinals].sort((a, b) => a - b) };
      })
      .sort((a, b) => a.workoutKey.localeCompare(b.workoutKey));
    if (new Set(repeatAssignments.map((r) => r.workoutKey)).size !== repeatAssignments.length)
      invalid();
    return {
      key: t.key,
      name: t.name.trim(),
      workoutKeys: [...t.workoutKeys].sort(),
      ...(repeatAssignments.length ? { repeatAssignments } : {}),
    };
  });
  const assigned = tracks.flatMap((t) => t.workoutKeys);
  if (
    new Set(tracks.map((t) => t.key)).size !== tracks.length ||
    new Set(tracks.map((t) => t.name.toLowerCase())).size !== tracks.length ||
    new Set(assigned).size !== assigned.length
  )
    invalid();
  let dayEdit;
  if (Object.hasOwn(raw, "dayEdit")) {
    const d = raw.dayEdit;
    if (
      !d ||
      typeof d !== "object" ||
      Object.keys(d).sort().join(",") !== "dayIndex,workouts" ||
      !Number.isSafeInteger(d.dayIndex) ||
      d.dayIndex < 1 ||
      d.dayIndex > 365
    )
      invalid();
    dayEdit = { dayIndex: d.dayIndex, workouts: workouts.normalizeList(d.workouts) };
  }
  return { cycleKey: raw.cycleKey, tracks: ordered(tracks), ...(dayEdit ? { dayEdit } : {}) };
};
// Omission keeps all historical commands, state and receipt hashes unchanged.
const logical = (rows) =>
  rows.map(({ key, name, workoutKeys, repeatAssignments }) => ({
    key,
    name,
    workoutKeys,
    ...(repeatAssignments ? { repeatAssignments } : {}),
  }));
const catalog = (state) =>
  state.workouts.flatMap((d) => d.workouts.map((p) => ({ ...p, dayIndex: d.dayIndex })));
const assignments = (tracks) =>
  new Map(tracks.flatMap((t) => t.workoutKeys.map((key) => [key, t])));
const selected = (t, key) => t.repeatAssignments?.find((r) => r.workoutKey === key)?.ordinals;
const active = (t, key, ordinal) => selected(t, key)?.includes(ordinal) ?? true;
const dateAt = (state, instance, day) =>
  new Date(
    Date.parse(state.dayState.anchor.startLocalDate + "T00:00:00Z") +
      (instance.start + day - 2) * 86400000,
  )
    .toISOString()
    .slice(0, 10);
const afterWorkouts = (state, cmd) => {
  if (!cmd.dayEdit) return state;
  const { dayIndex, workouts: list } = cmd.dayEdit;
  const day = state.dayState.days.find((d) => d.dayIndex === dayIndex);
  if (
    !day ||
    day.protectedRest ||
    !["training", "mixed"].includes(day.kind) ||
    list.some((w) => catalog(state).some((old) => old.key === w.key && old.dayIndex !== dayIndex))
  )
    invalid();
  return {
    ...state,
    workouts: state.workouts.map((d) =>
      d.dayIndex === dayIndex ? { dayIndex, workouts: list } : d,
    ),
  };
};
const plan = (programId, state, sequence, before, cmd) => {
  const next = afterWorkouts(state, cmd),
    known = catalog(next);
  if (
    cmd.cycleKey !== state.dayState.micro.key ||
    cmd.tracks.some((t) => t.workoutKeys.some((k) => !known.some((w) => w.key === k)))
  )
    invalid();
  const ordinals = new Set(state.dayState.instances.map((i) => i.ordinal));
  if (
    cmd.tracks.some((t) =>
      t.repeatAssignments?.some((r) => r.ordinals.some((n) => !ordinals.has(n))),
    )
  )
    invalid();
  if (same(logical(before), cmd.tracks) && same(state.workouts, next.workouts))
    throw new BadRequestError("Make a track change before previewing.");
  const bound = cmd.tracks.reduce((n, t) => n + t.workoutKeys.length, 0);
  return {
    programId,
    command: cmd,
    previewHash: hash({
      programId,
      anchor: state.dayState.anchor,
      workoutReceipts: state.receipts,
      days: state.dayState.days,
      workouts: state.workouts,
      sequence,
      before,
      command: cmd,
    }),
    before: logical(before),
    after: cmd.tracks,
    boundWorkouts: bound,
    unboundWorkouts: known.length - bound,
    repeatCount: state.dayState.instances.length,
    ...(cmd.dayEdit
      ? {
          beforeWorkouts: state.workouts.find((d) => d.dayIndex === cmd.dayEdit.dayIndex).workouts,
          afterWorkouts: cmd.dayEdit.workouts,
        }
      : {}),
  };
};
const transition = (before, cmd, ids, ws, next) =>
  cmd.tracks.map((t) => {
    const old = before.find((r) => r.key === t.key);
    const id = old?.id ?? ids.get(t.key);
    if (typeof id !== "string" || !id) conflict();
    return {
      ...t,
      id,
      revision: old
        ? old.revision +
          (same(fieldsFor(old, ws), fieldsFor({ ...t, revision: old.revision }, next)) ? 0 : 1)
        : 1,
    };
  });
const fieldsFor = (t, state) => {
  const entries = catalog(state).filter((w) => t.workoutKeys.includes(w.key));
  const dayIndices = [...new Set(entries.map((w) => w.dayIndex))].sort((a, b) => a - b);
  // Only omit a whole recurrence slot when every explicitly bound workout on
  // that day is inactive. Other workouts sharing a track/day keep their rule.
  const exceptions = state.dayState.instances
    .flatMap((i) =>
      dayIndices
        .filter((day) => !entries.some((w) => w.dayIndex === day && active(t, w.key, i.ordinal)))
        .map((day) => ({ kind: "omit", date: dateAt(state, i, day) })),
    )
    .sort((a, b) => a.date.localeCompare(b.date));
  return {
    track_key: t.key,
    name: t.name,
    scope_cycle: state.dayState.micro.id,
    temporal_basis: "cycle_relative",
    range_mode: "inherit",
    start_local_date: "",
    end_local_date: "",
    priority: 0,
    recurrence: { kind: "each_cycle_instance", dayIndices },
    prescription_rules: entries.map((w) => ({
      key: w.key,
      version: 1,
      when: {
        dayIndex: w.dayIndex,
        ...(selected(t, w.key) ? { ordinals: selected(t, w.key) } : {}),
      },
      snapshot: { title: w.title, notes: w.notes },
    })),
    policy_overrides: {},
    composition_rule: {},
    exceptions,
    revision: t.revision,
  };
};
const dayPrescriptions = (state, tracks, dayIndex) => {
  const map = assignments(tracks);
  return state.workouts
    .find((d) => d.dayIndex === dayIndex)
    .workouts.map((w) =>
      map.has(w.key)
        ? {
            ...w,
            binding: {
              trackKey: map.get(w.key).key,
              ruleKey: w.key,
              ...(selected(map.get(w.key), w.key)
                ? { activeOrdinals: selected(map.get(w.key), w.key) }
                : {}),
            },
          }
        : w,
    );
};
const affected = (state, before, after, next = state) => {
  const ids = new Set();
  for (const t of [...before, ...after]) {
    const a = before.find((x) => x.key === t.key),
      b = after.find((x) => x.key === t.key);
    if (!a || !b || !same(a, b)) ids.add(t.id);
  }
  for (const day of state.dayState.days)
    if (
      !same(
        dayPrescriptions(state, before, day.dayIndex),
        dayPrescriptions(next, after, day.dayIndex),
      )
    )
      ids.add(day.id);
  return [...ids].sort();
};
const verifyStored = (source, state, tracks) => {
  if (
    source.tracks.length !== tracks.length ||
    new Set(tracks.map((t) => t.id)).size !== tracks.length
  )
    conflict();
  for (const t of tracks) {
    const row = source.tracks.find((r) => r.id === t.id),
      fields = fieldsFor(t, state);
    if (!row || Object.entries(fields).some(([k, v]) => !same(row[k], v))) conflict();
  }
  for (const day of state.dayState.days) {
    const row = source.relative_days.find((r) => r.id === day.id);
    if (!row || !same(row.prescriptions ?? [], dayPrescriptions(state, tracks, day.dayIndex)))
      conflict();
  }
};
const auditTracks = (source, programId, liveAnchor) => {
  const edits = source.revisions
    .filter(receipt)
    .sort((a, b) => a.before_state?.sequence - b.before_state?.sequence);
  const legacyEdits = source.revisions
    .filter(workouts.receipt)
    .sort((a, b) => a.before_state?.sequence - b.before_state?.sequence);
  const hasDayEdits = edits.some((r) => r.after_state?.command?.dayEdit);
  const original = legacyEdits.at(-1)?.after_state?.workouts ?? [];
  // Strip only the independently audited track layer. The earlier ledger is
  // still checked against real row IDs, classifications and workout content.
  const baseline = {
    ...source,
    tracks: [],
    revisions: source.revisions.filter((r) => !receipt(r)),
    relative_days: source.relative_days.map((d) => {
      if (!Array.isArray(d.prescriptions ?? [])) conflict();
      return {
        ...d,
        prescriptions: hasDayEdits
          ? (original.find((x) => x.dayIndex === d.day_index)?.workouts ?? [])
          : (d.prescriptions ?? []).map((p) => {
              if (!p || typeof p !== "object" || Array.isArray(p)) conflict();
              const intention = { ...p };
              delete intention.binding;
              return intention;
            }),
      };
    }),
  };
  let state = workouts.auditWorkoutsBase(baseline, programId, liveAnchor);
  const reviewed = new Map();
  let before = [];
  const receipts = [...state.receipts],
    used = new Set(receipts.map((r) => r.operationId));
  for (const [i, r] of edits.entries()) {
    const prior = r.before_state,
      after = r.after_state;
    let cmd, p, expected, next;
    try {
      cmd = normalized(after.command);
      p = plan(programId, state, i + 1, before, cmd);
      if (!Array.isArray(after.tracks)) conflict();
      next = afterWorkouts(state, cmd);
      expected = transition(
        before,
        cmd,
        new Map(after.tracks.map((t) => [t.key, t.id])),
        state,
        next,
      );
    } catch {
      conflict();
    }
    if (
      !prior ||
      prior.sequence !== i + 1 ||
      !same(prior.anchor, state.dayState.anchor) ||
      !same(prior.tracks, before) ||
      typeof r.operation_id !== "string" ||
      !operation.test(r.operation_id) ||
      used.has(r.operation_id) ||
      !same(after.tracks, expected) ||
      new Set(expected.map((t) => t.id)).size !== expected.length ||
      expected.some(
        (t) => !before.some((b) => b.key === t.key) && before.some((b) => b.id === t.id),
      ) ||
      after.previewHash !== p.previewHash ||
      r.request_hash !==
        hash({ operationId: r.operation_id, previewHash: p.previewHash, command: cmd }) ||
      !same(r.affected_ids, affected(state, before, expected, next))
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
    reviewed.set(r.operation_id, p);
    used.add(r.operation_id);
    before = expected;
    state = next;
  }
  verifyStored(source, state, before);
  return { workoutState: state, receipts, tracks: before, sequence: edits.length + 1, reviewed };
};
const preview = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id,
    cmd = normalized(event.requestInfo().body);
  let result;
  event.app.runInTransaction((db) => {
    const { source, anchor } = hierarchy.owned(db, programId, owner),
      state = auditTracks(source, programId, anchor);
    result = plan(programId, state.workoutState, state.sequence, state.tracks, cmd);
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
    !operation.test(raw.operationId) ||
    typeof raw.previewHash !== "string" ||
    !digest.test(raw.previewHash)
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
    const { source, anchor } = hierarchy.owned(db, programId, owner),
      state = auditTracks(source, programId, anchor),
      ws = state.workoutState;
    const prior = source.revisions.find((r) => r.operation_id === raw.operationId);
    if (prior) {
      if (!receipt(prior) || prior.request_hash !== requestHash) conflict();
      result = state.reviewed.get(raw.operationId);
      if (!result) conflict();
      replayed = true;
      return;
    }
    const p = plan(programId, ws, state.sequence, state.tracks, cmd);
    if (p.previewHash !== raw.previewHash) conflict();
    const ids = new Map(),
      next = afterWorkouts(ws, cmd);
    for (const t of cmd.tracks) {
      const old = state.tracks.find((r) => r.key === t.key);
      if (old) {
        if (same(fieldsFor(old, ws), fieldsFor({ ...t, revision: old.revision }, next))) continue;
        const row = db.findRecordById("paideuo_v2_tracks", old.id);
        for (const [k, v] of Object.entries(fieldsFor({ ...t, revision: old.revision + 1 }, next)))
          row.set(k, v);
        db.save(row);
      } else {
        const row = new Record(db.findCollectionByNameOrId("paideuo_v2_tracks"), {
          owner,
          program: programId,
          ...fieldsFor({ ...t, revision: 1 }, next),
        });
        db.save(row);
        ids.set(t.key, row.id);
      }
    }
    const after = transition(state.tracks, cmd, ids, ws, next);
    for (const d of ws.dayState.days) {
      const prescriptions = dayPrescriptions(next, after, d.dayIndex);
      if (same(prescriptions, dayPrescriptions(ws, state.tracks, d.dayIndex))) continue;
      const row = db.findRecordById("paideuo_v2_relative_days", d.id);
      row.set("prescriptions", prescriptions);
      db.save(row);
    }
    for (const t of state.tracks)
      if (!cmd.tracks.some((x) => x.key === t.key))
        db.delete(db.findRecordById("paideuo_v2_tracks", t.id));
    validateModelGraph(hydrateV2Graph(snapshot(db, programId, owner), programId));
    const edit = new Record(db.findCollectionByNameOrId("paideuo_v2_revisions"), {
      owner,
      program: programId,
      operation_id: raw.operationId,
      request_hash: requestHash,
      kind: "structure_edit",
      before_state: { anchor, sequence: state.sequence, tracks: state.tracks },
      after_state: {
        kind: "native_cycle_tracks",
        command: cmd,
        previewHash: p.previewHash,
        tracks: after,
      },
      affected_ids: affected(ws, state.tracks, after, next),
      reason: "Edit draft programming tracks and explicit workout bindings",
    });
    db.save(edit);
    auditTracks(snapshot(db, programId, owner), programId, anchor);
    result = p;
  });
  return event.json(200, { ...result, replayed });
};
module.exports = { preview, confirm, auditTracks, receipt, logical };
