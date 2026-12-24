import type { PhaseComponent } from "./PhasePatternEditor";

type SourceComponent = Omit<PhaseComponent, "key">;
type KeyFactory = () => string;

// Reuse is a value copy. Placement ids are local to a new insertion, and
// each expanded component gets a new identity. No Library link is retained.
export const copyPhaseComponents = (
  source: readonly SourceComponent[],
  makeKey: KeyFactory,
): PhaseComponent[] => {
  const ids = new Map<string, string>();
  return source.map((value) => {
    const c = structuredClone(value);
    if (c.routine) {
      const prior = c.routine.id;
      if (!ids.has(prior)) ids.set(prior, "routine-" + makeKey());
      c.routine.id = ids.get(prior)!;
    }
    return { ...c, key: makeKey().replace(/^session-/, "component-") };
  });
};

export const expandRoutine = (
  source: readonly SourceComponent[],
  name: string,
  rounds: number,
  available: number,
  makeKey: KeyFactory,
): PhaseComponent[] => {
  if (
    !source.length ||
    !Number.isInteger(rounds) ||
    rounds < 1 ||
    rounds > 99 ||
    source.length * rounds > available
  )
    throw Error("Choose rounds within the session component limit.");
  const id = "routine-" + makeKey();
  return Array.from({ length: rounds }, (_, i) =>
    source.map((c) => ({
      ...structuredClone(c),
      key: makeKey().replace(/^session-/, "component-"),
      routine: { id, name, round: i + 1 },
    })),
  ).flat();
};

type GroupedComponent = Pick<PhaseComponent, "key" | "routine">;
const span = (components: GroupedComponent[], index: number): [number, number] => {
  const id = components[index]?.routine?.id;
  if (!id) return [index, index];
  let start = index,
    end = index;
  while (start > 0 && components[start - 1].routine?.id === id) start--;
  while (end + 1 < components.length && components[end + 1].routine?.id === id) end++;
  return [start, end];
};

// Reorder within a round, or move the entire placement relative to another
// placement/standalone component. Never split a group or mix its rounds.
export const reorderPhaseComponents = <T extends GroupedComponent>(
  components: T[],
  from: number,
  to: number,
) => {
  if (from < 0 || to < 0 || from >= components.length || to >= components.length || from === to)
    return components;
  const a = components[from],
    b = components[to],
    next = [...components];
  if (a.routine && a.routine.id === b.routine?.id) {
    if (a.routine.round !== b.routine.round) return components;
    next.splice(to, 0, ...next.splice(from, 1));
    return next;
  }
  const [start, end] = span(components, from),
    [targetStart, targetEnd] = span(components, to);
  const count = end - start + 1,
    moving = next.splice(start, count);
  next.splice(from < to ? targetEnd + 1 - count : targetStart, 0, ...moving);
  return next;
};

export const removePhaseComponent = <T extends GroupedComponent>(
  components: T[],
  key: string,
  wholeRoutine = false,
) => {
  const id = components.find((c) => c.key === key)?.routine?.id;
  const remaining = components.filter(
    (c) => c.key !== key && !(wholeRoutine && id && c.routine?.id === id),
  );
  if (!id || wholeRoutine) return remaining;
  const rounds = new Map<number, number>();
  return remaining.map((c) => {
    if (c.routine?.id !== id) return c;
    if (!rounds.has(c.routine.round)) rounds.set(c.routine.round, rounds.size + 1);
    return { ...c, routine: { ...c.routine, round: rounds.get(c.routine.round)! } };
  });
};

// Duplicate the selected round at the end of the same placement, preserving
// the prior rounds and assigning fresh component keys.
export const duplicateRoutineRound = (
  components: PhaseComponent[],
  key: string,
  makeKey: KeyFactory,
) => {
  const selected = components.find((c) => c.key === key);
  if (!selected?.routine) return components;
  const r = selected.routine;
  const group = components.filter((c) => c.routine?.id === r.id);
  const round = group.filter((c) => c.routine?.round === r.round);
  const last = group[group.length - 1];
  const nextRound = last.routine!.round + 1;
  if (components.length + round.length > 24 || nextRound > 99) return components;
  const next = [...components];
  next.splice(
    components.indexOf(last) + 1,
    0,
    ...round.map((c) => ({
      ...structuredClone(c),
      key: makeKey().replace(/^session-/, "component-"),
      routine: { ...r, round: nextRound },
    })),
  );
  return next;
};
