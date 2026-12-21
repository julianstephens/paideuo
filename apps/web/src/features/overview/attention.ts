import { sessionCalendarUrl } from "../calendar/session-links.ts";
import { persistedMeasurementCompleteness } from "./measurementCompleteness.ts";
import type { CalendarSession } from "../calendar/scheduling";

export type PlanningDecision = {
  key: string;
  kind: "missed-required-work" | "pending-schedule-revision" | "incomplete-required-record";
  severity: "high" | "normal";
  programId: string | null;
  sourceIds: string[];
  date: string | null;
  title: string;
  detail: string;
  evidence: { label: string; value: string }[];
  actionLabel: string;
  to: string;
};

type AttentionInput = {
  sessions: CalendarSession[];
  programId: string | null;
  pendingRevisions: boolean;
  now: Date;
};

const localDate = (timezone: string, now: Date): string | null => {
  if (!timezone) return null;
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(now);
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value;
    return `${part("year")}-${part("month")}-${part("day")}`;
  } catch {
    return null;
  }
};

/** Owner scope comes from authenticated queries; program scope is explicit here. */
export const planningDecisions = ({
  sessions,
  programId,
  pendingRevisions,
  now,
}: AttentionInput): PlanningDecision[] => {
  const decisions = new Map<string, PlanningDecision>();
  const dates = new Map<string, string | null>();
  for (const session of sessions) {
    if (session.programId !== programId) continue;
    const prescription = session.prescription;
    if (
      session.status === "rest" ||
      prescription.sessionType === "rest" ||
      prescription.kind === "rest" ||
      prescription.rest ||
      prescription.optional
    )
      continue;
    const missing = persistedMeasurementCompleteness(session).missing;
    if (missing.length) {
      const key = "incomplete-required-record:" + session.id;
      decisions.set(key, {
        key,
        kind: "incomplete-required-record",
        severity: "high",
        programId,
        sourceIds: [session.id],
        date: session.completion?.completedDate ?? session.scheduledDate,
        title: prescription.title,
        detail: `${missing.length} required measurement${missing.length === 1 ? "" : "s"} missing from the completed workout.`,
        evidence: missing.map((item) => ({ label: item.component, value: item.label })),
        actionLabel: "Edit workout record",
        to: sessionCalendarUrl(session.scheduledDate, session.id, true),
      });
    }
    if (!dates.has(session.timezone)) {
      dates.set(session.timezone, localDate(session.timezone, now));
    }
    const today = dates.get(session.timezone);
    const overdue = session.status === "planned" && today != null && session.scheduledDate < today;
    if (!overdue) continue;
    const key = "missed-required-work:" + session.id;
    decisions.set(key, {
      key,
      kind: "missed-required-work",
      severity: "high",
      programId,
      sourceIds: [session.id],
      date: session.scheduledDate,
      title: prescription.title,
      detail: "Required workout is past due; no execution decision recorded",
      evidence: [
        { label: "Scheduled date", value: session.scheduledDate },
        { label: "Status", value: "Overdue" },
      ],
      actionLabel: "Review workout",
      to: sessionCalendarUrl(session.scheduledDate, session.id),
    });
  }
  if (programId && pendingRevisions) {
    const key = "pending-schedule-revision:" + programId;
    decisions.set(key, {
      key,
      kind: "pending-schedule-revision",
      severity: "high",
      programId,
      sourceIds: [programId],
      date: null,
      title: "Program schedule revisions",
      detail: "Program schedule requires revision review",
      evidence: [{ label: "Schedule review pending", value: "Yes" }],
      actionLabel: "Review program schedule",
      to: "/programs/" + encodeURIComponent(programId) + "?reviewSchedule=true",
    });
  }
  const priority = { high: 0, normal: 1 };
  const kindPriority = {
    "pending-schedule-revision": 0,
    "incomplete-required-record": 1,
    "missed-required-work": 2,
  };
  return [...decisions.values()].sort(
    (a, b) =>
      priority[a.severity] - priority[b.severity] ||
      kindPriority[a.kind] - kindPriority[b.kind] ||
      (a.date ?? "").localeCompare(b.date ?? "") ||
      a.key.localeCompare(b.key),
  );
};

type Source<T> = ({ status: "ready" } & T) | { status: "loading" | "error" };
export type AttentionFeed = {
  decisions: PlanningDecision[];
  indeterminate: {
    sessionId: string;
    title: string;
    component: string;
    reason: string;
    to: string;
  }[];
  loading: string[];
  errors: string[];
  state: "ready" | "loading" | "error" | "partial";
};
export const attentionFeed = (input: {
  scope: Source<{ programId: string | null }>;
  calendar: Source<{ sessions: CalendarSession[] }>;
  revisions: Source<{ pending: boolean }>;
  now: Date;
}): AttentionFeed => {
  const { scope, calendar, revisions, now } = input;
  if (scope.status !== "ready")
    return {
      decisions: [],
      indeterminate: [],
      loading: scope.status === "loading" ? ["program scope"] : [],
      errors: scope.status === "error" ? ["program scope"] : [],
      state: scope.status,
    };
  const sources = [
    { label: "workout records", status: calendar.status },
    ...(scope.programId ? [{ label: "schedule revisions", status: revisions.status }] : []),
  ];
  const loading = sources.filter((s) => s.status === "loading").map((s) => s.label);
  const errors = sources.filter((s) => s.status === "error").map((s) => s.label);
  const decisions = planningDecisions({
    sessions: calendar.status === "ready" ? calendar.sessions : [],
    programId: scope.programId,
    pendingRevisions: !!scope.programId && revisions.status === "ready" && revisions.pending,
    now,
  });
  const indeterminate =
    calendar.status === "ready"
      ? calendar.sessions
          .filter((s) => s.programId === scope.programId)
          .flatMap((session) =>
            persistedMeasurementCompleteness(session).indeterminate.map((item) => ({
              sessionId: session.id,
              title: session.prescription.title,
              component: item.component,
              reason: item.reason,
              to: sessionCalendarUrl(session.scheduledDate, session.id, true),
            })),
          )
      : [];
  const ready = sources.some((s) => s.status === "ready");
  return {
    decisions,
    indeterminate,
    loading,
    errors,
    state:
      loading.length || errors.length
        ? ready
          ? "partial"
          : errors.length
            ? "error"
            : "loading"
        : "ready",
  };
};
