/* oxlint-disable import/no-commonjs */
const { assessCapacity } = require("./program-model-v2-availability.cjs");

// Read-only composition of attributed prescriptions. No calendar date, source
// identity or execution evidence is changed. Hosts are explicitly declared,
// never inferred from co-dated work.
const validKey = (x) => typeof x === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(x);
const composeProjectedWorkouts = ({
  contributions,
  bindings,
  availability = null,
  protectedDates = [],
}) => {
  if (!Array.isArray(contributions) || !Array.isArray(bindings) || !Array.isArray(protectedDates))
    throw Error("Invalid composition input");
  const source = new Map(),
    assignments = new Map(),
    conflicts = [],
    unknown = [],
    warnings = [];
  const diagnostic = (array, code, identity, details = {}) =>
    array.push({ code, contributionIdentity: identity, ...details });
  for (const c of contributions) {
    if (!validKey(c.identity) || typeof c.plannedLocalDate !== "string" || source.has(c.identity))
      throw Error("Invalid or duplicate contribution");
    source.set(c.identity, c);
  }
  for (const b of bindings) {
    if (
      !b ||
      !validKey(b.contributionIdentity) ||
      assignments.has(b.contributionIdentity) ||
      !["standalone", "host", "attach"].includes(b.mode) ||
      (b.mode === "attach" ? !validKey(b.hostIdentity) : b.hostIdentity !== undefined) ||
      (b.windowKey !== undefined && !validKey(b.windowKey)) ||
      (b.required !== undefined && typeof b.required !== "boolean") ||
      (b.order !== undefined && (!Number.isSafeInteger(b.order) || b.order < 0)) ||
      (b.durationMinutes !== undefined &&
        b.durationMinutes !== null &&
        (!Number.isSafeInteger(b.durationMinutes) || b.durationMinutes < 0)) ||
      (b.equipment !== undefined &&
        b.equipment !== null &&
        (!Array.isArray(b.equipment) || !b.equipment.every(validKey)))
    )
      throw Error("Invalid composition binding");
    if (!source.has(b.contributionIdentity)) throw Error("Binding refers to missing contribution");
    assignments.set(b.contributionIdentity, b);
  }
  // Every planned prescription requires a decision, including optional
  // contributions. No silent omission or implicit standalone fallback.
  for (const c of contributions)
    if (!assignments.has(c.identity))
      diagnostic(unknown, "composition_binding_unverified", c.identity);
  const hosts = new Map();
  for (const b of bindings) {
    if (b.mode === "attach") continue;
    const c = source.get(b.contributionIdentity);
    hosts.set(c.identity, {
      hostIdentity: c.identity,
      plannedLocalDate: c.plannedLocalDate,
      mode: b.mode,
      windowKey: b.windowKey ?? null,
      members: [],
    });
  }
  for (const b of bindings) {
    const c = source.get(b.contributionIdentity);
    const host = b.mode === "attach" ? hosts.get(b.hostIdentity) : hosts.get(c.identity);
    if (!host) {
      diagnostic(conflicts, "missing_explicit_host", c.identity, { hostIdentity: b.hostIdentity });
      continue;
    }
    if (b.mode === "attach" && host.mode !== "host") {
      diagnostic(conflicts, "attachment_requires_host", c.identity, {
        hostIdentity: host.hostIdentity,
      });
      continue;
    }
    if (c.plannedLocalDate !== host.plannedLocalDate) {
      diagnostic(conflicts, "host_date_mismatch", c.identity, { hostIdentity: host.hostIdentity });
      continue;
    }
    if (b.windowKey && host.windowKey && b.windowKey !== host.windowKey) {
      diagnostic(conflicts, "host_window_mismatch", c.identity, {
        hostIdentity: host.hostIdentity,
      });
      continue;
    }
    host.members.push({
      contributionIdentity: c.identity,
      trackKey: c.trackKey,
      sourceRuleKey: c.sourceRuleKey,
      prescriptionVersion: c.prescriptionVersion,
      prescriptionSnapshot: c.prescriptionSnapshot,
      required: b.required !== false,
      order: b.order ?? 0,
      durationMinutes: b.durationMinutes ?? null,
      equipment: b.equipment ?? null,
    });
  }
  const workouts = [...hosts.values()].sort(
    (a, b) =>
      a.plannedLocalDate.localeCompare(b.plannedLocalDate) ||
      a.hostIdentity.localeCompare(b.hostIdentity),
  );
  for (const workout of workouts) {
    workout.members.sort(
      (a, b) => a.order - b.order || a.contributionIdentity.localeCompare(b.contributionIdentity),
    );
    if (protectedDates.includes(workout.plannedLocalDate))
      diagnostic(conflicts, "protected_rest", workout.hostIdentity);
    const orders = new Set();
    for (const member of workout.members) {
      if (orders.has(member.order))
        diagnostic(conflicts, "component_order_ambiguous", member.contributionIdentity, {
          hostIdentity: workout.hostIdentity,
          order: member.order,
        });
      orders.add(member.order);
    }
    if (!availability) {
      diagnostic(unknown, "availability_unconfigured", workout.hostIdentity);
      continue;
    }
    const durationKnown = workout.members.every((m) => m.durationMinutes !== null);
    const equipmentKnown = workout.members.every((m) => m.equipment !== null);
    const assessment = assessCapacity(
      availability,
      workout.plannedLocalDate,
      [
        {
          identity: workout.hostIdentity,
          windowKey: workout.windowKey,
          durationMinutes: durationKnown
            ? workout.members.reduce((n, m) => n + m.durationMinutes, 0)
            : null,
          equipment: equipmentKnown
            ? [...new Set(workout.members.flatMap((m) => m.equipment))].sort()
            : null,
        },
      ],
      protectedDates.includes(workout.plannedLocalDate),
    );
    for (const [array, items] of [
      [conflicts, assessment.conflicts],
      [warnings, assessment.warnings],
      [unknown, assessment.unknown],
    ]) {
      for (const issue of items)
        if (issue.code !== "protected_rest")
          diagnostic(array, issue.code, workout.hostIdentity, {
            windowKey: issue.windowKey ?? workout.windowKey,
            ...(issue.demandMinutes === undefined
              ? {}
              : { demandMinutes: issue.demandMinutes, capacityMinutes: issue.capacityMinutes }),
          });
    }
  }
  // A window is one shared resource pool even when each workout is
  // independently hosted. Account for every host once; unresolved demand
  // stays unknown instead of certifying an available remainder.
  const claims = new Map();
  for (const workout of workouts) {
    if (!workout.windowKey) continue;
    const key = workout.plannedLocalDate + ":" + workout.windowKey;
    const peers = claims.get(key) ?? [];
    peers.push(workout);
    claims.set(key, peers);
  }
  for (const peers of claims.values()) {
    if (peers.length < 2) continue;
    const [first] = peers;
    const identities = peers.map((w) => w.hostIdentity).sort();
    const durationKnown = peers.every((w) => w.members.every((m) => m.durationMinutes !== null));
    if (!durationKnown) {
      for (const identity of identities)
        diagnostic(unknown, "shared_window_capacity_unverified", identity, {
          hostIdentities: identities,
          windowKey: first.windowKey,
        });
      continue;
    }
    if (!availability) continue;
    const assignments = peers.map((w) => ({
      identity: w.hostIdentity,
      windowKey: w.windowKey,
      durationMinutes: w.members.reduce((sum, m) => sum + m.durationMinutes, 0),
      equipment: w.members.every((m) => m.equipment !== null)
        ? [...new Set(w.members.flatMap((m) => m.equipment))].sort()
        : null,
    }));
    const shared = assessCapacity(availability, first.plannedLocalDate, assignments);
    for (const issue of shared.conflicts.filter((x) => x.code === "capacity_exceeded"))
      diagnostic(conflicts, "capacity_exceeded", first.hostIdentity, {
        windowKey: first.windowKey,
        hostIdentities: identities,
        demandMinutes: issue.demandMinutes,
        capacityMinutes: issue.capacityMinutes,
      });
    for (const issue of shared.warnings.filter((x) => x.code === "capacity_exceeded"))
      diagnostic(warnings, "capacity_exceeded", first.hostIdentity, {
        windowKey: first.windowKey,
        hostIdentities: identities,
        demandMinutes: issue.demandMinutes,
        capacityMinutes: issue.capacityMinutes,
      });
    if (shared.unknown.some((x) => x.code === "capacity_unverified"))
      for (const identity of identities)
        diagnostic(unknown, "shared_window_capacity_unverified", identity, {
          hostIdentities: identities,
          windowKey: first.windowKey,
        });
  }
  const stable = (a, b) =>
    a.contributionIdentity.localeCompare(b.contributionIdentity) || a.code.localeCompare(b.code);
  conflicts.sort(stable);
  unknown.sort(stable);
  warnings.sort(stable);
  return {
    workouts,
    conflicts,
    warnings,
    unknown,
    ready: conflicts.length === 0 && unknown.length === 0,
  };
};
module.exports = { composeProjectedWorkouts };
