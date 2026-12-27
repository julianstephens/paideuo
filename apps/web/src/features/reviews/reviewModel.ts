import type { PlanningVersionRef } from "../programs/structuralWorkspaceModel";
import type { V2RevisionCommand } from "../programs/v2RevisionApi";
import type { ComponentAdherence } from "../compliance/metrics";
import type { Goal } from "../annual-plan/seasonModel";

export type Ref = PlanningVersionRef;
export type Receipt<T> = Ref & { operationId: string; payload: T; replayed?: boolean };
export type Chain<T> = { key: string; latest: Receipt<T>; versions: Receipt<T>[] };
export type Selector =
  | { kind: "program" }
  | { kind: "calendarWeek"; weekStart: string }
  | { kind: "microcycle" | "mesocycle"; cycleInstanceKey: string };
export type Period = {
  key: string;
  selector: Selector;
  label: string;
  window: { start: string; end: string };
};
export type Notes = {
  worked: string;
  didNotWork: string;
  recoveryObservations: string;
  adjustments: string;
};
export const blankNotes: Notes = {
  worked: "",
  didNotWork: "",
  recoveryObservations: "",
  adjustments: "",
};
export type Metric =
  | { kind: "component"; exerciseId: string; field: string; unit: string }
  | { kind: "performance"; metricDefinitionId: string; fieldKey: string; unit: string };
export type Criterion = {
  comparison: "at_least" | "at_most" | "equal";
  threshold: number;
  aggregation: "all" | "mean" | "latest";
  minimumSamples: number;
};
export type Recommendation = {
  scope: "occurrence" | "source-prescription" | "cycle" | "program";
  action: "increase" | "decrease" | "maintain" | "substitute" | "recover";
  description: string;
};
export type Rule = {
  title: string;
  programId: string;
  status: "active" | "archived";
  metric: Metric;
  criterion: Criterion;
  recommendation: Recommendation;
};
export type Evaluation = {
  rule: Ref;
  title: string;
  metric: Metric;
  criterion: Criterion;
  recommendation: Recommendation;
  status: "eligible" | "not_met" | "insufficient_evidence";
  measured: number;
  missing: number;
  value: number | null;
  samples: (
    | {
        kind: "component";
        sessionId: string;
        sessionRevision: string | number;
        date: string;
        componentKey: string;
        value: number | null;
        unit: string;
      }
    | {
        kind: "performance";
        recordId: string;
        revision: number;
        localDate: string | null;
        recordedAt: string;
        value: number | null;
        unit: string;
      }
  )[];
};
export type ReviewEvidence = {
  programId: string;
  period: Period;
  asOfLocalDate: string;
  publicationVersion: number;
  selectionId: string;
  authorityBasis: string;
  sessions: {
    id: string;
    date: string;
    revision: number | string;
    status: string;
    evidenceHash: string;
  }[];
  checkIns: { id: string; date: string; evidenceHash: string }[];
  progression: Evaluation[];
};
export type Review = {
  programId: string;
  period: Period;
  evidenceHash: string;
  evidence: ReviewEvidence;
  notes: Notes;
};
export type TrackEvidence = {
  trackKey: string;
  name: string;
  contributions: number;
  contributionsInCompletedSessions: number;
  recordedComponents: number;
  timedActiveMs: number | null;
};
export type ReviewPreview = Omit<Review, "notes" | "programId"> & {
  version: number;
  total: {
    componentAdherence?: ComponentAdherence;
    compliance: {
      completed: number;
      scheduled: number;
      required: { scheduled: number; completed: number; skipped: number };
      plannedMinutes: number | null;
      actualMinutes: number | null;
      measuredCompletions: number;
      specifiedDurations: number;
    };
    averageRpe: number | null;
    recovery: Record<string, { mean: number | null; count: number }>;
  };
  protectedRestDays: number | null;
  trackEvidence: {
    tracks: TrackEvidence[];
    measuredSessions: number;
    unknownSessions: number;
    attributedActiveMs: number | null;
    unattributedActiveMs: number | null;
  };
};
export type Proposal =
  | { kind: "occurrence"; commands: V2RevisionCommand[] }
  | { kind: "structural"; draftId: string };
export type Change = { kind: string; identity: string; before: unknown; after: unknown };
export type Decision = {
  programId: string;
  review: Ref;
  evidenceHash: string;
  interpretation: string;
  proposal: Proposal;
  scope: string[];
  progressionRule: Ref | null;
  status: "proposed" | "applied" | "dismissed";
  previewId: string;
  previewHash: string;
  publicationVersion: number;
  authorityBasis: string;
  changes: Change[];
  resultingRevision: {
    status: string;
    publicationVersion: number;
    revisionReceiptId: string;
  } | null;
  resolution?: string;
};
export type ReviewWorkspace = {
  programId: string;
  publicationVersion: number;
  authorityBasis: string;
  periods: Period[];
  reviews: Chain<Review>[];
  decisions: Chain<Decision>[];
};
export type Observation = {
  recordId: string;
  revision: number;
  definitionVersion: number;
  recordedAt: string;
  localDate: string | null;
  value: number | null;
  unit: string;
  met: boolean | null;
};
export type Assessment = {
  evidence: {
    goal: Ref;
    target: Goal["target"];
    targetDate: string | null;
    declaredStatus: string;
    observations: Observation[];
    missingReferences: string[];
  };
  evidenceHash: string;
  status: "manual_assessment_required" | "met" | "not_met" | "insufficient_evidence";
  firstQualifying: Observation | null;
  latest: Observation | null;
  metByDeadline: boolean | null;
};
export type Attestation = "achieved" | "not_achieved" | "uncertain";
export type SavedAssessment = Assessment & {
  interpretation: string;
  attestation: Attestation | null;
  reviewReferences: Ref[];
};
export const exactRef = ({ key, version, contentHash }: Ref): Ref => ({
  key,
  version,
  contentHash,
});
export const sameRef = (a: Ref, b: Ref) =>
  a.key === b.key && a.version === b.version && a.contentHash === b.contentHash;
export const human = (s: string) =>
  s
    .replaceAll("_", " ")
    .replaceAll("-", " ")
    .replace(/^./, (c) => c.toUpperCase());
export const displayNumber = (n: number | null | undefined, unit = "") =>
  n == null ? "Not measured" : String(Math.round(n * 10) / 10) + unit;
export const nextPeriodKey = (
  periods: Period[],
  cycle: string | null,
  phase: string | null,
  today: string,
) =>
  periods.find((p) => p.selector.kind === "microcycle" && p.selector.cycleInstanceKey === cycle)
    ?.key ??
  periods.find((p) => p.selector.kind === "mesocycle" && p.selector.cycleInstanceKey === phase)
    ?.key ??
  periods.find(
    (p) => p.selector.kind === "microcycle" && p.window.start <= today && today <= p.window.end,
  )?.key ??
  periods.filter((p) => p.selector.kind === "microcycle" && p.window.end < today).at(-1)?.key ??
  periods[0]?.key ??
  "";
export const eligibleRule = (e: Evaluation | undefined) => e?.status === "eligible";
export const scopeFits = (scope: Recommendation["scope"] | undefined, proposal: Proposal) =>
  !scope ||
  (proposal.kind === "structural"
    ? ["cycle", "program"].includes(scope)
    : proposal.commands.length > 0 &&
      proposal.commands.every((c) =>
        scope === "occurrence"
          ? ["occurrence", "contribution"].includes(c.scope)
          : scope === "source-prescription" && c.scope === scope,
      ));
export const decisionIsCurrent = (d: Decision, w: ReviewWorkspace) =>
  d.status === "proposed" &&
  d.publicationVersion === w.publicationVersion &&
  d.authorityBasis === w.authorityBasis &&
  w.reviews.some((r) => sameRef(r.latest, d.review));
export const validReceipt = <T>(
  receipt: Receipt<T>,
  request: { operationId: string; expectedVersion: number },
  key: string,
) => {
  if (
    receipt.key !== key ||
    receipt.version !== request.expectedVersion + 1 ||
    receipt.operationId !== request.operationId ||
    !/^[a-f0-9]{64}$/.test(receipt.contentHash)
  )
    throw Error("Saved receipt could not be verified. Refresh before continuing.");
  return receipt;
};
