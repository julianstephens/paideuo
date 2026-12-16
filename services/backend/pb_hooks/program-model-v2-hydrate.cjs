/* oxlint-disable import/no-commonjs */
// Convert owned PocketBase V2 read records back into the validated logical
// scheduling model. Broken/cross-program references must be errors, not blanks.
const hydrateV2Graph = (source, programKey) => {
  const arrays = ["cycles", "cycle_instances", "relative_days", "tracks", "contributions"];
  if (!source || arrays.some((k) => !Array.isArray(source[k]))) {
    throw new Error("Incomplete V2 persistence snapshot");
  }
  for (const k of arrays)
    for (const r of source[k]) {
      if (r.program !== programKey) throw new Error(k + " contains a foreign program record");
    }
  const cycles = new Map(source.cycles.map((c) => [c.id, c.key]));
  const instances = new Map(source.cycle_instances.map((i) => [i.id, i.instance_key]));
  const tracks = new Map(source.tracks.map((t) => [t.id, t.track_key]));
  const getKey = (map, id, label) => {
    if (!id) return undefined;
    const value = map.get(id);
    if (!value) throw new Error(label + " references a missing or foreign record");
    return value;
  };
  return {
    modelVersion: 2,
    programKey,
    cycles: source.cycles.map((c) => ({
      key: c.key,
      kind: c.kind,
      position: c.position,
      durationDays: c.duration_days,
      startOffsetDays: c.start_offset_days ?? 0,
      parentKey: getKey(cycles, c.parent, "Cycle"),
      boundaryPolicy: c.boundary_policy,
      boundaryOptions: c.boundary_options ?? {},
      schedulingPolicy: c.policy_overrides?.schedulingPolicy ?? undefined,
      objectives: c.objectives ?? [],
      revision: c.revision,
    })),
    instances: source.cycle_instances.map((i) => ({
      key: i.instance_key,
      cycleKey: getKey(cycles, i.definition, "Cycle instance"),
      parentKey: getKey(instances, i.parent_instance, "Cycle instance parent"),
      ordinal: i.ordinal,
      startRelativeDay: i.start_relative_day,
      endRelativeDayExclusive: i.end_relative_day_exclusive,
      definitionRevision: i.definition_revision,
    })),
    relativeDays: source.relative_days.map((d) => ({
      cycleKey: getKey(cycles, d.cycle, "Relative day"),
      dayIndex: d.day_index,
      kind: d.day_kind,
      protectedRest: Boolean(d.protected_rest),
      recoveryAssignment: d.recovery_assignment ?? undefined,
      prescriptions: d.prescriptions ?? [],
    })),
    tracks: source.tracks.map((t) => ({
      key: t.track_key,
      name: t.name,
      priority: t.priority ?? 0,
      scopeCycleKey: getKey(cycles, t.scope_cycle, "Programming track"),
      temporalBasis: t.temporal_basis,
      range:
        t.range_mode === "explicit"
          ? {
              mode: "explicit",
              startLocalDate: t.start_local_date,
              ...(t.end_local_date ? { endLocalDate: t.end_local_date } : {}),
            }
          : { mode: "inherit" },
      recurrence: t.recurrence,
      prescriptionRules: t.prescription_rules ?? [],
      schedulingPolicy: t.policy_overrides?.schedulingPolicy ?? undefined,
      constraints: t.policy_overrides?.constraints ?? undefined,
      compositionRule: t.composition_rule ?? {},
      exceptions: t.exceptions ?? [],
      revision: t.revision,
    })),
    contributions: source.contributions.map((c) => ({
      persistedId: c.id,
      trackKey: getKey(tracks, c.track, "Contribution"),
      cycleInstanceKey: getKey(instances, c.cycle_instance, "Contribution instance"),
      ruleKey: c.source_rule_key,
      ordinal: c.recurrence_ordinal,
      ...(c.relative_day_index ? { relativeDayIndex: c.relative_day_index } : {}),
      originalLocalDate: c.original_local_date || undefined,
      plannedLocalDate: c.planned_local_date || undefined,
      scheduleTimezone: c.schedule_timezone || undefined,
      prescriptionSnapshot: c.prescription_snapshot,
      prescriptionVersion: c.prescription_version,
    })),
  };
};
module.exports = { hydrateV2Graph };
