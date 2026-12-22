// Keep versioned rules in sync with the authoritative backend catalog.
export type StartingPatternId =
  | "empty"
  | "alternating-v1"
  | "two-on-v1"
  | "three-on-v1"
  | "training-day-v1"
  | "rest-day-v1";
type DayKind = "training" | "rest";
type StartingPattern = { id: StartingPatternId; label: string; days: DayKind[] };
export const startingPatterns = (length: number): StartingPattern[] => {
  const options: StartingPattern[] = [{ id: "empty", label: "Create empty pattern", days: [] }];
  if (!Number.isSafeInteger(length) || length < 1 || length > 365) return options;
  const add = (id: StartingPatternId, label: string, days: DayKind[]) => {
    if (options.some((p) => p.days.join(",") === days.join(","))) return;
    const training = days.filter((d) => d === "training").length;
    options.push({
      id,
      label: label + " · " + training + " training / " + (days.length - training) + " rest",
      days,
    });
  };
  if (length === 1) {
    add("training-day-v1", "Training day", ["training"]);
    add("rest-day-v1", "Rest day", ["rest"]);
    return options;
  }
  for (const [id, label, run] of [
    ["alternating-v1", "Alternating training / rest", 1],
    ["two-on-v1", "Two on / one off", 2],
    ["three-on-v1", "Three on / one off", 3],
  ] as const) {
    add(
      id,
      label,
      Array.from({ length }, (_, i) =>
        i + 1 === length || (i + 1) % (run + 1) === 0 ? "rest" : "training",
      ),
    );
  }
  return options;
};
