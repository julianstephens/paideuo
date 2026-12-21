/* oxlint-disable import/no-commonjs */
// Canonical authored component fields are an additive extension of the existing
// phase ledger. Absent optional fields remain absent, preserving old receipts.
const object = (v) => v && typeof v === "object" && !Array.isArray(v);
const fields = (v, allowed) => object(v) && Object.keys(v).every((k) => allowed.includes(k));
const invalid = () => {
  throw new BadRequestError("Invalid component prescription or target.");
};
const positiveInt = (v, max) => Number.isSafeInteger(v) && v >= 1 && v <= max;
const number = (v, min, max) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
const classifications = ["strength", "movement", "aerobic", "mobility", "other"];
const measurements = ["duration", "sets", "reps", "load", "rpe"];
const normalizeTargets = (t) => {
  if (!fields(t, ["sets", "reps", "load", "work_seconds", "rest_seconds", "requiredMeasurements"]))
    invalid();
  const out = {};
  if (t.sets !== undefined) {
    if (!positiveInt(t.sets, 1000)) invalid();
    out.sets = t.sets;
  }
  if (t.reps !== undefined) {
    if (typeof t.reps !== "string" || !t.reps.trim() || t.reps.length > 100) invalid();
    out.reps = t.reps.trim();
  }
  if (t.load !== undefined) {
    if (
      !fields(t.load, ["value", "unit"]) ||
      !number(t.load.value, 0, 10000) ||
      !["kg", "lb"].includes(t.load.unit)
    )
      invalid();
    out.load = { value: t.load.value, unit: t.load.unit };
  }
  for (const k of ["work_seconds", "rest_seconds"])
    if (t[k] !== undefined) {
      if (!Number.isSafeInteger(t[k]) || !number(t[k], k === "work_seconds" ? 1 : 0, 86400))
        invalid();
      out[k] = t[k];
    }
  if (t.requiredMeasurements !== undefined) {
    if (
      !Array.isArray(t.requiredMeasurements) ||
      t.requiredMeasurements.some((m) => !measurements.includes(m)) ||
      new Set(t.requiredMeasurements).size !== t.requiredMeasurements.length
    )
      invalid();
    out.requiredMeasurements = measurements.filter((m) => t.requiredMeasurements.includes(m));
  }
  return out;
};
const normalizeDetails = (c) => {
  const out = {};
  if (c.exerciseId !== undefined) {
    if (typeof c.exerciseId !== "string" || !/^[a-z0-9]{15}$/.test(c.exerciseId)) invalid();
    out.exerciseId = c.exerciseId;
  }
  if (c.classification !== undefined) {
    if (!classifications.includes(c.classification)) invalid();
    out.classification = c.classification;
  }
  if (c.instructions !== undefined) {
    if (typeof c.instructions !== "string" || c.instructions.length > 10000) invalid();
    out.instructions = c.instructions;
  }
  if (c.optional !== undefined) {
    if (typeof c.optional !== "boolean") invalid();
    out.optional = c.optional;
  }
  if (c.targets !== undefined) out.targets = normalizeTargets(c.targets);
  return out;
};
const referenceProblem = (db, owner, patterns) => {
  const cache = new Map();
  for (const pattern of patterns)
    for (const day of pattern.days)
      for (const w of day.workouts)
        for (const c of w.components ?? []) {
          if (!c.exerciseId) continue;
          if (!cache.has(c.exerciseId)) {
            const rows = db.findRecordsByFilter(
              "paideuo_exercises",
              "id = {:id} && owner = {:owner}",
              "id",
              2,
              0,
              { id: c.exerciseId, owner },
            );
            if (
              rows.length !== 1 ||
              rows[0].id !== c.exerciseId ||
              rows[0].getString("owner") !== owner
            )
              return "The selected exercise is not available in your library.";
            cache.set(c.exerciseId, rows[0]);
          }
          if (
            !cache.get(c.exerciseId).getBool("is_loaded") &&
            (c.targets?.load !== undefined || c.targets?.requiredMeasurements?.includes("load"))
          )
            return "Unloaded exercises cannot prescribe or require load.";
        }
  return null;
};
const assertReferences = (db, owner, patterns) => {
  const problem = referenceProblem(db, owner, patterns);
  if (problem) throw new BadRequestError(problem);
};
const toPrescription = (c) => ({
  key: c.key,
  name: c.title,
  instructions: c.instructions ?? "",
  durationMin: c.durationMinutes ?? null,
  durationMax: c.durationMinutes ?? null,
  classification: c.classification ?? "other",
  ...(c.exerciseId !== undefined ? { exerciseId: c.exerciseId } : {}),
  ...(c.optional !== undefined ? { optional: c.optional } : {}),
  ...(c.targets !== undefined ? { targets: c.targets } : {}),
});
module.exports = { normalizeDetails, assertReferences, referenceProblem, toPrescription };
