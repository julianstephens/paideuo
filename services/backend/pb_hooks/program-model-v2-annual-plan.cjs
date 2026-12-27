/* oxlint-disable import/no-commonjs */
// Native cycles use the persisted civil-date anchor, never duration_weeks.
const intersects = (span, start, end) => span.start <= end && span.end >= start;
const project = (workspace, name, start, end) => {
  const span = {
    start: workspace.anchor.startLocalDate,
    end: workspace.anchor.endLocalDate,
  };
  if (!intersects(span, start, end)) return null;
  const ordinals = new Map();
  const cycles = workspace.cycles
    .map((cycle) => {
      const phase = cycle.phaseKey ?? cycle.key;
      const ordinal = (ordinals.get(phase) ?? 0) + 1;
      ordinals.set(phase, ordinal);
      return {
        id: cycle.key,
        phaseId: cycle.phaseKey,
        phaseName: cycle.phaseName || cycle.cycleName || cycle.key,
        ordinal,
        start: cycle.startLocalDate,
        end: cycle.endLocalDate,
        dayCount: cycle.days.length,
        protectedRestDays: cycle.days.filter((day) => day.protectedRest).length,
        trackNames: [...new Set(cycle.assignments.map((a) => a.trackName))].sort(),
        executionCount: new Set(cycle.assignments.map((a) => a.executionId)).size,
      };
    })
    .filter((cycle) => intersects(cycle, start, end));
  return { id: workspace.programId, name, ...span, cycles };
};
const read = (db, owner, start, end, migrated = [], { includeSessions = true } = {}) => {
  // Retain the authoritative selections in the same transaction. Inspect
  // still audits every native execution and recorded observation, including
  // those outside the visible year. Never re-read or cache authority.
  const native = require("./program-model-v2-native-calendar.cjs").inspect(db, {
    owner,
    start,
    end,
    includeSessions,
  });
  const programs = [];
  for (const [programId, selection] of native.represented) {
    const workspace = require("./program-model-v2-published-workspace.cjs").fromVerifiedSelection(
      db,
      programId,
      owner,
      selection,
    );
    const program = project(workspace, native.programNames.get(programId), start, end);
    if (program) programs.push(program);
  }
  for (const entry of migrated) {
    if (native.represented.has(entry.programId))
      throw new ApiError(409, "Planning authorities require reconciliation.");
    const program = project(entry.workspace, entry.name, start, end);
    if (program) programs.push(program);
  }
  return {
    programs: programs.sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id)),
    sessions: native.sessions,
  };
};
module.exports = { project, read };
