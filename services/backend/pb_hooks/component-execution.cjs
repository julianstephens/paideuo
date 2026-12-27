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

const validProjection = (executions, prescription) => {
  if (executions === undefined) return true;
  if (!Array.isArray(executions)) return false;
  const keys = new Set(prescription.components.map((component) => component.key));
  const seen = new Set();
  return executions.every((entry) => {
    if (!object(entry)) return false;
    const { componentKey, ...lifecycle } = entry;
    if (
      typeof componentKey !== "string" ||
      !componentKey ||
      !keys.has(componentKey) ||
      seen.has(componentKey) ||
      !validLifecycle(lifecycle)
    )
      return false;
    seen.add(componentKey);
    return true;
  });
};

module.exports = {
  validLifecycle,
  validMemberComponent,
  projectedExecution,
  hasActual,
  validProjection,
};
