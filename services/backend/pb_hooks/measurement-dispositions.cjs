const parseUnavailable = (values, snapshot) => {
  if (!Array.isArray(values) || values.length > 2000) throw new BadRequestError("Enter valid unavailable measurements.");
  const components = new Map((snapshot.components ?? []).filter(c => !c.optional).map(c => [c.key, c]));
  const seen = new Set();
  return values.map(value => {
    const measurement = value?.measurement;
    const session = measurement?.scope === "session";
    const component = measurement?.scope === "component" ? components.get(measurement.componentKey) : null;
    const valid = session ? snapshot.requiredMeasurements?.includes(measurement.field) && !Object.hasOwn(measurement, "componentKey") : component?.targets?.requiredMeasurements?.includes(measurement.field);
    const key = JSON.stringify(session ? ["session", measurement.field] : ["component", measurement?.componentKey, measurement?.field]);
    if (!valid || snapshot.optional || snapshot.rest || snapshot.sessionType === "rest" || seen.has(key) ||
        typeof value.reason !== "string" || !value.reason.trim() || value.reason.length > 1000) {
      throw new BadRequestError("Choose a unique required measurement and explain why it is unavailable.");
    }
    seen.add(key);
    return { measurement: session ? { scope: "session", field: measurement.field } : { scope: "component", componentKey: measurement.componentKey, field: measurement.field }, reason: value.reason.trim() };
  });
};
module.exports = { parseUnavailable };
