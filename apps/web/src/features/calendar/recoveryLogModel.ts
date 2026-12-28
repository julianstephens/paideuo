import type {
  RecoveryActivityLog,
  RecoveryLogReceipt,
  ScheduleRecoverySnapshot,
} from "./scheduling";

export const outcomes = {
  unresolved: "Unresolved",
  completed_as_prescribed: "Completed as prescribed",
  modified: "Modified",
  skipped: "Skipped",
} as const;

export const initialActivities = (
  snapshot: ScheduleRecoverySnapshot,
  latest?: RecoveryLogReceipt | null,
): RecoveryActivityLog[] =>
  snapshot.activities.map(
    (activity) =>
      latest?.activities.find((entry) => entry.componentKey === activity.componentKey) ?? {
        componentKey: activity.componentKey,
        status: "unresolved",
        resolvedAt: null,
      },
  );

export const validActivity = (entry: RecoveryActivityLog): boolean =>
  entry != null &&
  typeof entry === "object" &&
  Object.hasOwn(outcomes, entry.status) &&
  (entry.status === "unresolved"
    ? entry.resolvedAt === null
    : Number.isSafeInteger(entry.resolvedAt) && (entry.resolvedAt ?? 0) > 0) &&
  (entry.actualDurationSeconds === undefined ||
    (["completed_as_prescribed", "modified"].includes(entry.status) &&
      Number.isInteger(entry.actualDurationSeconds) &&
      entry.actualDurationSeconds >= 0 &&
      entry.actualDurationSeconds <= 86400)) &&
  (entry.reason === undefined ||
    (["modified", "skipped"].includes(entry.status) &&
      typeof entry.reason === "string" &&
      entry.reason.trim().length > 0));

export const receiptMatches = (
  snapshot: ScheduleRecoverySnapshot,
  latest: RecoveryLogReceipt,
): boolean =>
  latest.schemaVersion === 1 &&
  latest.occurrenceKey === snapshot.occurrenceKey &&
  latest.snapshotHash === snapshot.snapshotHash &&
  latest.date === snapshot.date &&
  latest.snapshot?.snapshotHash === snapshot.snapshotHash &&
  Number.isSafeInteger(latest.version) &&
  latest.version > 0 &&
  Array.isArray(latest.activities) &&
  latest.activities.length === snapshot.activities.length &&
  latest.activities.every(validActivity) &&
  new Set(latest.activities.map((entry) => entry.componentKey)).size ===
    snapshot.activities.length &&
  snapshot.activities.every((activity) =>
    latest.activities.some((entry) => entry.componentKey === activity.componentKey),
  );

export const changeOutcome = (
  entry: RecoveryActivityLog,
  status: RecoveryActivityLog["status"],
  now: number,
): RecoveryActivityLog => {
  if (status === entry.status) return entry;
  return {
    componentKey: entry.componentKey,
    status,
    resolvedAt: status === "unresolved" ? null : now,
    ...(["modified", "skipped"].includes(status) && entry.reason ? { reason: entry.reason } : {}),
    ...(["completed_as_prescribed", "modified"].includes(status) &&
    entry.actualDurationSeconds !== undefined
      ? { actualDurationSeconds: entry.actualDurationSeconds }
      : {}),
  };
};
