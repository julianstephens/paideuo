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
const measurements = ["duration", "sets", "reps", "load", "rpe", "aerobicWatts", "aerobicTalk"];
const normalizeTargets = (t) => {
  if (
    !fields(t, [
      "sets",
      "reps",
      "load",
      "work_seconds",
      "rest_seconds",
      "requiredMeasurements",
      "repetitions",
      "segments",
      "intensity",
      "grade",
      "angle_degrees",
      "climbing",
    ])
  )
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
  if (t.repetitions !== undefined) {
    if (!positiveInt(t.repetitions, 360)) invalid();
    out.repetitions = t.repetitions;
  }
  if (t.segments !== undefined) {
    if (!Array.isArray(t.segments) || !t.segments.length || t.segments.length > 100) invalid();
    out.segments = t.segments.map((segment) => {
      if (
        !fields(segment, ["type", "duration_seconds", "modality"]) ||
        !["warmup", "work", "recovery", "cooldown"].includes(segment.type) ||
        !positiveInt(segment.duration_seconds, 86400) ||
        (segment.modality !== undefined && !["running", "walking"].includes(segment.modality))
      )
        invalid();
      return {
        type: segment.type,
        duration_seconds: segment.duration_seconds,
        ...(segment.modality !== undefined ? { modality: segment.modality } : {}),
      };
    });
  }
  if (t.intensity !== undefined) {
    const v = t.intensity;
    if (
      !fields(v, ["scale", "value", "min", "max"]) ||
      v.scale !== "RPE" ||
      (v.value === undefined && v.min === undefined) ||
      (v.value !== undefined && (v.min !== undefined || v.max !== undefined)) ||
      (v.min !== undefined && v.max !== undefined && v.max < v.min) ||
      [v.value, v.min, v.max].some((x) => x !== undefined && !number(x, 1, 10))
    )
      invalid();
    out.intensity = {
      scale: "RPE",
      ...(v.value !== undefined ? { value: v.value } : {}),
      ...(v.min !== undefined ? { min: v.min } : {}),
      ...(v.max !== undefined ? { max: v.max } : {}),
    };
  }
  if (t.grade !== undefined) {
    if (
      !fields(t.grade, ["min", "max"]) ||
      !Object.keys(t.grade).length ||
      Object.values(t.grade).some((v) => typeof v !== "string" || !v.trim() || v.trim().length > 64)
    )
      invalid();
    out.grade = Object.fromEntries(
      ["min", "max"].filter((k) => t.grade[k] !== undefined).map((k) => [k, t.grade[k].trim()]),
    );
  }
  if (t.angle_degrees !== undefined) {
    if (!number(t.angle_degrees, 0, 180)) invalid();
    out.angle_degrees = t.angle_degrees;
  }
  if (t.climbing !== undefined) {
    if (!require("./program-model-v2-climbing-prescription.cjs").valid(t.climbing)) invalid();
    out.climbing = t.climbing;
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
const normalizeRoutine = (r) => {
  if (
    !fields(r, ["id", "name", "round"]) ||
    typeof r.id !== "string" ||
    !r.id.trim() ||
    r.id.length > 200 ||
    typeof r.name !== "string" ||
    !r.name.trim() ||
    r.name.length > 200 ||
    !positiveInt(r.round, 99)
  )
    invalid();
  return { id: r.id.trim(), name: r.name.trim(), round: r.round };
};
// A placement is a contiguous block, with consecutive nonempty rounds.
// Components may differ by round; do not infer or collapse their prescriptions.
const assertRoutineOrder = (components) => {
  const seen = new Set();
  let previous;
  for (const c of components) {
    const r = c.routine;
    if (r?.id !== previous?.id) {
      if (r && (seen.has(r.id) || r.round !== 1)) invalid();
      if (r) seen.add(r.id);
    } else if (
      r &&
      (r.name !== previous.name || r.round < previous.round || r.round > previous.round + 1)
    )
      invalid();
    previous = r;
  }
};
const normalizeDetails = (c) => {
  const out = {};
  if (c.routine !== undefined) out.routine = normalizeRoutine(c.routine);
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
  if (c.samplingProtocol !== undefined) {
    if (c.classification !== "aerobic" || !object(c.samplingProtocol)) invalid();
    out.samplingProtocol = require("./aerobic-measurements.cjs").protocol(c.samplingProtocol);
  }
  // Explicit segments are the complete timeline, not a repeated fragment.
  // Reject ambiguous or truncated interval prescriptions rather than silently
  // letting execution consumers ignore fields or clamp the number of bouts.
  const t = out.targets ?? {};
  const kind = out.samplingProtocol?.kind;
  const intervalProtocol = ["cycling_4x4", "walking_intervals", "run_walk"].includes(kind);
  if (
    t.segments &&
    (t.repetitions !== undefined || t.work_seconds !== undefined || t.rest_seconds !== undefined)
  )
    throw new BadRequestError("Choose ordered segments or repeated work/rest intervals, not both.");
  const workSegments = t.segments?.filter((s) => s.type === "work").length;
  if (intervalProtocol && t.segments && !workSegments)
    throw new BadRequestError("An interval protocol requires at least one work segment.");
  if (kind === "cycling_4x4" && ((t.repetitions ?? 0) > 4 || (workSegments ?? 0) > 4))
    throw new BadRequestError("Cycling work intervals support up to four work bouts.");
  if (t.repetitions !== undefined && t.work_seconds === undefined && kind !== "cycling_4x4")
    throw new BadRequestError("Specify work duration for repeated intervals.");
  if (
    (kind === "walking_intervals" ||
      (kind === "run_walk" &&
        (t.repetitions !== undefined ||
          t.work_seconds !== undefined ||
          t.rest_seconds !== undefined))) &&
    !t.segments &&
    (t.repetitions === undefined || t.work_seconds === undefined)
  )
    throw new BadRequestError("Specify repeated work intervals or ordered work segments.");
  if (
    c.classification !== "aerobic" &&
    out.targets?.requiredMeasurements?.some((m) => ["aerobicWatts", "aerobicTalk"].includes(m))
  )
    invalid();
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
// Omitted max is the existing fixed-duration representation; null explicitly
// requests an open upper bound. A max without a min is also supported.
const normalizeDuration = (v) => {
  const min = v.durationMinutes,
    max = v.durationMaxMinutes;
  if (
    (min !== undefined && !positiveInt(min, 1440)) ||
    (max !== undefined && max !== null && !positiveInt(max, 1440)) ||
    (min !== undefined && max != null && max < min)
  )
    invalid();
  return {
    ...(min !== undefined ? { durationMinutes: min } : {}),
    ...(max !== undefined && max !== min && (max !== null || min !== undefined)
      ? { durationMaxMinutes: max }
      : {}),
  };
};
const durationBounds = (v) => ({
  min: v.durationMinutes ?? null,
  max: v.durationMaxMinutes !== undefined ? v.durationMaxMinutes : (v.durationMinutes ?? null),
});
const normalizeSessionDetails = (v) => {
  const out = normalizeDuration(v);
  if (v.plannedIntensity !== undefined) {
    if (!["easy", "moderate", "hard", "maximal"].includes(v.plannedIntensity)) invalid();
    out.plannedIntensity = v.plannedIntensity;
  }
  for (const k of ["plannedRpeMin", "plannedRpeMax"]) {
    if (v[k] !== undefined) {
      if (!number(v[k], 1, 10)) invalid();
      out[k] = v[k];
    }
  }
  if (
    out.plannedRpeMin !== undefined &&
    out.plannedRpeMax !== undefined &&
    out.plannedRpeMax < out.plannedRpeMin
  )
    invalid();
  if (v.requiredMeasurements !== undefined)
    out.requiredMeasurements = require("./session-measurements.cjs").parseSessionMeasurements(
      v.requiredMeasurements,
    );
  return out;
};
const sessionPrescriptionDetails = (v) => ({
  requiredMeasurements: v.requiredMeasurements ?? [],
  plannedDurationMin: durationBounds(v).min,
  plannedDurationMax: durationBounds(v).max,
  plannedIntensity: v.plannedIntensity ?? null,
  ...(v.plannedRpeMin !== undefined ? { plannedRpeMin: v.plannedRpeMin } : {}),
  ...(v.plannedRpeMax !== undefined ? { plannedRpeMax: v.plannedRpeMax } : {}),
});
const toPrescription = (c) => ({
  key: c.key,
  name: c.title,
  instructions: c.instructions ?? "",
  durationMin: durationBounds(c).min,
  durationMax: durationBounds(c).max,
  classification: c.classification ?? "other",
  ...(c.routine !== undefined ? { routine: c.routine } : {}),
  ...(c.exerciseId !== undefined ? { exerciseId: c.exerciseId } : {}),
  ...(c.optional !== undefined ? { optional: c.optional } : {}),
  ...(c.targets !== undefined ? { targets: c.targets } : {}),
  ...(c.samplingProtocol !== undefined ? { samplingProtocol: c.samplingProtocol } : {}),
});
module.exports = {
  normalizeDetails,
  assertRoutineOrder,
  assertReferences,
  referenceProblem,
  toPrescription,
  normalizeDuration,
  normalizeSessionDetails,
  sessionPrescriptionDetails,
};

