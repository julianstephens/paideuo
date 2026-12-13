import { missingRequiredMeasurements } from "./measurementCompleteness.ts";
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

function localDate(timezone: string, now: Date): string | null {
  if (!timezone) return null;
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(now);
    const part = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find(p => p.type === type)?.value;
    return `${part("year")}-${part("month")}-${part("day")}`;
  } catch {
    return null;
  }
}

/** Owner scope comes from authenticated queries; program scope is explicit here. */
export function planningDecisions({
  sessions, programId, pendingRevisions, now,
}: AttentionInput): PlanningDecision[] {
  const decisions = new Map<string, PlanningDecision>();
  const dates = new Map<string, string | null>();
  for (const session of sessions) {
    if (session.programId !== programId) continue;
    const prescription = session.prescription;
    if (session.status === "rest" || prescription.sessionType === "rest" ||
        prescription.kind === "rest" || prescription.rest || prescription.optional) continue;
    const missing = missingRequiredMeasurements(session);
    if (missing.length) {
      const key = "incomplete-required-record:" + session.id;
      decisions.set(key, {
        key, kind: "incomplete-required-record", severity: "high", programId,
        sourceIds: [session.id], date: session.completion?.completedDate ?? session.scheduledDate,
        title: prescription.title,
        detail: "Missing required records: " + missing.map(item => item.component + " – " + item.label).join("; "),
        evidence: missing.map(item => ({ label: item.component, value: item.label })),
        actionLabel: "Edit workout record",
        to: "/schedule?" + new URLSearchParams({
          date: session.scheduledDate, session: session.id, log: "true",
        }),
      });
    }
    if (!dates.has(session.timezone)) {
      dates.set(session.timezone, localDate(session.timezone, now));
    }
    const today = dates.get(session.timezone);
    const overdue = session.status === "planned" && today != null &&
      session.scheduledDate < today;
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
      to: "/schedule?" + new URLSearchParams({
        date: session.scheduledDate, session: session.id,
      }),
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
      to: "/programs/" + encodeURIComponent(programId),
    });
  }
  const priority = { high: 0, normal: 1 };
  return [...decisions.values()].sort((a, b) =>
    priority[a.severity] - priority[b.severity] ||
    (a.date ?? "").localeCompare(b.date ?? "") ||
    a.key.localeCompare(b.key));
}
