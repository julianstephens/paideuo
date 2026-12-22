export type DayKind = "training" | "mixed" | "rest";
export type DayChoice = "unspecified" | DayKind | "protected_rest";
export type DayClassification = { dayIndex: number; kind: DayKind; protectedRest: boolean };
export type RelativeDayCommand = { cycleKey: string; days: DayClassification[] };
export type DayChange = {
  dayIndex: number;
  before: DayClassification | null;
  after: DayClassification | null;
  firstDate: string;
  lastDate: string;
};
export type RelativeDayPreview = {
  programId: string;
  cycleKey: string;
  durationDays: number;
  instanceCount: number;
  previewHash: string;
  command: RelativeDayCommand;
  changes: DayChange[];
  affectedOccurrences: number;
};
export const dayOptions: { value: DayChoice; label: string }[] = [
  { value: "unspecified", label: "Unspecified" },
  { value: "training", label: "Training" },
  { value: "mixed", label: "Mixed" },
  { value: "rest", label: "Rest" },
  { value: "protected_rest", label: "Protected rest" },
];
export const choiceFor = (day: DayClassification | null | undefined): DayChoice =>
  !day ? "unspecified" : day.protectedRest ? "protected_rest" : day.kind;
export const labelFor = (day: DayClassification | null | undefined) =>
  dayOptions.find((o) => o.value === choiceFor(day))!.label;
export const commandFor = (
  cycleKey: string,
  duration: number,
  choices: Record<number, DayChoice>,
): RelativeDayCommand => {
  return {
    cycleKey,
    days: Array.from({ length: duration }, (_, i) => i + 1).flatMap(
      (dayIndex): DayClassification[] => {
        const value = choices[dayIndex] ?? "unspecified";
        if (value === "unspecified") return [];
        return [
          {
            dayIndex,
            kind: value === "protected_rest" ? "rest" : value,
            protectedRest: value === "protected_rest",
          },
        ];
      },
    ),
  };
};
const sameDay = (
  a: DayClassification | null | undefined,
  b: DayClassification | null | undefined,
) =>
  a == null
    ? b == null
    : b != null &&
      a.dayIndex === b.dayIndex &&
      a.kind === b.kind &&
      a.protectedRest === b.protectedRest;
export const dayChanges = (before: DayClassification[], after: DayClassification[]) => {
  return Array.from(new Set([...before, ...after].map((d) => d.dayIndex)))
    .sort((a, b) => a - b)
    .flatMap((dayIndex) => {
      const left = before.find((d) => d.dayIndex === dayIndex) ?? null,
        right = after.find((d) => d.dayIndex === dayIndex) ?? null;
      return sameDay(left, right) ? [] : [{ dayIndex, before: left, after: right }];
    });
};
const date = (value: unknown): value is string =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value + "T00:00:00Z")) &&
  new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
export const inspectRelativeDayPreview = (
  value: unknown,
  programId: string,
  duration: number,
  command: RelativeDayCommand,
  before: DayClassification[],
): RelativeDayPreview => {
  if (!value || typeof value !== "object") throw Error("Invalid relative-day preview.");
  const p = value as RelativeDayPreview,
    changes = dayChanges(before, command.days);
  if (
    p.programId !== programId ||
    p.cycleKey !== command.cycleKey ||
    p.durationDays !== duration ||
    !Number.isSafeInteger(p.instanceCount) ||
    p.instanceCount < 1 ||
    p.instanceCount > 520 ||
    typeof p.previewHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(p.previewHash) ||
    p.command?.cycleKey !== command.cycleKey ||
    !Array.isArray(p.command?.days) ||
    p.command.days.length !== command.days.length ||
    !p.command.days.every((d, i) => sameDay(d, command.days[i])) ||
    !Array.isArray(p.changes) ||
    p.changes.length !== changes.length ||
    !changes.length ||
    p.affectedOccurrences !== changes.length * p.instanceCount ||
    !p.changes.every(
      (change, i) =>
        change &&
        change.dayIndex === changes[i].dayIndex &&
        sameDay(change.before, changes[i].before) &&
        sameDay(change.after, changes[i].after) &&
        date(change.firstDate) &&
        date(change.lastDate) &&
        change.lastDate >= change.firstDate,
    )
  )
    throw Error(
      "The relative-day preview does not match the reviewed draft. Refresh and try again.",
    );
  return p;
};
