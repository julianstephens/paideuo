import { resolveTrainingPeriod } from "../calendar/trainingPeriod.ts";
export type PublishedMember = {
  contributionIdentity: string;
  componentKey: string;
  trackKey: string;
  sourceRuleKey: string;
  recurrenceOrdinal: number;
  prescriptionVersion: number;
  order: number;
  required: boolean;
  prescriptionSnapshot: Record<string, unknown>;
  title: string;
  activity: "workout" | "rest" | "recovery" | "unclassified";
  recoveryAssignment: "reusable" | "one_off" | null;
};
export type PublishedWorkout = {
  executionId: string;
  stagingId: string;
  logicalKey: string;
  hostIdentity: string;
  plannedLocalDate: string;
  timezone: string;
  revision: number;
  snapshotHash: string;
  members: PublishedMember[];
};
const fail = (): never => {
  throw Error("Published V2 identity, evidence or authority is invalid.");
};
const object = (x: unknown): Record<string, unknown> =>
  x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : fail();
const list = (x: unknown) => (Array.isArray(x) ? x.map(object) : fail());
const key = (x: unknown) => (typeof x === "string" && x.trim() && x.length <= 240 ? x : fail());
const count = (x: unknown, min = 1) =>
  typeof x === "number" && Number.isSafeInteger(x) && x >= min ? x : fail();
const unique = (xs: unknown[]) => {
  if (new Set(xs).size !== xs.length) fail();
};
const disabled = (x: Record<string, unknown>) => {
  if (
    x.executionEnabled !== false ||
    x.completionEnabled !== false ||
    x.offlineSyncAuthority !== "unverified" ||
    "sessionId" in x ||
    "scheduledSessionId" in x
  )
    fail();
};
const date = (x: unknown) => {
  const d = key(x);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(d) ||
    !Number.isFinite(Date.parse(d + "T00:00:00Z")) ||
    new Date(d + "T00:00:00Z").toISOString().slice(0, 10) !== d
  )
    fail();
  return d;
};

export const inspectV2PublishedPlan = (value: unknown, programId: string): PublishedWorkout[] => {
  const data = object(value);
  disabled(data);
  if (
    data.schemaVersion !== 2 ||
    data.kind !== "v2_published_execution_collection" ||
    data.programId !== programId
  )
    fail();
  const seals = list(data.seals).map((s) => {
    const hash = key(s.snapshotHash);
    if (!/^[0-9a-f]{64}$/.test(hash)) fail();
    return [key(s.executionId), hash] as const;
  });
  unique(seals.map((s) => s[0]));
  const byId = new Map(seals);
  const workouts = list(data.items).map((item) => {
    disabled(item);
    if (
      item.schemaVersion !== 2 ||
      item.kind !== "v2_published_execution" ||
      item.state !== "published" ||
      item.programId !== programId
    )
      fail();
    const executionId = key(item.executionId),
      stagingId = key(item.stagingId),
      logicalKey = key(item.logicalKey),
      hostIdentity = key(item.hostIdentity);
    if ([stagingId, logicalKey, hostIdentity].includes(executionId)) fail();
    const snapshotHash = byId.get(executionId) ?? fail();
    const members = list(item.members).map((m): PublishedMember => {
      const prescriptionSnapshot = object(m.prescriptionSnapshot);
      // No inference from title, day, or absence of work. Preserve explicit
      // recovery/rest metadata only; unknown snapshots stay unclassified.
      const legacyType = prescriptionSnapshot.sessionType;
      const activity =
        prescriptionSnapshot.type === "recovery" ||
        prescriptionSnapshot.type === "rest" ||
        prescriptionSnapshot.type === "workout"
          ? prescriptionSnapshot.type
          : "type" in prescriptionSnapshot
            ? "unclassified"
            : legacyType === "rest"
              ? "rest"
              : typeof legacyType === "string" &&
                  ["climbing", "strength", "conditioning", "mobility", "other"].includes(legacyType)
                ? "workout"
                : "unclassified";
      const assignment = prescriptionSnapshot.recoveryAssignment;
      const kind =
        assignment && typeof assignment === "object" && !Array.isArray(assignment)
          ? (assignment as Record<string, unknown>).kind
          : null;
      if (typeof m.required !== "boolean") fail();
      return {
        contributionIdentity: key(m.contributionIdentity),
        componentKey: key(m.componentKey),
        trackKey: key(m.trackKey),
        sourceRuleKey: key(m.sourceRuleKey),
        recurrenceOrdinal: count(m.recurrenceOrdinal),
        prescriptionVersion: count(m.prescriptionVersion),
        order: count(m.order, 0),
        required: m.required as boolean,
        prescriptionSnapshot,
        title:
          typeof prescriptionSnapshot.title === "string" && prescriptionSnapshot.title.trim()
            ? prescriptionSnapshot.title
            : key(m.sourceRuleKey),
        activity,
        recoveryAssignment: kind === "reusable" || kind === "one_off" ? kind : null,
      };
    });
    if (!members.length) fail();
    unique(members.map((m) => m.order));
    return {
      executionId,
      stagingId,
      logicalKey,
      hostIdentity,
      snapshotHash,
      plannedLocalDate: date(item.plannedLocalDate),
      timezone: key(item.timezone),
      revision: count(item.revision),
      members: members.sort((a, b) => a.order - b.order),
    };
  });
  if (workouts.length !== seals.length) fail();
  unique(workouts.map((w) => w.executionId));
  unique(workouts.map((w) => w.logicalKey));
  unique(workouts.map((w) => w.stagingId));
  unique(workouts.flatMap((w) => w.members.map((m) => m.contributionIdentity)));
  unique(workouts.flatMap((w) => w.members.map((m) => m.componentKey)));
  return workouts.sort(
    (a, b) =>
      a.plannedLocalDate.localeCompare(b.plannedLocalDate) ||
      a.logicalKey.localeCompare(b.logicalKey),
  );
};

// The workspace is verified against the selected publication, not the time of
// its latest fetch. Include the authority version for structural-only revisions
// and the exact identity fields used to validate assignment coverage.
export const publishedWorkspaceIdentity = (
  workouts: readonly PublishedWorkout[],
  authorityVersion?: number,
) => [
  authorityVersion ?? null,
  [...workouts]
    .sort((a, b) => a.executionId.localeCompare(b.executionId))
    .map((w) => [
      w.executionId,
      w.revision,
      w.snapshotHash,
      w.plannedLocalDate,
      w.timezone,
      [...w.members]
        .sort((a, b) => a.contributionIdentity.localeCompare(b.contributionIdentity))
        .map((m) => [m.contributionIdentity, m.trackKey]),
    ]),
];

export type PublishedPlanFilter = "upcoming" | "history" | "all";
export const PUBLISHED_PAGE_SIZE = 8;

// Presentation only: pagination does not change or omit publication evidence
// from the validated read model. Dates are compared as displayed civil dates.
export const publishedPlanPage = (
  workouts: PublishedWorkout[],
  today: string,
  requestedFilter: PublishedPlanFilter | undefined,
  requestedPage: number,
) => {
  const ordered = [...workouts].sort(
    (a, b) =>
      a.plannedLocalDate.localeCompare(b.plannedLocalDate) ||
      a.logicalKey.localeCompare(b.logicalKey),
  );
  const upcoming = ordered.filter((workout) => workout.plannedLocalDate >= today);
  const history = ordered.filter((workout) => workout.plannedLocalDate < today);
  const filter = requestedFilter ?? (upcoming.length ? "upcoming" : "history");
  const filtered =
    filter === "upcoming" ? upcoming : filter === "history" ? [...history].reverse() : ordered;
  const pageCount = Math.ceil(filtered.length / PUBLISHED_PAGE_SIZE);
  const page = Math.min(Math.max(0, Math.floor(requestedPage)), Math.max(0, pageCount - 1));
  const start = page * PUBLISHED_PAGE_SIZE;
  return {
    filter,
    page,
    pageCount,
    start,
    total: ordered.length,
    filteredCount: filtered.length,
    upcomingCount: upcoming.length,
    historyCount: history.length,
    items: filtered.slice(start, start + PUBLISHED_PAGE_SIZE),
  };
};

export const publishedWorkoutPeriod = (w: PublishedWorkout) => {
  const snapshot = w.members[0]?.prescriptionSnapshot;
  const first = snapshot?.trainingPeriod;
  if (w.members.length === 1) return resolveTrainingPeriod(first, snapshot?.title);
  return (first === "am" || first === "midday" || first === "pm") &&
    w.members.every((m) => m.prescriptionSnapshot.trainingPeriod === first)
    ? first
    : "flexible";
};
export const publishedPlannedMinutes = (workouts: PublishedWorkout[]) => {
  const durations = workouts.flatMap((w) =>
    w.members.map((m) => m.prescriptionSnapshot.plannedDurationMin),
  );
  return durations.every(
    (v): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0,
  )
    ? durations.reduce((sum, v) => sum + v, 0)
    : null;
};

export const canAdjustPublishedOccurrence = (
  workout: PublishedWorkout,
  state: {
    canAdjust: boolean;
    readOnly: boolean;
    enabled: boolean;
    completed: Set<string>;
    today: string;
  },
) =>
  state.canAdjust &&
  !state.readOnly &&
  state.enabled &&
  !state.completed.has(workout.executionId) &&
  workout.plannedLocalDate >= state.today;

// Derive the editing boundary in the publication's civil timezone rather than
// the browser's timezone. An invalid or unknown zone must not grant authoring.
export const publishedCivilToday = (timezone?: string, instant = new Date()) => {
  if (!timezone) return undefined;
  try {
    const parts = new Intl.DateTimeFormat("en", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(instant);
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value;
    return part("year") + "-" + part("month") + "-" + part("day");
  } catch {
    return undefined;
  }
};
