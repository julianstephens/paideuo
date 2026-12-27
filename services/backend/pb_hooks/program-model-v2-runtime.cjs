/* oxlint-disable import/no-commonjs */
// Persisted cutover is separate from immutable snapshot flags. The temporary
// environment opt-in remains restricted to V2-only disposable programs.
const read = (db, table, filter, params) =>
  db.findRecordsByFilter(table, filter, "id", 0, 0, params);
const scope = (programId, owner, env, scheduleCount) =>
  !!programId && !!owner && env.program === programId && env.owner === owner && scheduleCount === 0;
const enabled = (db, programId, owner) => {
  const env = {
    program: typeof $os === "undefined" ? "" : $os.getenv("PAIDEUO_PMV2_RUNTIME_PROGRAM"),
    owner: typeof $os === "undefined" ? "" : $os.getenv("PAIDEUO_PMV2_RUNTIME_OWNER"),
  };
  return scope(
    programId,
    owner,
    env,
    read(db, "paideuo_program_schedules", "program = {:programId}", { programId }).length,
  );
};
const access = (db, programId, owner, completionTarget) => {
  if (
    !read(db, "paideuo_programs", "id = {:programId} && owner = {:owner}", { programId, owner })
      .length
  )
    throw new NotFoundError("Program not found.");
  const cutover = require(__hooks + "/program-model-v2-cutover.cjs");
  const authority = cutover.marker(db, programId);
  // Native selection is distinct from migrated authority and disposable opt-in.
  // Both halves of partial or incompatible selection block access.
  let native = false;
  for (const table of [
    "paideuo_v2_native_authority",
    "paideuo_v2_activation_receipts",
    "paideuo_v2_publication_selections",
  ]) {
    // The original migration rehearsal uses a versioned pre-native schema.
    try {
      db.findCollectionByNameOrId(table);
    } catch {
      continue;
    }
    if (read(db, table, "program = {:programId}", { programId }).length) native = true;
  }
  if (native) {
    if (authority) throw new ApiError(409, "V2 authority requires reconciliation.");
    const reader = require(__hooks + "/program-model-v2-native-read.cjs");
    const selection = reader.read(db, programId, owner);
    if (!selection) throw new ApiError(409, "Native V2 authority requires reconciliation.");
    if (!reader.ready(selection, null))
      return { programId, enabled: false, completedExecutionIds: [] };
    if (completionTarget)
      require("./program-model-v2-successor-assessment.cjs").requireSealedExecution(
        selection.plan,
        completionTarget.snapshot,
        completionTarget.snapshotHash,
      );
    return {
      programId,
      enabled: true,
      completedExecutionIds: [...selection.completed.keys()],
      authorityVersion: selection.authorityVersion,
      basisHash: selection.basis.basisHash,
      publicationReceiptId: selection.basis.receiptId,
      native: true,
    };
  }
  if (!authority && !enabled(db, programId, owner))
    return { programId, enabled: false, completedExecutionIds: [] };
  const plan = require(__hooks + "/program-model-v2-published-consumer.cjs").inventory(
    db,
    programId,
    owner,
  );
  if (authority) cutover.verify(db, programId, owner, authority, plan);
  if (completionTarget)
    require("./program-model-v2-successor-assessment.cjs").requireSealedExecution(
      plan,
      completionTarget.snapshot,
      completionTarget.snapshotHash,
    );
  const completed = read(
    db,
    "paideuo_v2_execution_results",
    "program = {:programId} && owner = {:owner}",
    { programId, owner },
  );
  const ids = completed.map((row) => row.getString("execution"));
  if (
    new Set(ids).size !== ids.length ||
    ids.some((id) => !plan.items.some((item) => item.executionId === id))
  )
    throw new ApiError(409, "V2 runtime results require reconciliation.");
  return { programId, enabled: true, completedExecutionIds: ids };
};
const get = (event) => {
  let result;
  event.app.runInTransaction((tx) => {
    const accessResult = access(tx, event.request.pathValue("programId"), event.auth.id);
    result = {
      programId: accessResult.programId,
      enabled: accessResult.enabled,
      completedExecutionIds: accessResult.completedExecutionIds,
      ...(accessResult.authorityVersion != null
        ? {
            authorityVersion: accessResult.authorityVersion,
            basisHash: accessResult.basisHash,
            publicationReceiptId: accessResult.publicationReceiptId,
          }
        : {}),
    };
  });
  return event.json(200, result);
};
const object = (x) => x && typeof x === "object" && !Array.isArray(x);
const key = (x) => typeof x === "string" && x.length > 0;
const fields = (x, names) => object(x) && Object.keys(x).every((k) => names.includes(k));
const unique = (xs) => new Set(xs).size === xs.length;
const finite = (x) => typeof x === "number" && Number.isFinite(x);
const optionalNumber = (x, min, max) => x == null || (finite(x) && x >= min && x <= max);
// Store actual review data, not arbitrary/synthetic evidence. Each member
// carries every original component's explicit disposition and optional actuals.
const actualValid = (a, c) =>
  fields(a, [
    "componentKey",
    "sets",
    "strengthSets",
    "load",
    "reps",
    "rpe",
    "durationMin",
    "rounds",
    "notes",
  ]) &&
  a.componentKey === c &&
  optionalNumber(a.rpe, 1, 10) &&
  optionalNumber(a.durationMin, 0, Number.MAX_SAFE_INTEGER) &&
  optionalNumber(a.rounds, 0, Number.MAX_SAFE_INTEGER) &&
  optionalNumber(a.sets, 0, 1000) &&
  (a.reps == null || typeof a.reps === "string") &&
  (a.notes == null || typeof a.notes === "string") &&
  (a.load == null ||
    (object(a.load) && finite(a.load.value) && a.load.value >= 0 && key(a.load.unit))) &&
  (a.strengthSets == null ||
    (Array.isArray(a.strengthSets) &&
      a.strengthSets.length <= 1000 &&
      (a.sets ?? 0) === a.strengthSets.length &&
      unique(a.strengthSets.map((s) => s?.setNumber)) &&
      a.strengthSets.every(
        (s) =>
          fields(s, ["setNumber", "load", "reps", "rpe", "notes", "recordedAt"]) &&
          Number.isSafeInteger(s.setNumber) &&
          s.setNumber > 0 &&
          optionalNumber(s.rpe, 1, 10) &&
          (s.load == null ||
            (object(s.load) && finite(s.load.value) && s.load.value >= 0 && key(s.load.unit))) &&
          (s.reps == null || typeof s.reps === "string") &&
          (s.notes == null || typeof s.notes === "string") &&
          (s.recordedAt == null || finite(s.recordedAt)),
      )));
// Routine targets are scoped to a sealed member, not to the whole execution.
const validTimingTarget = (target, components) =>
  (fields(target, ["kind", "key"]) &&
    target.kind === "component" &&
    components.some((c) => c.key === target.key)) ||
  (fields(target, ["kind", "id", "round"]) &&
    target.kind === "routine" &&
    key(target.id) &&
    Number.isSafeInteger(target.round) &&
    target.round > 0 &&
    components.some((c) => c.routine?.id === target.id && c.routine.round === target.round));
const { validMemberComponent } = require("./component-execution.cjs");
const resultValid = (result, member, attempt) => {
  if (
    !fields(result, ["kind", "components", "completion"]) ||
    result.kind !== "v2_workout_member_result" ||
    !Array.isArray(result.components) ||
    !Array.isArray(member.prescriptionSnapshot.components)
  )
    return false;
  const keys = member.prescriptionSnapshot.components.map((c) => c?.key);
  if (
    !keys.every(key) ||
    !unique(keys) ||
    result.components.length !== keys.length ||
    !result.components.every(
      (c, i) =>
        fields(c, ["componentKey", "status", "actual", "execution"]) &&
        c.componentKey === keys[i] &&
        validMemberComponent(c) &&
        (c.actual == null || actualValid(c.actual, c.componentKey)),
    )
  )
    return false;
  const completion = result.completion,
    timing = completion?.timing;
  if (
    !fields(completion, [
      "completedDate",
      "notes",
      "sessionRpe",
      "aerobicMeasurements",
      "unavailableMeasurements",
      "timing",
    ]) ||
    typeof completion.notes !== "string" ||
    completion.notes.length > 10000 ||
    !/^\d{4}-\d{2}-\d{2}$/.test(completion.completedDate) ||
    !optionalNumber(completion.sessionRpe, 1, 10) ||
    !fields(timing, ["startedAt", "stoppedAt", "activeDurationMs", "sections"]) ||
    !finite(timing.startedAt) ||
    timing.startedAt <= 0 ||
    !finite(timing.stoppedAt) ||
    timing.stoppedAt < timing.startedAt ||
    timing.stoppedAt !== Date.parse(attempt.finishedAt) ||
    timing.activeDurationMs !== Math.min(attempt.elapsedMs, timing.stoppedAt - timing.startedAt) ||
    !Array.isArray(timing.sections) ||
    timing.sections.length > 1000
  )
    return false;
  let previous = timing.startedAt;
  for (const section of timing.sections) {
    if (
      !object(section) ||
      !finite(section.startedAt) ||
      !finite(section.stoppedAt) ||
      section.startedAt < previous ||
      section.stoppedAt < section.startedAt ||
      section.stoppedAt > timing.stoppedAt ||
      !optionalNumber(section.activeDurationMs, 0, section.stoppedAt - section.startedAt) ||
      !validTimingTarget(section.target, member.prescriptionSnapshot.components)
    )
      return false;
    previous = section.stoppedAt;
  }
  if (
    !Array.isArray(completion.aerobicMeasurements) ||
    !unique(completion.aerobicMeasurements.map((l) => l?.componentKey)) ||
    !completion.aerobicMeasurements.every(
      (l) =>
        object(l) &&
        keys.includes(l.componentKey) &&
        object(l.protocol) &&
        Array.isArray(l.samples) &&
        l.samples.length <= 360 &&
        l.samples.every(object),
    )
  )
    return false;
  return (
    completion.unavailableMeasurements == null ||
    (Array.isArray(completion.unavailableMeasurements) &&
      completion.unavailableMeasurements.every(
        (u) =>
          object(u) &&
          object(u.measurement) &&
          key(u.reason) &&
          (u.measurement.scope === "session" || keys.includes(u.measurement.componentKey)),
      ))
  );
};
const validateRuntimeEvidence = (attempt, snapshot) => {
  if (
    !object(attempt) ||
    !Array.isArray(attempt.componentResults) ||
    attempt.componentResults.length !== snapshot.members.length ||
    attempt.operationId !== "complete:" + attempt.attemptId ||
    !key(attempt.attemptId) ||
    attempt.attemptId.startsWith("rehearsal-")
  )
    return false;
  const byKey = new Map(snapshot.members.map((m) => [m.componentKey, m]));
  if (!unique(attempt.componentResults.map((c) => c?.componentKey))) return false;
  const shared = attempt.componentResults
    .map((c) => c?.result?.completion)
    .map(
      (c) =>
        c && [
          c.completedDate,
          c.notes,
          c.sessionRpe ?? null,
          c.timing?.startedAt,
          c.timing?.stoppedAt,
          c.timing?.activeDurationMs,
        ],
    );
  if (!shared[0] || shared.some((c) => JSON.stringify(c) !== JSON.stringify(shared[0])))
    return false;
  const valid = attempt.componentResults.every((c) => {
    const member = byKey.get(c?.componentKey);
    return (
      member &&
      member.contributionIdentity === c.contributionIdentity &&
      resultValid(c.result, member, attempt)
    );
  });
  if (!valid) return false;
  // Old clients send no explicit lifecycle. Once an attempt opts in, every
  // sealed component must be represented, including unresolved and optional.
  const components = attempt.componentResults.flatMap((c) => c.result.components);
  const explicit = components.filter((c) => c.execution !== undefined).length;
  return explicit === 0 || explicit === components.length;
};
module.exports = { scope, access, get, validateRuntimeEvidence };
