/* oxlint-disable import/no-commonjs */
const isTimestamp = (value) =>
  Number.isSafeInteger(value) && value > 0 && value <= 8640000000000000;

const activeDuration = (value, start, end) => {
  if (value === undefined) return {};
  if (!Number.isSafeInteger(value) || value < 0 || value > end - start)
    throw new BadRequestError("Active timer duration must fit within its wall-clock interval.");
  return { activeDurationMs: value };
};
const parseTiming = (timing, components) => {
  const { startedAt, stoppedAt, sections } = timing ?? {};
  if (
    !isTimestamp(startedAt) ||
    !isTimestamp(stoppedAt) ||
    stoppedAt < startedAt ||
    !Array.isArray(sections) ||
    sections.length > 1000
  ) {
    throw new BadRequestError("The workout timer has invalid timestamps or too many sections.");
  }

  const active = activeDuration(timing.activeDurationMs, startedAt, stoppedAt);
  let previousEnd = startedAt;
  const validatedSections = sections.map((section) => {
    const { target, startedAt: start, stoppedAt: end } = section ?? {};
    if (
      !isTimestamp(start) ||
      !isTimestamp(end) ||
      start < previousEnd ||
      end < start ||
      end > stoppedAt
    ) {
      throw new BadRequestError(
        "Workout sections must be ordered and fall within the workout timer.",
      );
    }
    previousEnd = end;
    if (target?.kind === "component" && typeof target.key === "string" && target.key) {
      const component = components.find((item) => item.key === target.key);
      if (component) {
        return {
          target: { kind: "component", key: target.key },
          label: component.routine
            ? `${component.name} · ${component.routine.name}, round ${component.routine.round}`
            : component.name,
          startedAt: start,
          stoppedAt: end,
          ...activeDuration(section.activeDurationMs, start, end),
        };
      }
    }
    if (
      target?.kind === "routine" &&
      typeof target.id === "string" &&
      Number.isSafeInteger(target.round)
    ) {
      const routine = components.find(
        (item) => item.routine?.id === target.id && item.routine.round === target.round,
      )?.routine;
      if (routine) {
        return {
          target: { kind: "routine", id: routine.id, round: routine.round },
          label: `${routine.name} · Round ${routine.round}`,
          startedAt: start,
          stoppedAt: end,
          ...activeDuration(section.activeDurationMs, start, end),
        };
      }
    }
    throw new BadRequestError("A timed section is no longer in this workout prescription.");
  });
  if (
    active.activeDurationMs !== undefined &&
    validatedSections.reduce((sum, s) => sum + (s.activeDurationMs ?? 0), 0) >
      active.activeDurationMs
  )
    throw new BadRequestError("Active section durations exceed the workout active duration.");
  return { startedAt, stoppedAt, ...active, sections: validatedSections };
};

// PocketBase can reorder JSON object keys. Keep the revision and retry comparison stable.
const timingData = ({ startedAt, stoppedAt, activeDurationMs, sections }) => ({
  startedAt,
  stoppedAt,
  ...(activeDurationMs !== undefined ? { activeDurationMs } : {}),
  sections: sections.map(
    ({ target, label, startedAt: start, stoppedAt: end, activeDurationMs }) => ({
      target:
        target.kind === "component"
          ? { kind: "component", key: target.key }
          : { kind: "routine", id: target.id, round: target.round },
      label,
      startedAt: start,
      stoppedAt: end,
      ...(activeDurationMs !== undefined ? { activeDurationMs } : {}),
    }),
  ),
});

module.exports = { parseTiming, timingData };
