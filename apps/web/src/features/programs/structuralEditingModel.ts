import { startingPatterns, type StartingPatternId } from "./phaseStartingPatterns.ts";
import {
  civilOffset,
  microcycles,
  sourceDays,
  type Assignment,
  type CycleInstance,
  type SourcePrescription,
  type PlanningVersionRef,
  type StructuralDay,
  type StructuralModel,
  type StructuralRule,
  type StructuralTrack,
} from "./structuralWorkspaceModel.ts";

export type EditBasis = { startLocalDate: string; effectiveLocalDate: string; published: boolean };
export type EditScope = "pattern" | "instance";
type KeyFactory = (prefix: string) => string;
const makeKey: KeyFactory = (prefix) => prefix + "-" + crypto.randomUUID();
const requireEdit = (condition: unknown, message: string) => {
  if (!condition) throw Error(message);
};
const ordinals = (m: StructuralModel, key: string) =>
  m.instances
    .filter((i) => i.cycleKey === key)
    .map((i) => i.ordinal)
    .sort((a, b) => a - b);
const instance = (m: StructuralModel, key: string) => {
  const i = m.instances.find((i) => i.key === key);
  if (!i) throw Error("This cycle is no longer in the draft.");
  return i;
};
const definition = (m: StructuralModel, key: string) => {
  const c = m.cycles.find((c) => c.key === key);
  if (!c) throw Error("This cycle definition is missing.");
  return c;
};
export const instanceEditable = (i: CycleInstance, basis: EditBasis) =>
  !basis.published ||
  civilOffset(basis.startLocalDate, i.startRelativeDay - 1) >= basis.effectiveLocalDate;
export const patternEditable = (m: StructuralModel, key: string, basis: EditBasis) =>
  m.instances.filter((i) => i.cycleKey === key).every((i) => instanceEditable(i, basis));
const editable = (m: StructuralModel, i: CycleInstance, b: EditBasis, scope: EditScope) => {
  requireEdit(instanceEditable(i, b), "This microcycle precedes the effective boundary.");
  if (scope === "pattern")
    requireEdit(
      patternEditable(m, i.cycleKey, b),
      "This pattern includes protected earlier cycles. Choose this microcycle only.",
    );
};
const integer = (n: number, max: number, label: string) =>
  requireEdit(
    Number.isSafeInteger(n) && n > 0 && n <= max,
    label + " must be between 1 and " + max + ".",
  );
const day = (m: StructuralModel, cycleKey: string, dayIndex: number, create = false) => {
  integer(dayIndex, definition(m, cycleKey).durationDays, "Day");
  let d = m.relativeDays.find((d) => d.cycleKey === cycleKey && d.dayIndex === dayIndex);
  if (!d && create) {
    d = { cycleKey, dayIndex, kind: "training", protectedRest: false, prescriptions: [] };
    m.relativeDays.push(d);
  }
  return d;
};
const targetDay = (m: StructuralModel, i: CycleInstance, index: number, basis: EditBasis) => {
  const present = day(m, i.cycleKey, index);
  requireEdit(
    present || patternEditable(m, i.cycleKey, basis),
    "An unplanned shared day cannot be created across protected earlier cycles.",
  );
  return present ?? day(m, i.cycleKey, index, true)!;
};
const track = (m: StructuralModel, key: string) => {
  const t = m.tracks.find((t) => t.key === key);
  if (!t) throw Error("Choose a training track.");
  return t;
};
const rule = (t: StructuralTrack, key: string) => {
  const r = t.prescriptionRules?.find((r) => r.key === key);
  if (!r) throw Error("This assignment refers to an unavailable prescription rule.");
  return r;
};
const pinned = (m: StructuralModel, t: string, r: string) =>
  m.planning?.prescriptionLinks?.some((l) => l.trackKey === t && l.ruleKey === r);
const assignPin = (
  m: StructuralModel,
  identity:
    | { trackKey: string; ruleKey: string }
    | { cycleKey: string; dayIndex: number; assignmentKey: string },
  ref: PlanningVersionRef | null,
) => {
  if (!ref && !m.planning?.prescriptionLinks) return;
  m.planning ??= {};
  m.planning.prescriptionLinks = (m.planning.prescriptionLinks ?? []).filter(
    (link) =>
      !("trackKey" in identity
        ? link.trackKey === identity.trackKey && link.ruleKey === identity.ruleKey
        : link.cycleKey === identity.cycleKey &&
          link.dayIndex === identity.dayIndex &&
          link.assignmentKey === identity.assignmentKey),
  );
  if (ref) m.planning.prescriptionLinks.push({ ...identity, prescription: structuredClone(ref) });
};
const rulePin = (m: StructuralModel, trackKey: string, ruleKey: string) =>
  m.planning?.prescriptionLinks?.find((l) => l.trackKey === trackKey && l.ruleKey === ruleKey)
    ?.prescription as PlanningVersionRef | undefined;
const unboundPin = (m: StructuralModel, d: StructuralDay, a: Assignment) =>
  m.planning?.prescriptionLinks?.find(
    (l) => l.cycleKey === d.cycleKey && l.dayIndex === d.dayIndex && l.assignmentKey === a.key,
  )?.prescription as PlanningVersionRef | undefined;
const explicitPlacement = (m: StructuralModel, d: StructuralDay, a: Assignment) =>
  m.planning?.placements?.some(
    (p) => p.cycleKey === d.cycleKey && p.dayIndex === d.dayIndex && p.assignmentKey === a.key,
  );
const placed = (m: StructuralModel, d: StructuralDay, a: Assignment) =>
  m.planning?.placements?.some(
    (p) => p.cycleKey === d.cycleKey && p.dayIndex === d.dayIndex && p.assignmentKey === a.key,
  ) ||
  m.planning?.prescriptionLinks?.some(
    (p) => p.cycleKey === d.cycleKey && p.dayIndex === d.dayIndex && p.assignmentKey === a.key,
  );
const assignment = (m: StructuralModel, i: CycleInstance, index: number, key: string) => {
  const d = day(m, i.cycleKey, index);
  const a = d?.prescriptions?.find((a) => a.key === key && a.type === "workout");
  if (!d || !a) throw Error("This session assignment is no longer present.");
  return { d, a };
};
const appendDay = (d: StructuralDay, a: Assignment) => {
  requireEdit(
    d.kind !== "rest" && !d.protectedRest,
    "Choose a training or mixed day; rest cannot receive sessions.",
  );
  d.prescriptions = [...(d.prescriptions ?? []), a];
};
const setSelector = (
  r: StructuralRule,
  dayIndex: number,
  selected: number[],
  all: number[],
  explicit = false,
) => {
  r.when = {
    dayIndex,
    ...(explicit || selected.length !== all.length ? { ordinals: selected } : {}),
  };
};
const makeAssignment = (
  m: StructuralModel,
  d: StructuralDay,
  t: StructuralTrack,
  snapshot: SourcePrescription,
  selected: number[],
  keys: KeyFactory,
  reuse?: PlanningVersionRef | null,
) => {
  const key = keys("session"),
    r: StructuralRule = {
      key,
      version: 1,
      when: { dayIndex: d.dayIndex },
      snapshot: structuredClone(snapshot),
      schedulingPolicy: "fixed",
    };
  const all = ordinals(m, d.cycleKey);
  setSelector(r, d.dayIndex, selected, all);
  t.prescriptionRules = [...(t.prescriptionRules ?? []), r];
  if (reuse) assignPin(m, { trackKey: t.key, ruleKey: r.key }, reuse);
  appendDay(d, {
    key,
    type: "workout",
    binding: {
      trackKey: t.key,
      ruleKey: key,
      ...(selected.length !== all.length ? { activeOrdinals: selected } : {}),
    },
  });
};
// Recalculate only canonical derived recurrence data, never execution rows.
// A rule identity and its version survive movement and selector changes.
const refreshTracks = (m: StructuralModel, b: EditBasis) => {
  for (const t of m.tracks) {
    const rules = t.prescriptionRules ?? [];
    if (!rules.length && !/^track-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(t.key))
      throw Error("Remove the empty legacy track before saving, or retain a session on it.");
    const days = [...new Set(rules.map((r) => r.when.dayIndex))].sort((a, b) => a - b);
    // Legacy tracks can have explicit derived omit dates. Recompute all dates
    // from the exact selectors after a move, resize or repeat edit.
    requireEdit(
      (t.range?.mode ?? "inherit") === "inherit" &&
        (t.exceptions ?? []).every((e) => e.kind === "omit"),
      "Only independent inherited fixed-day tracks are editable here.",
    );
    t.recurrence = { ...t.recurrence, kind: "each_cycle_instance", dayIndices: days };
    t.exceptions = m.instances
      .filter((i) => i.cycleKey === t.scopeCycleKey)
      .flatMap((i) =>
        days
          .filter(
            (d) =>
              !rules.some(
                (r) =>
                  r.when.dayIndex === d &&
                  (!r.when.ordinals || r.when.ordinals.includes(i.ordinal)),
              ),
          )
          .map((d) => ({
            kind: "omit",
            date: civilOffset(b.startLocalDate, i.startRelativeDay + d - 2),
          })),
      )
      .sort((a, b) => a.date.localeCompare(b.date));
  }
};
const graphRefs = (m: StructuralModel, key: string) =>
  Object.values(m.planning ?? {}).some((refs) =>
    refs?.some(
      (r) =>
        r.cycleKey === key ||
        r.phaseKey === key ||
        r.trackKey === key ||
        r.trackKeys?.includes(key),
    ),
  );
const cleanTrack = (m: StructuralModel, t: StructuralTrack) => {
  if (
    t.prescriptionRules?.length ||
    /^track-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(t.key)
  )
    return;
  requireEdit(
    !graphRefs(m, t.key),
    "This legacy track is linked to program planning. Remove its binding separately.",
  );
  m.tracks = m.tracks.filter((x) => x.key !== t.key);
};
const assertSnapshot = (p: SourcePrescription) => {
  requireEdit(
    p.title.trim() && p.title.trim().length <= 200,
    "Enter a session name of at most 200 characters.",
  );
  requireEdit(p.sessionType !== "rest", "Create a rest day rather than a rest session.");
  requireEdit(
    [p.plannedDurationMin, p.plannedDurationMax].every(
      (v) => v == null || (Number.isSafeInteger(v) && v >= 0 && v <= 1440),
    ) &&
      (p.plannedDurationMin == null ||
        p.plannedDurationMax == null ||
        p.plannedDurationMin <= p.plannedDurationMax),
    "Invalid duration range.",
  );
  requireEdit(
    [p.plannedRpeMin, p.plannedRpeMax].every(
      (v) => v == null || (Number.isFinite(v) && v >= 1 && v <= 10),
    ) &&
      (p.plannedRpeMin == null || p.plannedRpeMax == null || p.plannedRpeMin <= p.plannedRpeMax),
    "Invalid RPE range.",
  );
  requireEdit(
    (p.components ?? []).every(
      (c) =>
        c.name?.trim() &&
        [c.durationMin, c.durationMax].every(
          (v) => v == null || (Number.isSafeInteger(v) && v >= 0 && v <= 1440),
        ) &&
        (c.durationMin == null || c.durationMax == null || c.durationMin <= c.durationMax),
    ),
    "Each component needs a name and a valid duration range.",
  );
};
export const blankPrescription = (): SourcePrescription => ({
  title: "",
  sessionType: "other",
  description: "",
  notes: "",
  plannedDurationMin: null,
  plannedDurationMax: null,
  plannedIntensity: null,
  requiredMeasurements: [],
  optional: false,
  components: [],
});
type Edit =
  | {
      kind: "appendPhase";
      name: string;
      days: number;
      repeats: number;
      preset?: StartingPatternId;
      macro?: string;
    }
  | {
      kind: "appendMacro";
      name: string;
      phaseName: string;
      days: number;
      repeats: number;
      preset?: StartingPatternId;
    }
  | { kind: "renamePhase" | "renameMacro"; instance: string; name: string; objective?: string }
  | { kind: "resizePattern"; instance: string; days: number; name?: string; scope?: EditScope }
  | { kind: "appendRepeat"; instance: string }
  | { kind: "appendIndependent"; instance: string; days: number; preset?: StartingPatternId }
  | { kind: "moveCycle"; instance: string; direction: -1 | 1 }
  | { kind: "removeCycle"; instance: string }
  | { kind: "addTrack"; instance: string; name: string }
  | { kind: "renameTrack"; instance: string; track: string; name: string }
  | { kind: "removeTrack"; instance: string; track: string }
  | {
      kind: "dayKind";
      instance: string;
      days: number[];
      dayKind: "training" | "mixed" | "rest";
      protectedRest: boolean;
      scope?: EditScope;
    }
  | {
      kind: "addSession";
      instance: string;
      day: number;
      track: string;
      snapshot: SourcePrescription;
      scope: EditScope;
      reuse?: PlanningVersionRef | null;
    }
  | {
      kind: "editSession";
      instance: string;
      day: number;
      assignment: string;
      snapshot: SourcePrescription;
      scope: EditScope;
      reuse?: PlanningVersionRef | null;
    }
  | {
      kind: "moveSession";
      instance: string;
      day: number;
      assignment: string;
      toDay: number;
      scope: EditScope;
      preserveReuse?: boolean;
    }
  | {
      kind: "removeSession";
      instance: string;
      day: number;
      assignment: string;
      scope: EditScope;
      preserveReuse?: boolean;
    }
  | {
      kind: "assignSession";
      instance: string;
      day: number;
      assignment: string;
      track: string;
      scope: EditScope;
      preserveReuse?: boolean;
    }
  | {
      kind: "copyDays";
      instance: string;
      from: number;
      to: number[];
      scope: EditScope;
      preserveReuse?: boolean;
    }
  | {
      kind: "clearDays";
      instance: string;
      days: number[];
      scope: EditScope;
      preserveReuse?: boolean;
    }
  | {
      kind: "copySession";
      instance: string;
      source: string;
      day: number;
      assignment: string;
      track: string;
      scope: EditScope;
      preserveReuse?: boolean;
    };
export type StructuralEdit = Edit;
const startPattern = (
  m: StructuralModel,
  key: string,
  days: number,
  preset?: StartingPatternId,
) => {
  const pattern = startingPatterns(days).find((p) => p.id === (preset ?? "empty"));
  requireEdit(pattern, "Choose a starting pattern compatible with the cycle length.");
  m.relativeDays.push(
    ...pattern!.days.map((kind, n) => ({
      cycleKey: key,
      dayIndex: n + 1,
      kind,
      protectedRest: false,
      prescriptions: [],
    })),
  );
};
const label = (name: string) => {
  requireEdit(name.trim() && name.trim().length <= 100, "Enter a name of at most 100 characters.");
  return name.trim();
};
const siblings = (m: StructuralModel, i: CycleInstance) =>
  m.instances
    .filter((x) => (x.parentKey ?? null) === (i.parentKey ?? null))
    .sort((a, b) => a.startRelativeDay - b.startRelativeDay);
// Reflow the existing instance hierarchy, retaining every unaffected key and ordinal.
const reflow = (m: StructuralModel) => {
  const lengths = new Map<string, number>();
  const visit = (i: CycleInstance, start: number): number => {
    const c = definition(m, i.cycleKey);
    i.startRelativeDay = start;
    let end = start;
    if (c.kind === "micro") end += c.durationDays;
    else {
      const children = m.instances
        .filter((x) => x.parentKey === i.key)
        .sort((a, b) => a.startRelativeDay - b.startRelativeDay);
      requireEdit(children.length, "A mesocycle or macrocycle must contain training cycles.");
      for (const child of children) end = visit(child, end);
      const prior = lengths.get(c.key);
      requireEdit(
        prior === undefined || prior === end - start,
        "Repeated parent definitions must retain equal durations.",
      );
      lengths.set(c.key, end - start);
      c.durationDays = end - start;
    }
    i.endRelativeDayExclusive = end;
    return end;
  };
  let start = 1;
  for (const root of m.instances
    .filter((i) => !i.parentKey)
    .sort((a, b) => a.startRelativeDay - b.startRelativeDay))
    start = visit(root, start);
  requireEdit(
    start <= 3651 && microcycles(m).length <= 520,
    "Programs may span at most 3650 days and 520 microcycles.",
  );
  for (const c of m.cycles) {
    if (c.startOffsetDays !== undefined && c.parentKey) {
      const offsets = m.instances
        .filter((i) => i.cycleKey === c.key)
        .map((i) => i.startRelativeDay - instance(m, i.parentKey!).startRelativeDay);
      // Definition offsets describe the first occurrence; instance intervals are authoritative.
      c.startOffsetDays = Math.min(...offsets);
    }
  }
};
const emptyDefinition = (m: StructuralModel, key: string) =>
  !m.relativeDays.some(
    (d) =>
      d.cycleKey === key &&
      ((d.prescriptions?.length ?? 0) || d.recoveryAssignment || d.protectedRest),
  ) &&
  !m.tracks.some((t) => t.scopeCycleKey === key) &&
  !graphRefs(m, key);
const groups = (m: StructuralModel, d: StructuralDay, a: Assignment) => {
  const b = a.binding;
  if (!b) throw Error("Assign the session to a track first.");
  const t = track(m, b.trackKey);
  const all = ordinals(m, d.cycleKey);
  const selected = all.filter((n) => !b.activeOrdinals || b.activeOrdinals.includes(n));
  const byRule = new Map<string, number[]>();
  for (const n of selected) {
    const key = b.variants?.find((v) => v.ordinals.includes(n))?.ruleKey ?? b.ruleKey;
    byRule.set(key, [...(byRule.get(key) ?? []), n]);
  }
  return { t, all, entries: [...byRule].map(([key, ns]) => ({ r: rule(t, key), ns })) };
};
// For a single-instance edit, split only its rule selector. The existing
// contribution keys for all other ordinals remain intact. Explicit sparse
// selections use separate assignments because the API disallows combining
// activeOrdinals with variants.
const editAssignment = (
  m: StructuralModel,
  i: CycleInstance,
  index: number,
  key: string,
  scope: EditScope,
  b: EditBasis,
  change: {
    snapshot?: SourcePrescription;
    toDay?: number;
    remove?: boolean;
    reuse?: PlanningVersionRef | null;
    preserveReuse?: boolean;
  },
  keys: KeyFactory,
) => {
  editable(m, i, b, scope);
  const { d, a } = assignment(m, i, index, key);
  const target = change.toDay === undefined ? d : targetDay(m, i, change.toDay, b);
  if (change.toDay !== undefined)
    requireEdit(target.kind !== "rest" && !target.protectedRest, "Cannot move sessions onto rest.");
  if (!a.binding) {
    requireEdit(
      !b.published && scope === "pattern",
      "Unassigned sessions can only be edited on the unpublished pattern.",
    );
    requireEdit(
      !placed(m, d, a) ||
        (change.reuse !== undefined && !change.remove && target === d) ||
        (change.preserveReuse && !explicitPlacement(m, d, a)),
      "This session has a pinned prescription or placement. Edit that binding separately.",
    );
    if (change.snapshot) a.prescription = change.snapshot;
    if (change.reuse !== undefined)
      assignPin(
        m,
        { cycleKey: d.cycleKey, dayIndex: d.dayIndex, assignmentKey: a.key },
        change.reuse,
      );
    if (change.preserveReuse && (change.remove || target !== d)) {
      const prior = unboundPin(m, d, a);
      if (prior) {
        assignPin(m, { cycleKey: d.cycleKey, dayIndex: d.dayIndex, assignmentKey: a.key }, null);
        if (!change.remove)
          assignPin(
            m,
            { cycleKey: target.cycleKey, dayIndex: target.dayIndex, assignmentKey: a.key },
            prior,
          );
      }
    }
    if (change.remove || target !== d) d.prescriptions = d.prescriptions!.filter((x) => x !== a);
    if (!change.remove && target !== d) appendDay(target, a);
    return;
  }
  const { t, all, entries } = groups(m, d, a);
  const affected = entries.filter(({ ns }) => scope === "pattern" || ns.includes(i.ordinal));
  requireEdit(affected.length, "This session is not assigned to the selected microcycle.");
  if (change.snapshot && change.reuse === undefined)
    requireEdit(
      affected.every(({ r }) => !pinned(m, t.key, r.key)),
      "This prescription is pinned to a library version. Use the reuse editor to change its content.",
    );
  const split = scope === "instance" && entries.reduce((n, x) => n + x.ns.length, 0) > 1;
  if (change.remove || target !== d || split) {
    requireEdit(
      !placed(m, d, a),
      "This assignment has an explicit placement or link. Edit that binding separately.",
    );
    requireEdit(
      change.preserveReuse ||
        (change.reuse !== undefined && !!change.snapshot && !change.remove && target === d) ||
        affected.every(({ r }) => !pinned(m, t.key, r.key)),
      "This assignment is pinned to a library version. Edit the reuse binding separately.",
    );
  }
  if (scope === "pattern" && !change.remove && target === d) {
    for (const { r } of affected)
      if (change.snapshot) {
        r.snapshot = structuredClone(change.snapshot);
        r.version++;
        if (change.reuse !== undefined)
          assignPin(m, { trackKey: t.key, ruleKey: r.key }, change.reuse);
      }
    return;
  }
  if (scope === "pattern" && !change.remove && target !== d) {
    for (const { r } of entries) r.when = { ...r.when, dayIndex: target.dayIndex };
    d.prescriptions = d.prescriptions!.filter((x) => x !== a);
    appendDay(target, a);
    return;
  }
  d.prescriptions = d.prescriptions!.filter((x) => x !== a);
  let originalUsed = false;
  for (const { r, ns } of entries) {
    const chosen = scope === "pattern" ? ns : ns.filter((n) => n === i.ordinal);
    const keep = ns.filter((n) => !chosen.includes(n));
    if (keep.length) {
      setSelector(r, index, keep, all);
      appendDay(d, {
        key: originalUsed ? keys("session") : a.key,
        type: "workout",
        binding: {
          trackKey: t.key,
          ruleKey: r.key,
          ...(keep.length < all.length ? { activeOrdinals: keep } : {}),
        },
      });
      originalUsed = true;
    }
    if (!chosen.length) continue;
    if (change.remove) {
      if (!keep.length) {
        t.prescriptionRules = t.prescriptionRules!.filter((x) => x !== r);
        if (change.preserveReuse) assignPin(m, { trackKey: t.key, ruleKey: r.key }, null);
      }
      continue;
    }
    const next = keep.length ? { ...r, key: keys("rule"), version: 1 } : r;
    if (keep.length) t.prescriptionRules!.push(next);
    if (change.snapshot) {
      next.snapshot = structuredClone(change.snapshot);
      if (!keep.length) next.version++;
    }
    if (change.reuse !== undefined)
      assignPin(m, { trackKey: t.key, ruleKey: next.key }, change.reuse);
    else if (change.preserveReuse && next !== r) {
      const prior = rulePin(m, t.key, r.key);
      if (prior) assignPin(m, { trackKey: t.key, ruleKey: next.key }, prior);
    }
    setSelector(next, target.dayIndex, chosen, all);
    appendDay(target, {
      key: originalUsed || keep.length ? keys("session") : a.key,
      type: "workout",
      binding: {
        trackKey: t.key,
        ruleKey: next.key,
        ...(chosen.length < all.length ? { activeOrdinals: chosen } : {}),
      },
    });
    originalUsed = true;
  }
  cleanTrack(m, t);
};
// A structural one-off is a separate definition in an unpublished draft, not
// a calendar override. Retain the chosen instance key and all other instances,
// and project the chosen instance's actual prescriptions (including variants).
const forkPattern = (m: StructuralModel, i: CycleInstance, b: EditBasis, keys: KeyFactory) => {
  const c = definition(m, i.cycleKey);
  const others = m.instances.filter((x) => x.cycleKey === c.key && x.key !== i.key);
  if (!others.length) return;
  requireEdit(
    !b.published && c.kind === "micro",
    "Structural one-cycle overrides require an unpublished draft.",
  );
  const oldTracks = m.tracks.filter((t) => t.scopeCycleKey === c.key);
  requireEdit(
    !graphRefs(m, c.key) &&
      oldTracks.every(
        (t) =>
          !Object.entries(m.planning ?? {}).some(
            ([section, refs]) =>
              section !== "trackPhaseBindings" &&
              refs?.some((r) => r.trackKey === t.key || r.trackKeys?.includes(t.key)),
          ),
      ),
    "This pattern has planning bindings. Change the shared pattern or edit its bindings separately.",
  );
  const oldDays = m.relativeDays.filter((d) => d.cycleKey === c.key);
  const resolved = sourceDays(m, i);
  const key = keys("micro");
  m.cycles.push({ ...structuredClone(c), key, revision: 1 });
  const replacements = new Map(
    oldTracks.map((t) => {
      const fresh: StructuralTrack = {
        ...structuredClone(t),
        key: keys("track"),
        scopeCycleKey: key,
        prescriptionRules: [],
        exceptions: [],
      };
      m.tracks.push(fresh);
      const binding = m.planning?.trackPhaseBindings?.find((b) => b.trackKeys.includes(t.key));
      if (binding) binding.trackKeys.push(fresh.key);
      return [t.key, fresh] as const;
    }),
  );
  for (const d of oldDays) {
    const target: StructuralDay = { ...structuredClone(d), cycleKey: key, prescriptions: [] };
    m.relativeDays.push(target);
    for (const a of d.prescriptions ?? []) {
      requireEdit(!placed(m, d, a), "This pattern has an explicit placement or prescription link.");
      if (a.type !== "workout" || !a.binding) {
        target.prescriptions!.push({ ...structuredClone(a), key: keys("session") });
      } else {
        const session = resolved
          .find((x) => x.index === d.dayIndex)
          ?.sessions.find((s) => s.key === a.key);
        if (!session) continue;
        requireEdit(
          session.ruleKey && !pinned(m, a.binding.trackKey, session.ruleKey),
          "This pattern contains a pinned prescription.",
        );
        const replacement = replacements.get(a.binding.trackKey);
        requireEdit(replacement, "The assignment's track cannot be copied.");
        // The new definition has one ordinal. Its selector can remain implicit.
        const ruleKey = keys("session");
        const prior = rule(track(m, a.binding.trackKey), session.ruleKey!);
        replacement!.prescriptionRules!.push({
          ...structuredClone(prior),
          key: ruleKey,
          version: 1,
          when: { dayIndex: d.dayIndex },
        });
        target.prescriptions!.push({
          key: ruleKey,
          type: "workout",
          binding: { trackKey: replacement!.key, ruleKey },
        });
        editAssignment(m, i, d.dayIndex, a.key, "instance", b, { remove: true }, keys);
      }
    }
  }
  i.cycleKey = key;
  i.ordinal = 1;
  i.definitionRevision = 1;
  reflow(m);
};
export const editStructuralModel = (
  original: StructuralModel,
  basis: EditBasis,
  edit: Edit,
  keys: KeyFactory = makeKey,
): StructuralModel => {
  const m = structuredClone(original);
  const i = "instance" in edit ? instance(m, edit.instance) : undefined;
  if (
    i &&
    (edit.kind === "resizePattern" || edit.kind === "dayKind") &&
    edit.scope === "instance"
  ) {
    forkPattern(m, i, basis, keys);
  }
  if (edit.kind === "appendPhase" || edit.kind === "appendMacro") {
    integer(edit.days, 3650, "Microcycle length");
    integer(edit.repeats, 520, "Number of repeats");
    const horizon = Math.max(1, ...m.instances.map((i) => i.endRelativeDayExclusive));
    let macro: CycleInstance | undefined;
    if (edit.kind === "appendMacro") {
      const key = keys("macro");
      const durationDays = edit.days * edit.repeats;
      m.cycles.push({ key, kind: "macro", durationDays, objectives: [label(edit.name)] });
      macro = {
        key: keys("macro-instance"),
        cycleKey: key,
        ordinal: 1,
        startRelativeDay: horizon,
        endRelativeDayExclusive: horizon + durationDays,
      };
      m.instances.push(macro);
    } else if (edit.macro) {
      macro = instance(m, edit.macro);
      requireEdit(definition(m, macro.cycleKey).kind === "macro", "Select a macrocycle.");
    }
    const start =
      edit.kind === "appendMacro" ? horizon : (macro?.endRelativeDayExclusive ?? horizon);
    requireEdit(
      !basis.published || civilOffset(basis.startLocalDate, start - 1) >= basis.effectiveLocalDate,
      "Choose an eligible future boundary.",
    );
    const phase = keys("phase"),
      pattern = keys("micro"),
      parentInstance = keys("phase-instance");
    m.cycles.push(
      {
        key: phase,
        kind: "meso",
        durationDays: edit.days * edit.repeats,
        objectives: [label(edit.kind === "appendMacro" ? edit.phaseName : edit.name)],
        ...(macro ? { parentKey: macro.cycleKey } : {}),
      },
      { key: pattern, kind: "micro", durationDays: edit.days, parentKey: phase },
    );
    m.instances.push(
      {
        key: parentInstance,
        cycleKey: phase,
        ordinal: 1,
        startRelativeDay: start,
        endRelativeDayExclusive: start + edit.days * edit.repeats,
        ...(macro ? { parentKey: macro.key } : {}),
      },
      ...Array.from({ length: edit.repeats }, (_, n) => ({
        key: keys("cycle"),
        cycleKey: pattern,
        parentKey: parentInstance,
        ordinal: n + 1,
        startRelativeDay: start + n * edit.days,
        endRelativeDayExclusive: start + (n + 1) * edit.days,
      })),
    );
    startPattern(m, pattern, edit.days, edit.preset);
    reflow(m);
  } else if (i) {
    const c = definition(m, i.cycleKey);
    requireEdit(instanceEditable(i, basis), "This period precedes the effective boundary.");
    switch (edit.kind) {
      case "renamePhase":
      case "renameMacro":
        requireEdit(
          c.kind === (edit.kind === "renamePhase" ? "meso" : "macro") &&
            patternEditable(m, c.key, basis),
          "Choose an eligible future period.",
        );
        c.objectives = [label(edit.name), ...(c.objectives ?? []).slice(1)];
        if (edit.kind === "renamePhase" && edit.objective !== undefined) {
          requireEdit(edit.objective.length <= 10000, "Training objective is too long.");
          const existing = c.objectives.slice(1);
          if (typeof existing[0] === "string") existing.shift();
          c.objectives = [
            c.objectives[0],
            ...(edit.objective.trim() ? [edit.objective.trim()] : []),
            ...existing,
          ];
        }
        break;
      case "resizePattern":
        editable(m, i, basis, "pattern");
        requireEdit(c.kind === "micro", "Choose a microcycle.");
        integer(edit.days, 3650, "Microcycle length");
        requireEdit(
          !m.relativeDays.some(
            (d) =>
              d.cycleKey === c.key &&
              d.dayIndex > edit.days &&
              ((d.prescriptions?.length ?? 0) || d.protectedRest || d.recoveryAssignment),
          ) &&
            !Object.values(m.planning ?? {}).some((rs) =>
              rs?.some((r) => r.cycleKey === c.key && Number(r.dayIndex) > edit.days),
            ),
          "Clear assignments, protected rest, recovery and planning metadata from removed days first.",
        );
        if (edit.name !== undefined)
          c.objectives = [label(edit.name), ...(c.objectives ?? []).slice(1)];
        c.durationDays = edit.days;
        m.relativeDays = m.relativeDays.filter(
          (d) => d.cycleKey !== c.key || d.dayIndex <= edit.days,
        );
        reflow(m);
        break;
      case "appendIndependent": {
        requireEdit(c.kind === "meso", "Choose a mesocycle for its new pattern.");
        integer(edit.days, 3650, "Microcycle length");
        const key = keys("micro");
        m.cycles.push({ key, parentKey: c.key, kind: "micro", durationDays: edit.days });
        m.instances.push({
          key: keys("cycle"),
          cycleKey: key,
          parentKey: i.key,
          ordinal: 1,
          startRelativeDay: i.endRelativeDayExclusive,
          endRelativeDayExclusive: i.endRelativeDayExclusive + edit.days,
        });
        startPattern(m, key, edit.days, edit.preset);
        reflow(m);
        break;
      }
      case "appendRepeat": {
        requireEdit(c.kind === "micro", "Choose a microcycle pattern.");
        const last = siblings(m, i).at(-1)!;
        requireEdit(
          !basis.published ||
            civilOffset(basis.startLocalDate, last.endRelativeDayExclusive - 1) >=
              basis.effectiveLocalDate,
          "Only future repeats can be appended.",
        );
        const ordinal = Math.max(...ordinals(m, c.key)) + 1;
        m.instances.push({
          ...i,
          key: keys("cycle"),
          ordinal,
          startRelativeDay: last.endRelativeDayExclusive,
          endRelativeDayExclusive: last.endRelativeDayExclusive + c.durationDays,
        });
        // A repeat inherits the base of a full-coverage variant assignment,
        // but never extends an explicitly selected one-off assignment.
        for (const d of m.relativeDays.filter((d) => d.cycleKey === c.key))
          for (const a of d.prescriptions ?? []) {
            if (!a.binding || a.binding.activeOrdinals || !a.binding.variants?.length) continue;
            const r = rule(track(m, a.binding.trackKey), a.binding.ruleKey);
            if (r.when.ordinals) r.when.ordinals.push(ordinal);
          }
        reflow(m);
        break;
      }
      case "moveCycle": {
        const list = siblings(m, i),
          other = list[list.indexOf(i) + edit.direction];
        requireEdit(
          other && instanceEditable(other, basis),
          "Cannot cross a protected boundary or the edge of this period.",
        );
        [i.startRelativeDay, other.startRelativeDay] = [other.startRelativeDay, i.startRelativeDay];
        reflow(m);
        break;
      }
      case "removeCycle": {
        const descendants = new Set([i.key]);
        for (let n = 0; n < 3; n++)
          for (const x of m.instances)
            if (x.parentKey && descendants.has(x.parentKey)) descendants.add(x.key);
        const removed = m.instances.filter((x) => descendants.has(x.key));
        const remaining = m.instances.filter((x) => !descendants.has(x.key));
        requireEdit(
          !i.parentKey || remaining.some((x) => x.parentKey === i.parentKey),
          "Remove the containing phase instead of its last microcycle.",
        );
        for (const x of removed) {
          requireEdit(instanceEditable(x, basis), "This period includes protected cycles.");
          const def = definition(m, x.cycleKey);
          if (!remaining.some((y) => y.cycleKey === x.cycleKey))
            requireEdit(
              emptyDefinition(m, x.cycleKey),
              "Clear the period's assignments, tracks and planning bindings before deleting it.",
            );
          else
            requireEdit(
              !m.tracks.some(
                (t) =>
                  t.scopeCycleKey === def.key &&
                  t.prescriptionRules?.some((r) => r.when.ordinals?.includes(x.ordinal)),
              ),
              "Remove this repeat's individual assignments before deleting it.",
            );
        }
        m.instances = remaining;
        const used = new Set(remaining.map((x) => x.cycleKey));
        m.cycles = m.cycles.filter((x) => used.has(x.key));
        m.relativeDays = m.relativeDays.filter((x) => used.has(x.cycleKey));
        reflow(m);
        break;
      }
      case "addTrack": {
        editable(m, i, basis, "pattern");
        requireEdit(c.kind === "micro", "Choose a microcycle.");
        const name = label(edit.name);
        requireEdit(
          !m.tracks.some(
            (t) => t.scopeCycleKey === c.key && t.name?.toLowerCase() === name.toLowerCase(),
          ),
          "A track already has that name.",
        );
        m.tracks.push({
          key: keys("track"),
          name,
          scopeCycleKey: c.key,
          temporalBasis: "cycle_relative",
          range: { mode: "inherit" },
          recurrence: { kind: "each_cycle_instance", dayIndices: [] },
          prescriptionRules: [],
          exceptions: [],
        });
        break;
      }
      case "renameTrack":
      case "removeTrack": {
        editable(m, i, basis, "pattern");
        const t = track(m, edit.track);
        requireEdit(t.scopeCycleKey === c.key, "Track is outside this pattern.");
        if (edit.kind === "renameTrack") {
          const name = label(edit.name);
          requireEdit(
            !m.tracks.some(
              (x) =>
                x !== t &&
                x.scopeCycleKey === c.key &&
                x.name?.toLowerCase() === name.toLowerCase(),
            ),
            "A track already has that name.",
          );
          t.name = name;
        } else {
          requireEdit(
            !t.prescriptionRules?.length && !graphRefs(m, t.key),
            "Remove track assignments and its program-track binding first.",
          );
          m.tracks = m.tracks.filter((x) => x !== t);
        }
        break;
      }
      case "dayKind":
        editable(m, i, basis, "pattern");
        for (const n of new Set(edit.days)) {
          const d = day(m, c.key, n, true)!;
          requireEdit(
            edit.dayKind !== "rest" || !d.prescriptions?.some((a) => a.type === "workout"),
            "Clear training sessions before making a rest day.",
          );
          requireEdit(
            edit.dayKind !== "training" ||
              (!d.recoveryAssignment &&
                !m.planning?.dayPolicies?.some(
                  (p) => p.cycleKey === c.key && p.dayIndex === n && p.recoveryProtocol,
                )),
            "This day has a recovery assignment; choose mixed or rest.",
          );
          if (edit.protectedRest)
            requireEdit(
              !m.planning?.dayPolicies?.some(
                (p) => p.cycleKey === c.key && p.dayIndex === n && p.flexibility !== "fixed",
              ),
              "Protected rest requires a fixed day policy.",
            );
          d.kind = edit.dayKind;
          d.protectedRest = edit.dayKind === "rest" && edit.protectedRest;
        }
        break;
      case "assignSession": {
        editable(m, i, basis, edit.scope);
        const { d, a } = assignment(m, i, edit.day, edit.assignment);
        requireEdit(
          !placed(m, d, a) || (edit.preserveReuse && !explicitPlacement(m, d, a)),
          "This session has a pinned prescription or placement; edit that binding separately.",
        );
        const t = track(m, edit.track);
        requireEdit(t.scopeCycleKey === c.key, "Choose a track within this pattern.");
        if (a.binding) {
          if (a.binding.trackKey === t.key) break;
          const { t: previous, entries } = groups(m, d, a);
          const parts = entries
            .map(({ r, ns }) => ({
              r,
              ns: edit.scope === "pattern" ? ns : ns.filter((n) => n === i.ordinal),
            }))
            .filter(({ ns }) => ns.length);
          requireEdit(
            edit.preserveReuse || parts.every(({ r }) => !pinned(m, previous.key, r.key)),
            "This prescription is pinned to a library version.",
          );
          const pins = parts.map(({ r }) => rulePin(m, previous.key, r.key));
          editAssignment(
            m,
            i,
            edit.day,
            a.key,
            edit.scope,
            basis,
            { remove: true, preserveReuse: edit.preserveReuse },
            keys,
          );
          for (const [n, { r, ns }] of parts.entries())
            makeAssignment(m, d, t, r.snapshot, ns, keys, pins[n]);
        } else {
          requireEdit(
            edit.scope === "pattern" && a.prescription,
            "Unassigned sessions belong to the shared pattern.",
          );
          const r = {
            key: keys("rule"),
            version: 1,
            when: { dayIndex: edit.day },
            snapshot: a.prescription!,
            schedulingPolicy: "fixed",
          };
          t.prescriptionRules = [...(t.prescriptionRules ?? []), r];
          const prior = unboundPin(m, d, a);
          if (prior) {
            requireEdit(edit.preserveReuse, "This prescription is pinned to a library version.");
            assignPin(
              m,
              { cycleKey: d.cycleKey, dayIndex: d.dayIndex, assignmentKey: a.key },
              null,
            );
            assignPin(m, { trackKey: t.key, ruleKey: r.key }, prior);
          }
          delete a.prescription;
          a.binding = { trackKey: t.key, ruleKey: r.key };
        }
        break;
      }
      case "addSession": {
        editable(m, i, basis, edit.scope);
        assertSnapshot(edit.snapshot);
        const t = track(m, edit.track);
        requireEdit(t.scopeCycleKey === c.key, "Choose a track within this pattern.");
        makeAssignment(
          m,
          targetDay(m, i, edit.day, basis),
          t,
          edit.snapshot,
          edit.scope === "pattern" ? ordinals(m, c.key) : [i.ordinal],
          keys,
          edit.reuse,
        );
        break;
      }
      case "editSession":
        assertSnapshot(edit.snapshot);
        editAssignment(
          m,
          i,
          edit.day,
          edit.assignment,
          edit.scope,
          basis,
          { snapshot: edit.snapshot, reuse: edit.reuse },
          keys,
        );
        break;
      case "moveSession":
        editAssignment(
          m,
          i,
          edit.day,
          edit.assignment,
          edit.scope,
          basis,
          { toDay: edit.toDay, preserveReuse: edit.preserveReuse },
          keys,
        );
        break;
      case "removeSession":
        editAssignment(
          m,
          i,
          edit.day,
          edit.assignment,
          edit.scope,
          basis,
          { remove: true, preserveReuse: edit.preserveReuse },
          keys,
        );
        break;
      case "copySession": {
        editable(m, i, basis, edit.scope);
        const src = instance(m, edit.source);
        const { d, a } = assignment(m, src, edit.day, edit.assignment);
        const session = sourceDays(m, src)
          .find((d) => d.index === edit.day)
          ?.sessions.find((s) => s.key === a.key);
        requireEdit(
          session?.trackKey &&
            session.ruleKey &&
            (edit.preserveReuse || !pinned(m, session.trackKey, session.ruleKey)) &&
            !placed(m, d, a),
          "Assign unbound sessions and handle linked prescriptions or placements in the reuse editor.",
        );
        const t = track(m, edit.track);
        requireEdit(t.scopeCycleKey === c.key, "Choose a destination track within this pattern.");
        makeAssignment(
          m,
          targetDay(m, i, edit.day, basis),
          t,
          session!.prescription,
          edit.scope === "pattern" ? ordinals(m, c.key) : [i.ordinal],
          keys,
          edit.preserveReuse ? rulePin(m, session!.trackKey!, session!.ruleKey!) : undefined,
        );
        break;
      }
      case "copyDays": {
        editable(m, i, basis, edit.scope);
        const src = sourceDays(m, i).find((d) => d.index === edit.from);
        requireEdit(src?.sessions.length, "Choose a source day with sessions.");
        requireEdit(
          edit.to.length && !edit.to.includes(edit.from),
          "Select destination days other than the source day.",
        );
        for (const n of new Set(edit.to))
          for (const s of src!.sessions) {
            requireEdit(
              s.trackKey && s.ruleKey && (edit.preserveReuse || !pinned(m, s.trackKey, s.ruleKey)),
              "Assign unbound sessions and handle pinned library copies in the reuse editor.",
            );
            const { d, a } = assignment(m, i, edit.from, s.key);
            requireEdit(
              !placed(m, d, a),
              "A source session has placement metadata; copy its content through the reuse editor.",
            );
            makeAssignment(
              m,
              targetDay(m, i, n, basis),
              track(m, s.trackKey!),
              s.prescription,
              edit.scope === "pattern" ? ordinals(m, c.key) : [i.ordinal],
              keys,
              edit.preserveReuse ? rulePin(m, s.trackKey!, s.ruleKey!) : undefined,
            );
          }
        break;
      }
      case "clearDays":
        editable(m, i, basis, edit.scope);
        for (const n of new Set(edit.days)) {
          const d = day(m, c.key, n);
          const selected =
            edit.scope === "pattern"
              ? (d?.prescriptions ?? []).filter((a) => a.type === "workout").map((a) => a.key)
              : (sourceDays(m, i)
                  .find((x) => x.index === n)
                  ?.sessions.map((s) => s.key) ?? []);
          for (const key of selected)
            editAssignment(
              m,
              i,
              n,
              key,
              edit.scope,
              basis,
              { remove: true, preserveReuse: edit.preserveReuse },
              keys,
            );
        }
        break;
    }
  }
  if (basis.published) {
    // No interval before the effective boundary may leave, shift, or change
    // identity. Backend preview additionally verifies sealed evidence.
    const before = microcycles(original).filter((x) => !instanceEditable(x, basis));
    const after = microcycles(m).filter((x) => !instanceEditable(x, basis));
    requireEdit(
      JSON.stringify(before.map((x) => [x.key, x.startRelativeDay, x.endRelativeDayExclusive])) ===
        JSON.stringify(after.map((x) => [x.key, x.startRelativeDay, x.endRelativeDayExclusive])),
      "This edit would change an earlier microcycle boundary.",
    );
  }
  refreshTracks(m, basis);
  return m;
};
