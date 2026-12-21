/* oxlint-disable import/no-commonjs */
// Versioned, deterministic day-type presets. Never modify a v1 rule after
// release: its expansion is part of the persisted phase receipt audit.
const startingPatternIds = [
  "empty",
  "alternating-v1",
  "two-on-v1",
  "three-on-v1",
  "training-day-v1",
  "rest-day-v1",
];
const startingPatterns = (length) => {
  const options = [{ id: "empty", days: [] }];
  if (!Number.isSafeInteger(length) || length < 1 || length > 365) return options;
  const add = (id, types) => {
    if (options.some((p) => p.days.join(",") === types.join(","))) return;
    options.push({ id, days: types });
  };
  if (length === 1) {
    add("training-day-v1", ["training"]);
    add("rest-day-v1", ["rest"]);
    return options;
  }
  for (const [id, run] of [
    ["alternating-v1", 1],
    ["two-on-v1", 2],
    ["three-on-v1", 3],
  ])
    add(
      id,
      Array.from({ length }, (_, i) =>
        i + 1 === length || (i + 1) % (run + 1) === 0 ? "rest" : "training",
      ),
    );
  return options;
};
const initialPattern = (id, length) => {
  const option = startingPatterns(length).find((p) => p.id === id);
  if (!option)
    throw new BadRequestError("Choose a starting pattern available for this microcycle length.");
  return {
    days: option.days.map((kind, i) => ({
      dayIndex: i + 1,
      kind,
      protectedRest: false,
      workouts: [],
    })),
    tracks: [],
  };
};
module.exports = { startingPatternIds, startingPatterns, initialPattern };
