/* oxlint-disable import/no-commonjs */
// A composed execution belongs to exactly one published microcycle by date.
// Summaries use the original execution once, never one row per contribution.
const group = (workspace, sessions) => {
  const blocks = new Map();
  const assigned = new Set();
  for (const cycle of workspace.cycles) {
    const id = cycle.phaseKey || cycle.key;
    const window = { start: cycle.startLocalDate, end: cycle.endLocalDate };
    const items = sessions.filter(
      (s) => s.scheduledDate >= window.start && s.scheduledDate <= window.end,
    );
    for (const item of items) {
      if (assigned.has(item.id))
        throw new ApiError(409, "Native analysis requires reconciliation.");
      assigned.add(item.id);
    }
    if (!blocks.has(id))
      blocks.set(id, {
        id,
        label: cycle.phaseName || cycle.cycleName || cycle.key,
        window: { ...window },
        sessions: [],
        cycles: [],
      });
    const block = blocks.get(id);
    block.window.end = window.end;
    block.sessions.push(...items);
    block.cycles.push({
      id: cycle.key,
      label: "Cycle " + (block.cycles.length + 1),
      window,
      sessions: items,
    });
  }
  if (!blocks.size || assigned.size !== sessions.length)
    throw new ApiError(409, "Native analysis requires reconciliation.");
  return {
    window: { start: workspace.anchor.startLocalDate, end: workspace.anchor.endLocalDate },
    blocks: [...blocks.values()],
  };
};
module.exports = { group };
