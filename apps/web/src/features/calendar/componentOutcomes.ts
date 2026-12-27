import type { ComponentExecution } from "./scheduling";

export const executionStatusLabels = {
  unresolved: "Unresolved",
  completed_as_prescribed: "As prescribed",
  modified: "Modified",
  skipped: "Skipped",
} satisfies Record<ComponentExecution["status"], string>;

export const acceptsExecutionReason = (status: ComponentExecution["status"]) =>
  status === "modified" || status === "skipped";

export const declareOutcome = (
  entries: ComponentExecution[],
  componentKey: string,
  status: ComponentExecution["status"] | "",
  now: number,
  reason?: string,
): ComponentExecution[] => {
  const previous = entries.find((entry) => entry.componentKey === componentKey);
  const remaining = entries.filter((entry) => entry.componentKey !== componentKey);
  if (!status) return remaining;
  const text = acceptsExecutionReason(status) ? (reason ?? previous?.reason ?? "").trim() : "";
  const entry: ComponentExecution = {
    componentKey,
    status,
    resolvedAt:
      status === "unresolved"
        ? null
        : previous?.status === status && (previous.reason ?? "") === text
          ? previous.resolvedAt
          : now,
    ...(text ? { reason: text } : {}),
  };
  return previous
    ? entries.map((value) => (value.componentKey === componentKey ? entry : value))
    : [...remaining, entry];
};

export const outcomeSubmission = (
  keys: string[],
  current: ComponentExecution[],
  original: ComponentExecution[],
  completed: boolean,
): { valid: boolean; componentExecutions?: ComponentExecution[] } => {
  const order = (values: ComponentExecution[]) =>
    keys.flatMap((key) => values.filter((entry) => entry.componentKey === key));
  const ordered = order(current);
  const valid =
    new Set(current.map(({ componentKey }) => componentKey)).size === current.length &&
    ordered.length === current.length &&
    (completed || current.length === 0 || current.length === keys.length);
  return {
    valid,
    ...(JSON.stringify(ordered) === JSON.stringify(order(original))
      ? {}
      : { componentExecutions: ordered }),
  };
};
