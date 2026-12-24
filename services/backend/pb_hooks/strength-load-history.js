/**
 * Read-only lookup for the last *performed* load of the same named strength
 * exercise. Component keys identify schedule instances and cannot be compared
 * across sessions; names are compared exactly after whitespace/case normalization.
 * Never mix separate users' records (the caller must apply the owner filter).
 */
const canonicalExercise = (name) =>
  typeof name === "string" ? name.trim().replace(/\s+/g, " ").toLocaleLowerCase("en") : "";

const latestLoggedLoad = (results, exerciseName, excludeSessionId = null, exerciseId = null) => {
  const target = canonicalExercise(exerciseName);
  if (!exerciseId && !target) return null;
  for (const row of results) {
    const session = row.session;
    if (!session || session.id === excludeSessionId) continue;
    const components = session.prescription?.components;
    if (!Array.isArray(components)) continue;
    const component = components.find((item) => item.key === row.componentKey);
    if (
      !component ||
      (exerciseId
        ? component.exerciseId !== exerciseId
        : component.exerciseId || canonicalExercise(component.name) !== target)
    )
      continue;
    // Prefer the last captured set, then its ordinal for legacy entries without timestamps.
    const sets = Array.isArray(row.strengthSets) ? row.strengthSets : [];
    const performed = sets
      .filter(
        (set) =>
          set &&
          Number.isFinite(set.load?.value) &&
          set.load.value >= 0 &&
          typeof set.load.unit === "string" &&
          set.load.unit.trim(),
      )
      .sort(
        (a, b) =>
          (b.recordedAt ?? 0) - (a.recordedAt ?? 0) || (b.setNumber ?? 0) - (a.setNumber ?? 0),
      );
    if (!performed.length) continue;
    const last = performed[0];
    return {
      date: session.completedDate || session.date,
      exerciseName: component.name,
      setNumber: last.setNumber,
      load: { value: last.load.value, unit: last.load.unit },
      reps: last.reps ?? null,
    };
  }
  return null;
};

// Use authoritative completed projections, never planned snapshots or pending
// device attempts. Migrated live executions supersede their legacy calendar row.
const mergeCompletedHistory = (legacy, completed) => {
  const replaced = new Set(completed.map((s) => s.id.replace(/^v2-runtime:/, "")));
  const native = completed.flatMap((session) =>
    (session.componentResults || []).map((row) => ({
      componentKey: row.componentKey,
      strengthSets: row.strengthSets,
      session: {
        id: session.id,
        date: session.scheduledDate,
        completedDate: session.completion?.completedDate,
        prescription: session.prescription,
      },
    })),
  );
  return [...legacy.filter((row) => !replaced.has(row.session.id)), ...native].sort(
    (a, b) =>
      b.session.date.localeCompare(a.session.date) || b.session.id.localeCompare(a.session.id),
  );
};
// oxlint-disable-next-line import/no-commonjs
module.exports = { canonicalExercise, latestLoggedLoad, mergeCompletedHistory };
