import type { components } from "../../../../../packages/contracts/generated/api";
import { apiRequest } from "../../lib/api/request";
import type { PrescriptionComponent } from "../prescriptions/components";
import type { PrescriptionFields } from "../programs/programs";

export type ScheduleRequest = { startDate: string; timezone: string };
export type ProgramSchedule = ScheduleRequest & { id: string; status: "active" | "completed" };
export type SessionSnapshot = PrescriptionFields & { components: PrescriptionComponent[] };
type DatedPrescription = { scheduledDate: string; prescription: SessionSnapshot };
type RevisionSession = DatedPrescription & {
  slotPosition: number;
  sourceAttribution?: { blockName: string; weekPosition: number; weekLabel: string } | null;
};
export type ScheduleChange = {
  id: string;
  kind: "add" | "update" | "remove" | "keep-moved";
  before: RevisionSession | null;
  after: RevisionSession | null;
  programDate?: string;
  manuallyMoved?: boolean;
  blockedReason: string | null;
};
export type RevisionPreview = { revision: string; changes: ScheduleChange[] };
export type ApplyRevisions = { revision: string; changeIds: string[]; operationId: string };
export type SchedulePreview = {
  revision: string;
  sessions: (DatedPrescription & { sourcePrescriptionId: string; slotPosition: number })[];
};
export type SessionCompletion = components["schemas"]["SessionCompletion"];
export type ComponentExecution = components["schemas"]["ComponentExecution"];
export type ComponentResult = components["schemas"]["ComponentResult"];
export type ComponentObservation = components["schemas"]["ComponentObservation"];
export type SessionExecution =
  | {
      action: "complete" | "edit-completion";
      completion: SessionCompletion;
      componentResults: ComponentResult[];
      componentExecutions?: ComponentExecution[];
    }
  | { action: "skip" | "restore" };
export type SessionExecutionState = components["schemas"]["SessionExecutionState"];
export type CalendarSession = components["schemas"]["CalendarSession"];
export type CalendarReport = components["schemas"]["CalendarReport"];
export type ScheduleCard = components["schemas"]["ScheduleCard"];
export type ScheduleOverview = components["schemas"]["ScheduleOverview"];
export type ScheduleCycleContext = components["schemas"]["ScheduleCycleContext"];
export type ScheduleRecoveryAssignment = components["schemas"]["ScheduleRecoveryAssignment"];
export type ScheduleRecoverySnapshot = components["schemas"]["ScheduleRecoverySnapshot"];

export type RecoveryActivityLog = components["schemas"]["RecoveryActivityLog"];
export type RecoveryLogWrite = components["schemas"]["RecoveryLogWrite"];
export type RecoveryLogReceipt = components["schemas"]["RecoveryLogReceipt"];
export type RecoveryLogSaveResponse = components["schemas"]["RecoveryLogSaveResponse"];
export type RecoveryLogHistory = components["schemas"]["RecoveryLogHistory"];
export type RecoveryLogRange = components["schemas"]["RecoveryLogRange"];

const schedulePath = (programId: string) =>
  `/api/paideuo/programs/${encodeURIComponent(programId)}/schedule`;

const sessionPath = (sessionId: string) =>
  "/api/paideuo/calendar/sessions/" + encodeURIComponent(sessionId);

export const schedulingApi = {
  createOneOff: (fields: DatedPrescription & { timezone: string; operationId: string }) =>
    apiRequest<{ id: string }>("/api/paideuo/calendar/sessions", "POST", fields),
  preview: (programId: string, fields: ScheduleRequest) =>
    apiRequest<SchedulePreview>(schedulePath(programId) + "/preview", "POST", fields),
  confirm: (programId: string, fields: ScheduleRequest, revision: string) =>
    apiRequest<ProgramSchedule>(schedulePath(programId), "POST", { ...fields, revision }),
  previewRevisions: (programId: string, signal: AbortSignal) =>
    apiRequest<RevisionPreview>(
      schedulePath(programId) + "/revisions/preview",
      "POST",
      undefined,
      signal,
    ),
  applyRevisions: (programId: string, selection: ApplyRevisions) =>
    apiRequest<{ applied: number }>(
      schedulePath(programId) + "/revisions/apply",
      "POST",
      selection,
    ),
  reschedule: (session: CalendarSession, scheduledDate: string) =>
    apiRequest<{ id: string; scheduledDate: string }>(sessionPath(session.id), "PATCH", {
      revision: session.revision,
      scheduledDate,
    }),
  edit: (session: CalendarSession, prescription: SessionSnapshot) =>
    apiRequest<{ id: string }>(sessionPath(session.id) + "/prescription", "PATCH", {
      revision: session.revision,
      prescription,
    }),
  deleteSession: (session: CalendarSession) =>
    apiRequest<{ id: string }>(sessionPath(session.id), "DELETE", { revision: session.revision }),
  execute: (sessionId: string, revision: string, execution: SessionExecution) =>
    apiRequest<SessionExecutionState>(sessionPath(sessionId) + "/execution", "PATCH", {
      ...execution,
      revision,
    }),
  correctComponentExecutions: (
    id: string,
    revision: string,
    componentExecutions: ComponentExecution[],
  ) =>
    apiRequest<SessionExecutionState>(sessionPath(id) + "/component-executions", "PATCH", {
      revision,
      componentExecutions,
    }),
  attentionCandidates: (programId: string | null, signal: AbortSignal) =>
    apiRequest<CalendarSession[]>(
      "/api/paideuo/calendar/attention" +
        (programId ? "?" + new URLSearchParams({ program: programId }) : ""),
      "GET",
      undefined,
      signal,
    ),
  overview: (start: string, end: string, signal?: AbortSignal) =>
    apiRequest<ScheduleOverview>(
      "/api/paideuo/calendar/overview?" + new URLSearchParams({ start, end }),
      "GET",
      undefined,
      signal,
    ),
  recovery: (occurrenceKey: string, date: string, snapshotHash: string, signal?: AbortSignal) =>
    apiRequest<ScheduleRecoverySnapshot>(
      "/api/paideuo/calendar/recovery/" +
        encodeURIComponent(occurrenceKey) +
        "?" +
        new URLSearchParams({ date, snapshotHash }),
      "GET",
      undefined,
      signal,
    ),
  recoveryLog: (occurrenceKey: string, signal?: AbortSignal) =>
    apiRequest<RecoveryLogHistory>(
      "/api/paideuo/calendar/recovery/" + encodeURIComponent(occurrenceKey) + "/logs",
      "GET",
      undefined,
      signal,
    ),
  recoveryLogs: (start: string, end: string, signal?: AbortSignal) =>
    apiRequest<RecoveryLogRange>(
      "/api/paideuo/calendar/recovery/logs?" + new URLSearchParams({ start, end }),
      "GET",
      undefined,
      signal,
    ),
  saveRecoveryLog: (request: RecoveryLogWrite) =>
    apiRequest<RecoveryLogSaveResponse>("/api/paideuo/calendar/recovery/logs", "POST", request),
  session: (id: string, date: string, signal?: AbortSignal) =>
    apiRequest<CalendarSession>(
      sessionPath(id) + "?" + new URLSearchParams({ date }),
      "GET",
      undefined,
      signal,
    ),
  calendar: (start: string, end: string, signal: AbortSignal) =>
    apiRequest<CalendarReport>(
      "/api/paideuo/calendar?" + new URLSearchParams({ start, end, summary: "true" }),
      "GET",
      undefined,
      signal,
    ),
};

export const calendarKey = (ownerId: string) => ["calendar", ownerId] as const;

export const scheduleOverviewKey = (ownerId: string, start: string, end: string) =>
  [...calendarKey(ownerId), "overview", start, end] as const;
export const scheduleSessionKey = (
  ownerId: string,
  card: Pick<ScheduleCard, "id" | "scheduledDate" | "revision">,
) => [...calendarKey(ownerId), "session", card.id, card.scheduledDate, card.revision] as const;
