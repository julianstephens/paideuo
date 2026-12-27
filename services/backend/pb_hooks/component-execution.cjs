/* oxlint-disable import/no-commonjs */
// Execution lifecycle is athlete-declared evidence, not a measurement result.
// A missing lifecycle is unknown (including receipts written by old clients).
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const object = (value) => value && typeof value === "object" && !Array.isArray(value);
const statuses = ["unresolved", "completed_as_prescribed", "modified", "skipped"];
const validLifecycle = (value) =>
  object(value) &&
  Object.keys(value).every((key) => ["status", "resolvedAt", "reason"].includes(key)) &&
  statuses.includes(value.status) &&
  own(value, "resolvedAt") &&
  (value.status === "unresolved"
    ? value.resolvedAt === null
    : Number.isSafeInteger(value.resolvedAt) &&
      value.resolvedAt > 0 &&
      Number.isFinite(new Date(value.resolvedAt).getTime())) &&
  (!own(value, "reason") ||
    (["modified", "skipped"].includes(value.status) &&
      typeof value.reason === "string" &&
      value.reason.trim().length > 0 &&
      value.reason.length <= 10000));

// The original two-state field is retained for compatibility with stored
// receipts. It is not a source of explicit prescription adherence evidence.
const validMemberComponent = (component) =>
  ["completed", "skipped"].includes(component.status) &&
  (!own(component, "execution") ||
    (validLifecycle(component.execution) &&
      component.status ===
        (["completed_as_prescribed", "modified"].includes(component.execution.status)
          ? "completed"
          : "skipped")));

const projectedExecution = (component, componentKey) =>
  own(component, "execution") ? { componentKey, ...component.execution } : null;

// Explicit lifecycle must not suppress measured actuals; old receipts retain
// their original projection semantics without being retrospectively upgraded.
const hasActual = (component) =>
  component.actual != null && (own(component, "execution") || component.status === "completed");

// Imported and edited outcomes have a single canonical representation. Do
// not normalize omitted fields into an empty list at the request boundary.
const normalizeEntries = (executions, limit = 1000) => {
  if (!Array.isArray(executions) || executions.length > limit)
    throw Error("Provide at most 1,000 component execution outcomes.");
  const seen = new Set();
  return executions.map((entry) => {
    if (!object(entry)) throw Error("Invalid component execution outcome.");
    const { componentKey, ...lifecycle } = entry;
    if (
      typeof componentKey !== "string" ||
      !componentKey ||
      seen.has(componentKey) ||
      !validLifecycle(lifecycle)
    )
      throw Error("Component execution outcomes require unique keys and valid explicit statuses.");
    seen.add(componentKey);
    return {
      componentKey,
      status: lifecycle.status,
      resolvedAt: lifecycle.resolvedAt,
      ...(own(lifecycle, "reason") ? { reason: lifecycle.reason } : {}),
    };
  });
};

const normalizeForSnapshot = (executions, prescription, requireAll = false, limit = 1000) => {
  const entries = normalizeEntries(executions, limit);
  const components = prescription.components ?? [];
  const keys = new Map(components.map((component, position) => [component.key, position]));
  if (
    keys.size !== components.length ||
    entries.some((entry) => !keys.has(entry.componentKey)) ||
    (requireAll && entries.length !== components.length)
  )
    throw Error("Component execution outcomes must match the scheduled workout snapshot.");
  return entries.sort((a, b) => keys.get(a.componentKey) - keys.get(b.componentKey));
};

const validProjection = (executions, prescription) => {
  if (executions === undefined) return true;
  try {
    normalizeForSnapshot(executions, prescription, false, Infinity);
    return true;
  } catch {
    return false;
  }
};

module.exports = {
  validLifecycle,
  validMemberComponent,
  projectedExecution,
  hasActual,
  validProjection,
  normalizeEntries,
  normalizeForSnapshot,
};
