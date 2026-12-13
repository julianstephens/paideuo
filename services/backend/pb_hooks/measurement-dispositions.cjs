const parseUnavailable = (values, snapshot, completion, results) => {
  if (!Array.isArray(values) || values.length > 2000) throw new BadRequestError("Enter valid unavailable measurements.");
  const components = new Map((snapshot.components ?? []).filter(c => !c.optional).map(c => [c.key, c]));
  const seen = new Set();
  return values.map(value => {
    const measurement = value?.measurement;
    const scope = measurement?.scope;
    const component = components.get(measurement?.componentKey);
    let valid = false;
    if (scope === "session") valid = snapshot.requiredMeasurements?.includes(measurement.field) && !Object.hasOwn(measurement, "componentKey");
    if (scope === "component") valid = component?.targets?.requiredMeasurements?.includes(measurement.field);
    if (scope === "cue" && component) {
      const { reachedCueRequirements } = require(__hooks + "/required-cues.cjs");
      valid = reachedCueRequirements(component, completion, (results ?? []).find(r => r.componentKey === component.key))
        .some(c => c.cueKey === measurement.cueKey && c.field === measurement.field);
    }
    const key = JSON.stringify([scope, measurement?.componentKey, measurement?.cueKey, measurement?.field]);
    if (!valid || snapshot.optional || snapshot.rest || snapshot.sessionType === "rest" || seen.has(key) ||
        typeof value.reason !== "string" || !value.reason.trim() || value.reason.length > 1000) {
      throw new BadRequestError("Choose a unique required measurement and explain why it is unavailable.");
    }
    seen.add(key);
    return { measurement: { scope, ...(scope !== "session" ? { componentKey: measurement.componentKey } : {}),
      ...(scope === "cue" ? { cueKey: measurement.cueKey } : {}), field: measurement.field }, reason: value.reason.trim() };
  });
};
module.exports = { parseUnavailable };
