/* oxlint-disable import/no-commonjs */
const { resolveDay, validateAvailability } = require("./program-model-v2-availability.cjs");

// Read-only, conservative availability diagnostics for V2 projection.
// There is no authoritative workout-to-window binding yet (#135).
// Do not infer a binding or divide capacity across co-dated contributions.
const inspectProjectedAvailability = ({ spec, timezone, occurrences }) => {
  if (!Array.isArray(occurrences)) throw Error("Projected occurrences must be an array");
  if (!spec)
    return {
      status: "unconfigured",
      revision: null,
      conflicts: [],
      warnings: [],
      unknown: occurrences.map((o) => ({
        code: "availability_unconfigured",
        severity: "unknown",
        occurrenceId: o.identity,
        date: o.plannedLocalDate,
      })),
    };
  validateAvailability(spec);
  if (spec.timezone !== timezone) throw Error("Availability and schedule timezone differ");
  const conflicts = [],
    warnings = [],
    unknown = [],
    days = [];
  const byDate = new Map();
  for (const item of occurrences) {
    if (typeof item.identity !== "string" || typeof item.plannedLocalDate !== "string")
      throw Error("Invalid projected occurrence");
    const list = byDate.get(item.plannedLocalDate) ?? [];
    list.push(item.identity);
    byDate.set(item.plannedLocalDate, list);
  }
  for (const [date, identities] of [...byDate].sort((a, b) => a[0].localeCompare(b[0]))) {
    const day = resolveDay(spec, date);
    days.push({
      date,
      status: day.status,
      windows: day.windows.map((w) => ({
        key: w.key,
        start: w.start,
        end: w.end,
        capacityMinutes: w.capacityMinutes ?? null,
        hardness: w.hardness ?? "hard",
      })),
    });
    for (const identity of identities.sort()) {
      const diagnostic = (code, severity) => ({ code, severity, date, occurrenceId: identity });
      if (
        day.status === "closed" ||
        (day.status !== "unspecified" &&
          day.status !== "outside_effective_range" &&
          day.windows.length === 0)
      ) {
        conflicts.push(diagnostic("availability_closed", "hard"));
      } else if (day.status === "unspecified" || day.status === "outside_effective_range") {
        unknown.push(diagnostic("availability_unverified", "unknown"));
      } else {
        unknown.push(diagnostic("window_assignment_unverified", "unknown"));
        unknown.push(diagnostic("capacity_unverified", "unknown"));
        unknown.push(diagnostic("equipment_unverified", "unknown"));
      }
    }
  }
  const sort = (a, b) =>
    a.date.localeCompare(b.date) ||
    a.occurrenceId.localeCompare(b.occurrenceId) ||
    a.code.localeCompare(b.code);
  conflicts.sort(sort);
  warnings.sort(sort);
  unknown.sort(sort);
  return { status: "configured", conflicts, warnings, unknown, days };
};
module.exports = { inspectProjectedAvailability };
