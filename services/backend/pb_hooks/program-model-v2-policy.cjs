/* oxlint-disable import/no-commonjs */
// Policy precedence: program -> ancestor cycles (outer-to-inner) -> track ->
// occurrence. Null/undefined means inherit; "fixed" is an explicit override.
const POLICIES = new Set(["fixed", "sequential", "hybrid"]);
const validatePolicy = (value, label) => {
  if (!POLICIES.has(value)) throw new Error("Invalid " + label + ": " + value);
};
const resolveEffectivePolicy = ({ program, cycles = [], track, occurrence }) => {
  if (!program || !track) throw new Error("Program and track are required");
  const byKey = new Map(cycles.map((c) => [c.key, c]));
  let policy = program.schedulingPolicy ?? "fixed";
  validatePolicy(policy, "program scheduling policy");
  const chain = [];
  const seen = new Set();
  let key = track.scopeCycleKey;
  while (key != null) {
    if (seen.has(key)) throw new Error("Cycle policy inheritance cycle: " + key);
    seen.add(key);
    const cycle = byKey.get(key);
    if (!cycle) throw new Error("Missing policy ancestor cycle: " + key);
    chain.unshift(cycle);
    key = cycle.parentKey;
  }
  let source = program.schedulingPolicy != null ? "program" : "default";
  for (const cycle of chain) {
    if (cycle.schedulingPolicy != null) {
      validatePolicy(cycle.schedulingPolicy, "cycle scheduling policy");
      policy = cycle.schedulingPolicy;
      source = "cycle:" + cycle.key;
    }
  }
  if (track.schedulingPolicy != null) {
    validatePolicy(track.schedulingPolicy, "track scheduling policy");
    policy = track.schedulingPolicy;
    source = "track:" + track.key;
  }
  if (occurrence?.schedulingPolicy != null) {
    validatePolicy(occurrence.schedulingPolicy, "occurrence scheduling policy");
    policy = occurrence.schedulingPolicy;
    source = "occurrence:" + occurrence.identity;
  }
  return { policy, source };
};

// Read-only, dependency-limited intentional move assessment for future #127.
// Edges establish explicit order/recovery requirements; adjacency in a
// sequential track is not an edge and never authorizes an automatic move.
const assessSequentialMove = ({ occurrences, move, dependencies = [], includedTrackKeys }) => {
  if (
    !Array.isArray(occurrences) ||
    !Array.isArray(dependencies) ||
    !move ||
    typeof move !== "object"
  )
    throw new Error("Invalid move assessment input");
  const civilDate = (d) =>
    typeof d === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(d) &&
    Number.isFinite(Date.parse(d + "T00:00:00.000Z")) &&
    new Date(Date.parse(d + "T00:00:00.000Z")).toISOString().slice(0, 10) === d;
  const addDays = (d, n) =>
    new Date(Date.parse(d + "T00:00:00.000Z") + n * 86400000).toISOString().slice(0, 10);
  const byId = new Map(occurrences.map((o) => [o.identity, o]));
  if (byId.size !== occurrences.length) throw new Error("Duplicate occurrence identity");
  const target = byId.get(move.identity);
  if (!target || !civilDate(move.toLocalDate)) throw new Error("Unknown move or invalid date");
  if (target.schedulingPolicy === "fixed") {
    // A user can intentionally move fixed work in #127, but this assessment
    // does not grant that permission or silently change committed history.
    // The requested move is still inspected for dependent work.
  }
  const scoped = new Set(includedTrackKeys ?? [target.trackKey]);
  scoped.add(target.trackKey);
  const edges = new Map();
  const distinct = new Set();
  for (const dep of dependencies) {
    const before = byId.get(dep.before),
      after = byId.get(dep.after);
    if (!before || !after || before.identity === after.identity) {
      throw new Error("Dependency has missing or self-referential occurrence");
    }
    const separation = dep.minSeparationDays ?? 0;
    if (!Number.isSafeInteger(separation) || separation < 0) {
      throw new Error("Invalid minimum dependency separation");
    }
    const edgeKey = before.identity + ":" + after.identity;
    if (distinct.has(edgeKey)) throw new Error("Duplicate dependency");
    distinct.add(edgeKey);
    if (!edges.has(before.identity)) edges.set(before.identity, []);
    edges.get(before.identity).push({ after: after.identity, separation });
  }
  // Detect cycles even when not reachable from the selected move.
  const visiting = new Set(),
    visited = new Set();
  const dfs = (id) => {
    if (visiting.has(id)) throw new Error("Cyclic dependency graph");
    if (visited.has(id)) return;
    visiting.add(id);
    for (const edge of edges.get(id) ?? []) dfs(edge.after);
    visiting.delete(id);
    visited.add(id);
  };
  for (const id of byId.keys()) dfs(id);

  const dates = new Map(occurrences.map((o) => [o.identity, o.plannedLocalDate]));
  if ([...dates.values()].some((d) => !civilDate(d))) {
    throw new Error("All projected occurrences need valid civil dates");
  }
  dates.set(target.identity, move.toLocalDate);
  const changes = new Map();
  const conflicts = [];
  // A successor moved too early cannot be fixed by changing its predecessor
  // without additional explicit intent. Report the incoming-edge violation.
  for (const [before, outgoing] of edges) {
    for (const edge of outgoing) {
      if (edge.after !== target.identity) continue;
      const earliest = addDays(dates.get(before), edge.separation);
      if (move.toLocalDate < earliest) {
        conflicts.push({
          code: "dependency_predecessor_conflict",
          before,
          after: target.identity,
          earliestLocalDate: earliest,
        });
      }
    }
  }
  const queue = [target.identity];
  while (queue.length) {
    const id = queue.shift();
    for (const edge of edges.get(id) ?? []) {
      const dependent = byId.get(edge.after);
      const earliest = addDays(dates.get(id), edge.separation);
      if (dates.get(edge.after) >= earliest) continue;
      if (!scoped.has(dependent.trackKey)) {
        conflicts.push({
          code: "dependent_track_outside_scope",
          before: id,
          after: edge.after,
          earliestLocalDate: earliest,
          trackKey: dependent.trackKey,
        });
        continue;
      }
      const fromLocalDate = dates.get(edge.after);
      dates.set(edge.after, earliest);
      const previous = changes.get(edge.after);
      changes.set(edge.after, {
        identity: edge.after,
        trackKey: dependent.trackKey,
        fromLocalDate: previous?.fromLocalDate ?? fromLocalDate,
        toLocalDate: earliest,
        cause: id,
      });
      queue.push(edge.after);
    }
  }
  // Sequential chronology is meaningful but it is not permission to move
  // uninvolved work. Surface violations without fabricating dependency edges.
  const trackOrder = occurrences
    .filter((o) => o.trackKey === target.trackKey && o.schedulingPolicy === "sequential")
    .slice()
    .sort(
      (a, b) =>
        a.originalLocalDate.localeCompare(b.originalLocalDate) ||
        a.identity.localeCompare(b.identity),
    );
  for (let i = 1; i < trackOrder.length; i++) {
    const before = trackOrder[i - 1],
      after = trackOrder[i];
    if (dates.get(before.identity) > dates.get(after.identity)) {
      conflicts.push({
        code: "sequential_order_conflict",
        before: before.identity,
        after: after.identity,
        message: "Order is violated; no undeclared downstream move was proposed.",
      });
    }
  }
  return {
    requested: {
      identity: target.identity,
      fromLocalDate: target.plannedLocalDate,
      toLocalDate: move.toLocalDate,
    },
    proposals: [...changes.values()],
    conflicts,
  };
};
module.exports = { resolveEffectivePolicy, assessSequentialMove };
