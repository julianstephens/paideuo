/* oxlint-disable import/no-commonjs */
// Goal observations are evaluated against an exact goal version. Historical
// assessments retain the sample revisions/values reviewed even if the mutable
// source performance record is subsequently corrected or removed.
const planning = require("./program-model-v2-planning-library.cjs");
const ledger = require("./program-model-v2-review-ledger.cjs");
const rules = require("./program-model-v2-review-rules.cjs");
const { hash, bad, conflict } = ledger;
const assess = (db, owner, goalRef) => {
  const goal = planning.reader(db, owner)("trainingGoal", goalRef);
  const metric =
    goal.target.kind === "numeric" && goal.metricDefinitionId
      ? {
          metricDefinitionId: goal.metricDefinitionId,
          fieldKey: goal.target.fieldKey,
          unit: goal.target.unit,
        }
      : null;
  const samples = metric
    ? rules
        .performanceSamples(db, owner, metric)
        .sort(
          (a, b) =>
            Date.parse(a.recordedAt) - Date.parse(b.recordedAt) ||
            a.recordId.localeCompare(b.recordId),
        )
    : [];
  const observations = samples.map((s) => ({
    ...s,
    met:
      s.value === null
        ? null
        : rules.comparison(s.value, goal.target.comparison, goal.target.value),
  }));
  const qualifying = observations.filter((s) => s.met === true);
  const first = qualifying[0] ?? null;
  const latest = observations.at(-1) ?? null;
  const missingReferences = goal.evidenceReferences.filter(
    (id) => !observations.some((s) => s.recordId === id),
  );
  // Do not infer a civil date from a UTC timestamp where the athlete did not
  // record one. Deadline achievement is independent of current status.
  const byDeadline =
    goal.targetDate === null
      ? null
      : qualifying.some((s) => s.localDate && s.localDate <= goal.targetDate)
        ? true
        : qualifying.some((s) => s.localDate === null)
          ? null
          : qualifying.length
            ? false
            : null;
  const evidence = {
    goal: goalRef,
    target: goal.target,
    targetDate: goal.targetDate,
    declaredStatus: goal.status,
    observations,
    missingReferences,
  };
  return {
    evidence,
    evidenceHash: hash(evidence),
    status: !metric
      ? "manual_assessment_required"
      : first
        ? "met"
        : observations.some((s) => s.value !== null)
          ? "not_met"
          : "insufficient_evidence",
    firstQualifying: first,
    latest,
    metByDeadline: byDeadline,
  };
};
const txEvent = (event, fn) => {
  let result;
  event.app.runInTransaction((db) => {
    result = fn(db, event.auth.id);
  });
  return event.json(result.replayed === false ? 201 : 200, result);
};
const list = (event) =>
  txEvent(event, (db, owner) => ({
    assessments: ledger.groups(ledger.read(db, owner, "goalAssessment")),
  }));
const preview = (event) => {
  const input = event.requestInfo().body;
  if (!planning.fields(input, ["goal"]) || !planning.ref(input.goal)) bad();
  return txEvent(event, (db, owner) => {
    const result = assess(db, owner, input.goal);
    return {
      ...result,
      version:
        ledger.read(db, owner, "goalAssessment").chains.get(input.goal.key)?.at(-1)?.version ?? 0,
    };
  });
};
const save = (event) => {
  const input = event.requestInfo().body;
  if (
    !planning.fields(
      input,
      ["goal", "expectedVersion", "expectedEvidenceHash", "operationId", "interpretation"],
      ["attestation", "reviewReferences"],
    ) ||
    !planning.ref(input.goal) ||
    !planning.key(input.operationId) ||
    !planning.integer(input.expectedVersion, 0, 2147483646) ||
    !/^[a-f0-9]{64}$/.test(input.expectedEvidenceHash ?? "") ||
    !planning.text(input.interpretation, 10000) ||
    (input.attestation !== undefined &&
      !["achieved", "not_achieved", "uncertain"].includes(input.attestation)) ||
    (input.reviewReferences !== undefined &&
      (!planning.array(input.reviewReferences) || !input.reviewReferences.every(planning.ref)))
  )
    bad();
  return txEvent(event, (db, owner) => {
    const request = { ...input, key: input.goal.key },
      records = ledger.read(db, owner, "goalAssessment");
    const prior = ledger.replay(records, request);
    if (prior) return prior;
    const result = assess(db, owner, input.goal);
    if (result.evidenceHash !== input.expectedEvidenceHash)
      conflict("Goal evidence changed; refresh the preview.");
    const manual = result.status === "manual_assessment_required";
    if (manual !== (input.attestation !== undefined))
      bad("Manual goals require an explicit attestation; metric goals use measured evidence.");
    const reviews = ledger.read(db, owner, "review");
    for (const reference of input.reviewReferences ?? []) ledger.resolve(reviews, reference);
    return ledger.append(db, owner, "goalAssessment", records, request, {
      ...result,
      interpretation: input.interpretation,
      attestation: input.attestation ?? null,
      reviewReferences: input.reviewReferences ?? [],
    });
  });
};
module.exports = { list, preview, save, assess };
