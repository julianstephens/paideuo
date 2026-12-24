/* oxlint-disable import/no-commonjs */
// A library template is a source of authored values, not an execution identity.
// Reject fields that cannot round-trip through the native phase ledger.
const {
  normalizeDetails,
  assertRoutineOrder,
  assertReferences,
  toPrescription,
  normalizeDuration,
  normalizeSessionDetails,
  sessionPrescriptionDetails,
} = require("./program-model-v2-phase-components.cjs");
const fail = (field) => {
  throw new BadRequestError("This prescription cannot be copied without losing " + field + ".");
};
const text = (value, max, label, required = false) => {
  if (typeof value !== "string" || value.trim().length > max || (required && !value.trim()))
    fail(label);
  return value.trim();
};
const duration = (min, max) =>
  normalizeDuration({
    ...(min != null ? { durationMinutes: min } : {}),
    ...(max != null || min != null ? { durationMaxMinutes: max ?? null } : {}),
  });
const copyComponents = (source) => {
  if (!Array.isArray(source) || source.length > 24) fail("the component list");
  const components = source.map((c) => {
    if (!c || typeof c !== "object" || Array.isArray(c)) fail("component details");
    if (
      Object.keys(c).some(
        (k) =>
          ![
            "key",
            "name",
            "durationMin",
            "durationMax",
            "routine",
            "exerciseId",
            "classification",
            "instructions",
            "optional",
            "targets",
            "samplingProtocol",
          ].includes(k),
      )
    )
      fail("unrecognized component fields");
    const details = Object.fromEntries(
      [
        "exerciseId",
        "classification",
        "instructions",
        "optional",
        "targets",
        "samplingProtocol",
        "routine",
      ]
        .filter((k) => c[k] != null)
        .map((k) => [k, c[k]]),
    );
    return {
      title: text(c.name, 100, "the component name", true),
      ...duration(c.durationMin, c.durationMax),
      ...normalizeDetails(details),
    };
  });
  assertRoutineOrder(components);
  return components;
};
// Preview aliases are request-local, never copied placement identities.
const aliasRoutines = (components) => {
  const ids = new Map();
  return components.map((c) => {
    if (!c.routine) return c;
    if (!ids.has(c.routine.id)) ids.set(c.routine.id, "routine-" + (ids.size + 1));
    return { ...c, routine: { ...c.routine, id: ids.get(c.routine.id) } };
  });
};
const preview = (db, owner, template) => {
  if (!["climbing", "strength", "conditioning", "mobility", "other"].includes(template.sessionType))
    fail("the session type");
  const components = aliasRoutines(copyComponents(template.components));
  const session = {
    title: text(template.name, 100, "the session name", true),
    notes: text(template.description, 1000, "the session description"),
    sessionType: template.sessionType,
    priority: template.optional ? "optional" : "required",
    ...normalizeSessionDetails({
      ...duration(template.plannedDurationMin, template.plannedDurationMax),
      ...(template.plannedIntensity != null ? { plannedIntensity: template.plannedIntensity } : {}),
      ...(template.plannedRpeMin != null ? { plannedRpeMin: template.plannedRpeMin } : {}),
      ...(template.plannedRpeMax != null ? { plannedRpeMax: template.plannedRpeMax } : {}),
      ...(template.requiredMeasurements?.length
        ? { requiredMeasurements: template.requiredMeasurements }
        : {}),
    }),
    components,
  };
  assertReferences(db, owner, [{ days: [{ workouts: [session] }] }]);
  return { session, templateId: template.id, updated: template.updated };
};
const previewRoutine = (db, owner, routine) => {
  const components = copyComponents(routine.components);
  if (!components.length || components.some((c) => c.routine)) fail("the component list");
  assertReferences(db, owner, [{ days: [{ workouts: [{ components }] }] }]);
  return { routineId: routine.id, name: routine.name, components };
};
// Convert a verified saved session. Do not carry any placement or execution identity.
const templateFromSession = (db, owner, state, command) => {
  if (command.stateHash !== state.stateHash)
    throw new ApiError(409, "The program changed. Reopen the saved session before copying.");
  const workout = state.patterns[command.phaseKey]?.days
    .flatMap((d) => d.workouts)
    .find((w) => w.key === command.sessionKey);
  if (!workout) throw new NotFoundError("Saved session not found.");
  const name = text(command.name, 100, "the template name", true);
  assertReferences(db, owner, [{ days: [{ workouts: [workout] }] }]);
  return {
    name,
    description: workout.notes,
    sessionType: workout.sessionType ?? "other",
    optional: workout.priority === "optional",
    ...sessionPrescriptionDetails(workout),
    components: aliasRoutines(workout.components ?? []).map((component) => {
      const prescription = toPrescription(component);
      delete prescription.key;
      return prescription;
    }),
  };
};
// Canonical sessions may be unassigned or have repeat-specific rule variants.
// Require an explicit rule when a session has several distinct prescriptions.
const templateFromCanonical = (db, owner, current, command) => {
  if (command.stateHash !== current.basis.basisHash)
    throw new ApiError(409, "The program changed. Reopen the saved session before copying.");
  const model = current.structure.model;
  const matches = model.relativeDays.filter((d) => d.cycleKey === command.cycleKey)
    .flatMap((d) => (d.prescriptions ?? []).filter((p) => p.type === "workout" && p.key === command.sessionKey));
  if (matches.length !== 1) throw new NotFoundError("Saved session not found or ambiguous.");
  const session = matches[0];
  let prescription = session.prescription;
  if (session.binding) {
    const keys = [session.binding.ruleKey, ...(session.binding.variants ?? []).map((v) => v.ruleKey)];
    const key = command.ruleKey ?? (keys.length === 1 ? keys[0] : null);
    if (!keys.includes(key)) fail("an explicit repeat-specific prescription");
    prescription = model.tracks.find((t) => t.key === session.binding.trackKey)
      ?.prescriptionRules.find((r) => r.key === key)?.snapshot;
  } else if (command.ruleKey !== undefined) fail("an unassigned session's prescription");
  if (!prescription || prescription.rest || prescription.sessionType === "rest") fail("the session type");
  if (prescription.description && prescription.notes && prescription.description !== prescription.notes)
    fail("distinct description and notes");
  const components = aliasRoutines(copyComponents(prescription.components));
  assertReferences(db, owner, [{ days: [{ workouts: [{ components }] }] }]);
  return {
    name: text(command.name, 100, "the template name", true),
    description: prescription.notes || prescription.description,
    sessionType: prescription.sessionType, optional: prescription.optional ?? false,
    requiredMeasurements: prescription.requiredMeasurements ?? [],
    plannedDurationMin: prescription.plannedDurationMin, plannedDurationMax: prescription.plannedDurationMax,
    plannedIntensity: prescription.plannedIntensity,
    ...(prescription.plannedRpeMin !== undefined ? { plannedRpeMin: prescription.plannedRpeMin } : {}),
    ...(prescription.plannedRpeMax !== undefined ? { plannedRpeMax: prescription.plannedRpeMax } : {}),
    components: components.map((component) => {
      const result = toPrescription(component); delete result.key; return result;
    }),
  };
};
module.exports = { preview, previewRoutine, templateFromSession, templateFromCanonical };

