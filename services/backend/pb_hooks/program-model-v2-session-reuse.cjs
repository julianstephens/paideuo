/* oxlint-disable import/no-commonjs */
// A library template is a source of authored values, not an execution identity.
// Reject fields that cannot round-trip through the native phase ledger.
const { normalizeDetails, assertReferences } = require("./program-model-v2-phase-components.cjs");
const fail = (field) => {
  throw new BadRequestError("This template cannot be copied without losing " + field + ".");
};
const text = (value, max, label, required = false) => {
  if (typeof value !== "string" || value.trim().length > max || (required && !value.trim()))
    fail(label);
  return value.trim();
};
const duration = (min, max) => {
  if (max != null && max !== min) fail("a duration range");
  if (min == null) return {};
  if (!Number.isSafeInteger(min) || min < 1 || min > 1440) fail("the prescribed duration");
  return { durationMinutes: min };
};
const preview = (db, owner, template) => {
  if (!["climbing", "strength", "conditioning", "mobility", "other"].includes(template.sessionType))
    fail("the session type");
  if (template.plannedIntensity || template.plannedRpeMin != null || template.plannedRpeMax != null)
    fail("session intensity or RPE");
  if (template.requiredMeasurements?.length) fail("session measurement requirements");
  if (!Array.isArray(template.components) || template.components.length > 24)
    fail("the component list");
  const components = template.components.map((c) => {
    if (!c || typeof c !== "object" || Array.isArray(c)) fail("component details");
    if (c.routine) fail("routine grouping");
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
      ["exerciseId", "classification", "instructions", "optional", "targets", "samplingProtocol"]
        .filter((k) => c[k] != null)
        .map((k) => [k, c[k]]),
    );
    return {
      title: text(c.name, 100, "the component name", true),
      ...duration(c.durationMin, c.durationMax),
      ...normalizeDetails(details),
    };
  });
  const session = {
    title: text(template.name, 100, "the session name", true),
    notes: text(template.description, 1000, "the session description"),
    sessionType: template.sessionType,
    priority: template.optional ? "optional" : "required",
    ...duration(template.plannedDurationMin, template.plannedDurationMax),
    components,
  };
  assertReferences(db, owner, [{ days: [{ workouts: [session] }] }]);
  return { session, templateId: template.id, updated: template.updated };
};
module.exports = { preview };
