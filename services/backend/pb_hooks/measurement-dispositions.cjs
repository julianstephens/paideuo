const parseUnavailable = (values, snapshot) => {
  if (!Array.isArray(values) || values.length > 2000) throw new BadRequestError("Enter valid unavailable measurements.");
  const components = new Map((snapshot.components ?? []).filter(c => !c.optional).map(c => [c.key, c]));
  const seen = new Set();
  return values.map(value => {
    const component = components.get(value?.componentKey);
    const key = JSON.stringify([value?.componentKey, value?.field]);
    if (!component || snapshot.optional || snapshot.rest || snapshot.sessionType === "rest" ||
        !component.targets?.requiredMeasurements?.includes(value.field) || seen.has(key) ||
        typeof value.reason !== "string" || !value.reason.trim() || value.reason.length > 1000) {
      throw new BadRequestError("Choose a unique required measurement and explain why it is unavailable.");
    }
    seen.add(key);
    return { componentKey: value.componentKey, field: value.field, reason: value.reason.trim() };
  });
};
module.exports = { parseUnavailable };
