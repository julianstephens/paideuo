// Client working-copy commands for the existing canonical planning graph.
// Persistence and sealing remain the structural save/preview/commit service.
import { pinForSession } from "./sessionReuseModel.ts";
import {
  editStructuralModel,
  instanceEditable,
  patternEditable,
  type EditBasis,
  type EditScope,
} from "./structuralEditingModel.ts";
import {
  civilOffset,
  microcycles,
  programTrackForLocal,
  sourceDays,
  type CycleInstance,
  type DayPolicy,
  type PlanningWindow,
  type ProgramTrainingTrack,
  type TrackColorId,
  type TrackPriority,
  type SessionPlacement,
  type StructuralModel,
} from "./structuralWorkspaceModel.ts";
const fail = (message: string): never => {
  throw Error(message);
};
const check = (ok: unknown, message: string) => {
  if (!ok) fail(message);
};
const id = (prefix: string) => prefix + "-" + crypto.randomUUID();
type KeyFactory = (prefix: string) => string;
const dayKey = (
  a: { cycleKey: string; dayIndex: number },
  b: { cycleKey: string; dayIndex: number },
) => a.cycleKey === b.cycleKey && a.dayIndex === b.dayIndex;
const assignmentKey = (
  a: SessionPlacement,
  b: { cycleKey: string; dayIndex: number; assignmentKey: string },
) => dayKey(a, b) && a.assignmentKey === b.assignmentKey;
const instance = (m: StructuralModel, key: string) =>
  microcycles(m).find((c) => c.key === key) ?? fail("Choose an existing microcycle.");
const ensurePattern = (m: StructuralModel, b: EditBasis, i: CycleInstance) => {
  check(
    instanceEditable(i, b) && patternEditable(m, i.cycleKey, b),
    "Planning metadata is shared with an earlier protected cycle. Choose an entirely editable future pattern.",
  );
};
export const dayPolicy = (m: StructuralModel, cycleKey: string, dayIndex: number) =>
  m.planning?.dayPolicies?.find((p) => p.cycleKey === cycleKey && p.dayIndex === dayIndex);
export const sessionPlacement = (
  m: StructuralModel,
  cycleKey: string,
  dayIndex: number,
  assignmentKey: string,
) =>
  m.planning?.placements?.find(
    (p) => p.cycleKey === cycleKey && p.dayIndex === dayIndex && p.assignmentKey === assignmentKey,
  );
export const clockMinutes = (value: string) =>
  /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
    ? Number(value.slice(0, 2)) * 60 + Number(value.slice(3))
    : value === "24:00"
      ? 1440
      : NaN;
export const clockText = (minutes: number) =>
  String(Math.floor(minutes / 60)).padStart(2, "0") + ":" + String(minutes % 60).padStart(2, "0");
const integer = (v: number, min: number, max: number) =>
  Number.isSafeInteger(v) && v >= min && v <= max;
const validWindow = (w: PlanningWindow) =>
  !!w.key &&
  Number.isFinite(clockMinutes(w.startLocalTime)) &&
  clockMinutes(w.startLocalTime) < clockMinutes(w.endLocalTime) &&
  (!w.location || w.location.length <= 200) &&
  (!w.equipment ||
    (new Set(w.equipment).size === w.equipment.length &&
      w.equipment.length <= 100 &&
      w.equipment.every((e) => !!e.trim() && e.length <= 500)));
export const saveDayPolicy = (
  m: StructuralModel,
  b: EditBasis,
  instanceKey: string,
  policy: DayPolicy | null,
  index: number,
): StructuralModel => {
  const i = instance(m, instanceKey);
  ensurePattern(m, b, i);
  const d = sourceDays(m, i).find((d) => d.index === index) ?? fail("Choose a valid relative day.");
  const current = dayPolicy(m, i.cycleKey, index),
    placements = (m.planning?.placements ?? []).filter((p) =>
      dayKey(p, { cycleKey: i.cycleKey, dayIndex: index }),
    );
  if (!policy)
    check(!placements.length, "Remove each explicit placement before removing its day policy.");
  else {
    check(
      dayKey(policy, { cycleKey: i.cycleKey, dayIndex: index }),
      "The day policy must belong to this relative day.",
    );
    check(
      ["fixed", "movable"].includes(policy.flexibility) &&
        (!d.protectedRest || policy.flexibility === "fixed"),
      "Protected rest must remain fixed.",
    );
    check(
      policy.maxDurationMinutes === undefined || integer(policy.maxDurationMinutes, 0, 1440),
      "Daily budget must be between 0 and 1440 minutes.",
    );
    check(
      policy.windows.length <= 48 &&
        new Set(policy.windows.map((w) => w.key)).size === policy.windows.length &&
        policy.windows.every(validWindow),
      "Provide valid nonempty availability windows.",
    );
    const windows = [...policy.windows].sort(
      (a, b) => clockMinutes(a.startLocalTime) - clockMinutes(b.startLocalTime),
    );
    check(
      windows.every(
        (w, n) => !n || clockMinutes(windows[n - 1].endLocalTime) <= clockMinutes(w.startLocalTime),
      ),
      "Availability windows cannot overlap.",
    );
    check(
      placements.every((p) => policy.windows.some((w) => w.key === p.windowKey)),
      "Move or remove placements using a window before deleting it.",
    );
    check(
      !policy.recoveryProtocol || ["rest", "mixed"].includes(d.kind),
      "A recovery protocol requires a rest or mixed day.",
    );
  }
  if (!policy && !current) return m;
  const next = structuredClone(m);
  next.planning ??= {};
  next.planning.dayPolicies = (next.planning.dayPolicies ?? []).filter(
    (p) => !dayKey(p, { cycleKey: i.cycleKey, dayIndex: index }),
  );
  if (policy) next.planning.dayPolicies.push(structuredClone(policy));
  return next;
};

export type PlacementIssue = { code: string; date: string; message: string };
// Mirror existing backend assessment for immediate feedback. It is not a
// publication receipt; the backend preview remains the final authority.
export const placementIssues = (
  m: StructuralModel,
  b: EditBasis,
  cycleKey: string,
  index: number,
): PlacementIssue[] => {
  const policy = dayPolicy(m, cycleKey, index);
  if (!policy) return [];
  const issues: PlacementIssue[] = [];
  for (const i of microcycles(m).filter((c) => c.cycleKey === cycleKey)) {
    const d = sourceDays(m, i).find((d) => d.index === index);
    if (!d) continue;
    const date = civilOffset(b.startLocalDate, i.startRelativeDay + index - 2);
    const block = (code: string, message: string) => issues.push({ code, date, message });
    const items: { placement: SessionPlacement; start: number; end: number; title: string }[] = [];
    for (const s of d.sessions) {
      const p = sessionPlacement(m, cycleKey, index, s.key);
      if (!p) {
        block("missing_session_placement", s.prescription.title + " needs a placement.");
        continue;
      }
      const w = policy.windows.find((w) => w.key === p.windowKey);
      const start = clockMinutes(p.startLocalTime),
        end = start + p.durationMinutes;
      if (d.kind === "rest" || d.protectedRest)
        block("protected_rest", "Training cannot be placed on rest.");
      if (
        !w ||
        start < clockMinutes(w.startLocalTime) ||
        end > clockMinutes(w.endLocalTime) ||
        end > 1440
      )
        block(
          "placement_outside_availability",
          s.prescription.title + " does not fit its availability window.",
        );
      if (
        s.prescription.trainingPeriod &&
        s.prescription.trainingPeriod !== "midday" &&
        s.prescription.trainingPeriod !== (start < 720 ? "am" : "pm")
      )
        block("placement_period", s.prescription.title + " conflicts with its AM/PM label.");
      if (
        s.prescription.plannedDurationMax == null ||
        p.durationMinutes < s.prescription.plannedDurationMax ||
        p.durationMinutes < (s.prescription.plannedDurationMin ?? 0)
      )
        block(
          "placement_duration",
          s.prescription.title + " needs a bounded duration that fits its reserved placement.",
        );
      if (
        w &&
        ((p.location !== undefined && p.location !== w.location) ||
          (p.equipment ?? []).some((e) => !(w.equipment ?? []).includes(e)))
      )
        block(
          "placement_resources",
          s.prescription.title + " needs unavailable location or equipment.",
        );
      items.push({ placement: p, start, end, title: s.prescription.title });
    }
    items.sort((a, b) => a.start - b.start || a.placement.order - b.placement.order);
    if (
      items.reduce((sum, p) => sum + p.placement.durationMinutes, 0) >
      (policy.maxDurationMinutes ?? 1440)
    )
      block("day_capacity", "Reserved sessions exceed the daily budget.");
    for (let n = 1; n < items.length; n++) {
      const a = items[n - 1],
        b = items[n];
      if (
        a.placement.order >= b.placement.order ||
        b.start - a.end <
          Math.max(a.placement.minSpacingMinutes ?? 0, b.placement.minSpacingMinutes ?? 0)
      )
        block(
          "session_spacing",
          a.title + " and " + b.title + " conflict in order, spacing or timing.",
        );
    }
  }
  return issues;
};

export type PlacementInput = Pick<
  SessionPlacement,
  | "windowKey"
  | "startLocalTime"
  | "durationMinutes"
  | "flexibility"
  | "location"
  | "equipment"
  | "minSpacingMinutes"
> & { order?: number };
type PlacementCommand = {
  instance: string;
  day: number;
  assignment: string;
  destination: number;
  scope: EditScope;
  placement: PlacementInput | null;
};
// Shared placement is a separate binding from its prescription. For a single
// occurrence, split the assignment selector first, preserving other repeats.
// The backend's metadata is cycle/day scoped, so patterns touching history are
// intentionally not editable here, even when choosing a single occurrence.
export const planSessionPlacement = (
  model: StructuralModel,
  b: EditBasis,
  cmd: PlacementCommand,
  keys: KeyFactory = id,
) => {
  const i = instance(model, cmd.instance);
  ensurePattern(model, b, i);
  const before = sourceDays(model, i),
    from = before.find((d) => d.index === cmd.day),
    to = before.find((d) => d.index === cmd.destination);
  check(
    from?.sessions.some((s) => s.key === cmd.assignment),
    "Session assignment no longer exists.",
  );
  const session = from!.sessions.find((s) => s.key === cmd.assignment)!;
  check(
    to && to.kind !== "rest" && !to.protectedRest,
    "Protected rest or rest blocks this move. Choose a training day.",
  );
  const policy = dayPolicy(model, i.cycleKey, cmd.destination);
  if (cmd.placement) {
    const p = cmd.placement,
      w = policy?.windows.find((w) => w.key === p.windowKey);
    check(policy && w, "Choose an existing destination availability window.");
    check(
      Number.isFinite(clockMinutes(p.startLocalTime)) &&
        clockMinutes(p.startLocalTime) < 1440 &&
        integer(p.durationMinutes, 1, 1440) &&
        ["fixed", "movable"].includes(p.flexibility) &&
        (p.minSpacingMinutes === undefined || integer(p.minSpacingMinutes, 0, 1440)),
      "Enter a valid start, reserved duration and spacing.",
    );
    check(p.order === undefined || integer(p.order, 1, 1000), "Order must be between 1 and 1000.");
  }
  const affected = microcycles(model).filter(
    (c) =>
      c.cycleKey === i.cycleKey &&
      sourceDays(model, c)
        .find((d) => d.index === cmd.day)
        ?.sessions.some((s) => s.key === cmd.assignment),
  );
  const split = cmd.scope === "instance" && affected.length > 1;
  let next = structuredClone(model);
  next.planning ??= {};
  const original = sessionPlacement(model, i.cycleKey, cmd.day, cmd.assignment);
  const placementIdentity = {
    cycleKey: i.cycleKey,
    dayIndex: cmd.day,
    assignmentKey: cmd.assignment,
  };
  next.planning.placements = (next.planning.placements ?? []).filter(
    (p) => !assignmentKey(p, placementIdentity),
  );
  let targetKey = cmd.assignment;
  if (split || cmd.destination !== cmd.day) {
    // Move/split the assignment while retaining its exact library version.
    // The old placement is restored to surviving occurrences below.
    const oldTargetKeys = new Set(to!.sessions.map((s) => s.key));
    check(
      cmd.destination === cmd.day || !oldTargetKeys.has(cmd.assignment),
      "Destination already contains this assignment key.",
    );
    next = editStructuralModel(
      next,
      b,
      cmd.destination !== cmd.day
        ? {
            kind: "moveSession",
            preserveReuse: true,
            instance: i.key,
            day: cmd.day,
            assignment: cmd.assignment,
            toDay: cmd.destination,
            scope: cmd.scope,
          }
        : {
            kind: "editSession",
            instance: i.key,
            day: cmd.day,
            assignment: cmd.assignment,
            scope: "instance",
            snapshot: session.prescription,
            reuse: pinForSession(model, i, cmd.day, cmd.assignment),
          },
      keys,
    );
    const target =
      sourceDays(next, i)
        .find((d) => d.index === cmd.destination)
        ?.sessions.filter((s) => s.key === cmd.assignment || !oldTargetKeys.has(s.key)) ?? [];
    check(target.length === 1, "Could not identify the new occurrence without ambiguity.");
    targetKey = target[0].key;
    // A split may create new assignment keys for variant groups. Restore the
    // old placement to the exact surviving occurrences using their rule IDs.
    if (split && original) {
      const survivors = new Set<string>();
      for (const other of affected.filter((c) => c.key !== i.key)) {
        const old = sourceDays(model, other)
          .find((d) => d.index === cmd.day)
          ?.sessions.find((s) => s.key === cmd.assignment);
        const matches =
          sourceDays(next, other)
            .find((d) => d.index === cmd.day)
            ?.sessions.filter((s) =>
              old?.ruleKey
                ? s.ruleKey === old.ruleKey && s.trackKey === old.trackKey
                : s.key === old?.key,
            ) ?? [];
        check(matches.length === 1, "Could not preserve the other repeats' placement.");
        survivors.add(matches[0].key);
      }
      for (const key of survivors)
        next.planning!.placements!.push({ ...original, assignmentKey: key });
    }
    // Scope splitting of unassigned workouts is rejected by structural editor.
  }
  if (cmd.placement) {
    const { order, ...p } = cmd.placement;
    // Preserve metadata and order for other sessions. New order is inserted
    // by chronological position below; explicit order is available to resolve ties.
    next.planning!.placements!.push({
      ...p,
      cycleKey: i.cycleKey,
      dayIndex: cmd.destination,
      assignmentKey: targetKey,
      order: order ?? 1000,
    });
  }
  // Canonical placement order is unique across a relative day, including
  // mutually exclusive repeat selectors. Reflow these editable days only.
  for (const index of new Set([cmd.day, cmd.destination])) {
    const entries = next
      .planning!.placements!.filter((p) => p.cycleKey === i.cycleKey && p.dayIndex === index)
      .sort(
        (a, b) =>
          clockMinutes(a.startLocalTime) - clockMinutes(b.startLocalTime) ||
          a.order - b.order ||
          a.assignmentKey.localeCompare(b.assignmentKey),
      );
    check(entries.length <= 1000, "Too many placements on this day.");
    entries.forEach((p, n) => (p.order = n + 1));
  }
  const issues = [...new Set([cmd.day, cmd.destination])].flatMap((d) =>
    placementIssues(next, b, i.cycleKey, d),
  );
  return {
    model: next,
    issues,
    assignment: targetKey,
    dates: (cmd.scope === "pattern" ? affected : [i]).map((c) =>
      civilOffset(b.startLocalDate, c.startRelativeDay + cmd.destination - 2),
    ),
  };
};

export type TrackEdit = {
  key?: string;
  name: string;
  objective: string;
  color?: TrackColorId;
  defaultPriority?: TrackPriority;
  bind: string[];
  createPatterns: string[];
  unbind?: string[];
};
export const programTrackEditable = (m: StructuralModel, b: EditBasis, key: string) =>
  (m.planning?.trackPhaseBindings ?? [])
    .filter((r) => r.trainingTrackKey === key)
    .flatMap((r) => r.trackKeys)
    .every((k) => {
      const t = m.tracks.find((t) => t.key === k);
      return !!t && patternEditable(m, t.scopeCycleKey, b);
    });
export const saveProgramTrack = (
  m: StructuralModel,
  b: EditBasis,
  edit: TrackEdit,
  keys: KeyFactory = id,
): StructuralModel => {
  let next = structuredClone(m);
  next.planning ??= {};
  next.planning.trainingTracks ??= [];
  next.planning.trackPhaseBindings ??= [];
  const prior = edit.key ? next.planning.trainingTracks.find((t) => t.key === edit.key) : undefined;
  check(!edit.key || prior, "Program track no longer exists.");
  const name = edit.name.trim(),
    objective = edit.objective.trim();
  check(
    name.length > 0 && name.length <= 200 && objective.length <= 2000,
    "Enter a track name and objective of supported length.",
  );
  check(
    !next.planning.trainingTracks.some(
      (t) => t.key !== prior?.key && t.name.toLowerCase() === name.toLowerCase(),
    ),
    "A program training track already has that name.",
  );
  const key = prior?.key ?? keys("training-track");
  const color = edit.color ?? prior?.color;
  const defaultPriority = edit.defaultPriority ?? prior?.defaultPriority;
  check(
    color === undefined ||
      ["teal", "indigo", "amber", "violet", "green", "neutral"].includes(color),
    "Choose a supported track color.",
  );
  check(
    defaultPriority === undefined || ["required", "optional"].includes(defaultPriority),
    "Choose a supported default priority.",
  );
  if (
    prior &&
    (prior.name !== name ||
      (prior.objective ?? "") !== objective ||
      color !== prior.color ||
      defaultPriority !== prior.defaultPriority)
  )
    check(
      programTrackEditable(next, b, key),
      "Training track metadata is referenced by protected earlier cycles.",
    );
  const track: ProgramTrainingTrack = {
    key,
    name,
    ...(objective ? { objective } : {}),
    ...(color ? { color } : {}),
    ...(defaultPriority ? { defaultPriority } : {}),
  };
  next.planning.trainingTracks = next.planning.trainingTracks.map((t) =>
    t.key === key ? track : t,
  );
  if (!prior) next.planning.trainingTracks.push(track);
  for (const local of edit.unbind ?? []) {
    const binding = next.planning.trackPhaseBindings.find(
      (t) => t.trainingTrackKey === key && t.trackKeys.includes(local),
    );
    const t = next.tracks.find((t) => t.key === local);
    check(
      binding && t && patternEditable(next, t.scopeCycleKey, b),
      "Cannot unbind a track referenced by protected earlier cycles.",
    );
    binding!.trackKeys = binding!.trackKeys.filter((k) => k !== local);
  }
  next.planning.trackPhaseBindings = next.planning.trackPhaseBindings.filter(
    (b) => b.trackKeys.length,
  );
  const bind = (local: string) => {
    const t = next.tracks.find((t) => t.key === local) ?? fail("Choose a valid local track.");
    const phaseKey = next.cycles.find((c) => c.key === t.scopeCycleKey)?.parentKey;
    check(
      phaseKey && next.cycles.some((c) => c.key === phaseKey && c.kind === "meso"),
      "Only tracks in a mesocycle can have a program track binding.",
    );
    check(patternEditable(next, t.scopeCycleKey, b), "Only editable patterns may be bound.");
    const bound = programTrackForLocal(next, local);
    check(
      !bound || bound.key === key,
      "This local track belongs to another program track. Unbind it explicitly first.",
    );
    if (bound) return;
    check(
      !next.planning!.trackPhaseBindings!.some(
        (r) =>
          r.trainingTrackKey === key &&
          r.trackKeys.some(
            (k) => next.tracks.find((t) => t.key === k)?.scopeCycleKey === t.scopeCycleKey,
          ),
      ),
      "This pattern already has a local track for the selected program track.",
    );
    let binding = next.planning!.trackPhaseBindings!.find(
      (r) => r.trainingTrackKey === key && r.phaseKey === phaseKey,
    );
    if (!binding) {
      binding = { trainingTrackKey: key, phaseKey: phaseKey!, trackKeys: [] };
      next.planning!.trackPhaseBindings!.push(binding);
    }
    binding.trackKeys.push(local);
  };
  for (const local of new Set(edit.bind)) bind(local);
  for (const pattern of new Set(edit.createPatterns)) {
    const i =
      microcycles(next).find((i) => i.cycleKey === pattern) ?? fail("Pattern no longer exists.");
    ensurePattern(next, b, i);
    check(
      !next.tracks.some(
        (t) => t.scopeCycleKey === pattern && programTrackForLocal(next, t.key)?.key === key,
      ),
      "This program track already has a local track for the pattern.",
    );
    const previous = new Set(next.tracks.map((t) => t.key));
    // Local names have a 100-character limit in the structural editor.
    next = editStructuralModel(
      next,
      b,
      { kind: "addTrack", instance: i.key, name: name.slice(0, 100) },
      keys,
    );
    const local =
      next.tracks.find((t) => !previous.has(t.key)) ?? fail("Local track was not created.");
    bind(local.key);
  }
  return next;
};

// Defaults are applied only when creating a new session; changing a track never
// rewrites a saved assignment, pinned prescription, or execution record.
export const defaultTrackPriority = (model: StructuralModel, localKey?: string) =>
  programTrackForLocal(model, localKey)?.defaultPriority ?? "required";
