/* oxlint-disable import/no-commonjs */
// Pure V2 constraint diagnostics. No dates, work, or host assignments are
// modified: #127 owns confirmed revisions; #134/#135 own capacity and hosts.
const civilMs = (date) => {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error("Invalid civil date: " + date);
  }
  const ms = Date.parse(date + "T00:00:00.000Z");
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== date) {
    throw new Error("Invalid civil date: " + date);
  }
  return ms;
};
const offset = (date, days) => new Date(civilMs(date) + days * 86400000).toISOString().slice(0, 10);
const weekday = (date) => ((new Date(civilMs(date)).getUTCDay() + 6) % 7) + 1;
const hardness = (value) => value ?? "hard";
const validatePlacementConstraints = (value) => {
  if (value == null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Placement constraints must be an object");
  }
  const allowed = new Set([
    "earliestLocalDate",
    "latestLocalDate",
    "allowedWeekdays",
    "orderedAfterOccurrenceId",
    "minSeparationDays",
    "maxSeparationDays",
    "minRecoveryHours",
    "fixedPlacement",
    "hardness",
    "hybridWindow",
    "dependencies",
  ]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error("Unknown placement constraint: " + key);
  }
  for (const field of ["earliestLocalDate", "latestLocalDate"]) {
    if (value[field] != null) civilMs(value[field]);
  }
  if (
    value.earliestLocalDate &&
    value.latestLocalDate &&
    value.earliestLocalDate > value.latestLocalDate
  ) {
    throw new Error("Placement earliest date exceeds latest date");
  }
  if (value.allowedWeekdays != null) {
    if (
      !Array.isArray(value.allowedWeekdays) ||
      value.allowedWeekdays.length === 0 ||
      new Set(value.allowedWeekdays).size !== value.allowedWeekdays.length ||
      !value.allowedWeekdays.every((n) => Number.isInteger(n) && n >= 1 && n <= 7)
    ) {
      throw new Error("Invalid allowed weekdays");
    }
  }
  if (
    value.orderedAfterOccurrenceId != null &&
    (typeof value.orderedAfterOccurrenceId !== "string" || !value.orderedAfterOccurrenceId.trim())
  ) {
    throw new Error("Invalid ordering reference");
  }
  for (const field of ["minSeparationDays", "maxSeparationDays", "minRecoveryHours"]) {
    if (
      value[field] != null &&
      (!Number.isFinite(value[field]) ||
        value[field] < 0 ||
        (field !== "minRecoveryHours" && !Number.isSafeInteger(value[field])))
    ) {
      throw new Error("Invalid " + field);
    }
  }
  if (
    value.minSeparationDays != null &&
    value.maxSeparationDays != null &&
    value.minSeparationDays > value.maxSeparationDays
  ) {
    throw new Error("Minimum separation exceeds maximum");
  }
  if (value.fixedPlacement != null && typeof value.fixedPlacement !== "boolean") {
    throw new Error("fixedPlacement must be boolean");
  }
  if (!["hard", "soft"].includes(hardness(value.hardness))) {
    throw new Error("Constraint hardness must be hard or soft");
  }
  if (value.dependencies != null) {
    if (!Array.isArray(value.dependencies)) throw new Error("Dependencies must be an array");
    for (const dep of value.dependencies) {
      if (
        !dep ||
        typeof dep !== "object" ||
        Array.isArray(dep) ||
        typeof dep.beforeContributionIdentity !== "string" ||
        !dep.beforeContributionIdentity.trim() ||
        !Number.isSafeInteger(dep.minSeparationDays ?? 0) ||
        (dep.minSeparationDays ?? 0) < 0 ||
        (dep.maxSeparationDays != null &&
          (!Number.isSafeInteger(dep.maxSeparationDays) ||
            dep.maxSeparationDays < (dep.minSeparationDays ?? 0))) ||
        (dep.minRecoveryHours != null &&
          (!Number.isFinite(dep.minRecoveryHours) || dep.minRecoveryHours < 0))
      ) {
        throw new Error("Invalid explicit dependency");
      }
    }
  }
  if (value.hybridWindow != null) {
    const w = value.hybridWindow;
    if (
      !w ||
      typeof w !== "object" ||
      Array.isArray(w) ||
      Object.keys(w).some((k) => !["earliestOffsetDays", "latestOffsetDays"].includes(k)) ||
      !Number.isSafeInteger(w.earliestOffsetDays) ||
      !Number.isSafeInteger(w.latestOffsetDays) ||
      w.earliestOffsetDays > w.latestOffsetDays ||
      w.earliestOffsetDays < -31 ||
      w.latestOffsetDays > 31
    ) {
      throw new Error("Hybrid window must be ordered offsets within 31 civil days");
    }
  }
  return value;
};

const evaluateScheduleConstraints = ({
  occurrences,
  byTrack = {},
  byOccurrence = {},
  protectedDates = [],
  range,
}) => {
  if (!Array.isArray(occurrences) || !Array.isArray(protectedDates)) {
    throw new Error("Occurrences and protected dates must be arrays");
  }
  if (range) {
    civilMs(range.start);
    civilMs(range.end);
  }
  const seen = new Set(),
    byId = new Map();
  for (const o of occurrences) {
    if (!o || typeof o.identity !== "string" || seen.has(o.identity)) {
      throw new Error("Duplicate or invalid occurrence identity");
    }
    seen.add(o.identity);
    byId.set(o.identity, o);
    civilMs(o.plannedLocalDate);
    civilMs(o.originalLocalDate);
  }
  const protectedSet = new Set(protectedDates);
  for (const date of protectedSet) civilMs(date);
  const conflicts = [],
    warnings = [],
    unknown = [],
    alternatives = {};
  const report = (code, o, details = {}, level = "hard") => {
    const entry = {
      code,
      severity: level,
      occurrenceId: o.identity,
      trackKey: o.trackKey,
      date: o.plannedLocalDate,
      ...details,
    };
    if (level === "soft") warnings.push(entry);
    else if (level === "unknown") unknown.push(entry);
    else conflicts.push(entry);
  };
  // Only report alternatives. Never move an occurrence merely because an
  // eligible window is present. Availability/host constraints require #134/135.
  const check = (o, date, rules, emit = true) => {
    const problems = [];
    const add = (code, detail = {}, severity = hardness(rules.hardness)) => {
      problems.push({ code, detail, severity });
    };
    if (range && (date < range.start || date > range.end)) add("outside_program_range", {}, "hard");
    if (o.activeRange && (date < o.activeRange.start || date > o.activeRange.end)) {
      add("outside_track_active_range", {}, "hard");
    }
    if (o.cycleRange && (date < o.cycleRange.start || date > o.cycleRange.end)) {
      add("outside_cycle_instance", {}, "hard");
    }
    if (protectedSet.has(date)) add("protected_rest", {}, "hard");
    if (rules.earliestLocalDate && date < rules.earliestLocalDate) add("before_earliest_date");
    if (rules.latestLocalDate && date > rules.latestLocalDate) add("after_latest_date");
    if (rules.allowedWeekdays && !rules.allowedWeekdays.includes(weekday(date))) {
      add("weekday_not_allowed", { allowedWeekdays: rules.allowedWeekdays });
    }
    if (rules.fixedPlacement && date !== o.originalLocalDate) add("fixed_placement", {}, "hard");
    if (rules.hybridWindow) {
      const earliest = offset(o.originalLocalDate, rules.hybridWindow.earliestOffsetDays);
      const latest = offset(o.originalLocalDate, rules.hybridWindow.latestOffsetDays);
      if (date < earliest || date > latest)
        add("outside_hybrid_window", { earliest, latest }, "hard");
    }
    const dependencies = rules.dependencies ?? [];
    for (const dep of dependencies) {
      const predecessor = byId.get(dep.beforeContributionIdentity);
      if (!predecessor) {
        add("missing_predecessor", { before: dep.beforeContributionIdentity });
        continue;
      }
      const gap = (civilMs(date) - civilMs(predecessor.plannedLocalDate)) / 86400000;
      if (gap < (dep.minSeparationDays ?? 0)) {
        add("ordering_or_spacing_violation", {
          before: predecessor.identity,
          minSeparationDays: dep.minSeparationDays ?? 0,
        });
      }
      if (dep.maxSeparationDays != null && gap > dep.maxSeparationDays) {
        add("max_separation_exceeded", {
          before: predecessor.identity,
          maxSeparationDays: dep.maxSeparationDays,
        });
      }
      if (dep.minRecoveryHours != null) {
        const earlier = predecessor.endInstant,
          later = o.startInstant;
        const valid = (v) =>
          typeof v === "string" &&
          /(?:Z|[+-]\d{2}:\d{2})$/.test(v) &&
          Number.isFinite(Date.parse(v));
        if (!valid(earlier) || !valid(later)) {
          add(
            "recovery_hours_unverified",
            { before: predecessor.identity, minRecoveryHours: dep.minRecoveryHours },
            "unknown",
          );
        } else {
          const hours = (Date.parse(later) - Date.parse(earlier)) / 3600000;
          if (hours < dep.minRecoveryHours) {
            add("insufficient_recovery_hours", {
              before: predecessor.identity,
              minRecoveryHours: dep.minRecoveryHours,
              actualRecoveryHours: hours,
            });
          }
        }
      }
    }
    if (rules.orderedAfterOccurrenceId) {
      const predecessor = byId.get(rules.orderedAfterOccurrenceId);
      if (!predecessor) {
        add("missing_predecessor", { before: rules.orderedAfterOccurrenceId });
      } else {
        const gap = (civilMs(date) - civilMs(predecessor.plannedLocalDate)) / 86400000;
        if (gap < (rules.minSeparationDays ?? 0)) {
          add("ordering_or_spacing_violation", {
            before: predecessor.identity,
            minSeparationDays: rules.minSeparationDays ?? 0,
          });
        }
        if (rules.maxSeparationDays != null && gap > rules.maxSeparationDays) {
          add("max_separation_exceeded", {
            before: predecessor.identity,
            maxSeparationDays: rules.maxSeparationDays,
          });
        }
        // Dates alone do not establish elapsed recovery hours across DST.
        if (rules.minRecoveryHours != null) {
          const before = predecessor.endInstant,
            after = o.startInstant;
          const validInstant = (v) =>
            typeof v === "string" &&
            /(?:Z|[+-]\d{2}:\d{2})$/.test(v) &&
            Number.isFinite(Date.parse(v));
          if (!validInstant(before) || !validInstant(after)) {
            add(
              "recovery_hours_unverified",
              { before: predecessor.identity, minRecoveryHours: rules.minRecoveryHours },
              "unknown",
            );
          } else {
            const gapHours = (Date.parse(after) - Date.parse(before)) / 3600000;
            if (gapHours < rules.minRecoveryHours) {
              add("insufficient_recovery_hours", {
                before: predecessor.identity,
                minRecoveryHours: rules.minRecoveryHours,
                actualRecoveryHours: gapHours,
              });
            }
          }
        }
      }
    } else if (rules.minRecoveryHours != null) {
      add("recovery_hours_unverified", { minRecoveryHours: rules.minRecoveryHours }, "unknown");
    }
    if (emit) for (const p of problems) report(p.code, o, p.detail, p.severity);
    return problems;
  };
  // Explicit predecessor graph must be acyclic; otherwise even a placement
  // within every individual date window cannot satisfy the programming order.
  const incoming = new Map();
  for (const o of occurrences) {
    const rules = validatePlacementConstraints(byOccurrence[o.identity] ?? byTrack[o.trackKey]);
    const refs = [...(rules.dependencies ?? []).map((d) => d.beforeContributionIdentity)];
    if (rules.orderedAfterOccurrenceId) refs.push(rules.orderedAfterOccurrenceId);
    incoming.set(
      o.identity,
      refs.filter((ref) => byId.has(ref)),
    );
  }
  const active = new Set(),
    completed = new Set(),
    cyclic = new Set();
  const visit = (id, stack = []) => {
    if (active.has(id)) {
      for (const member of stack.slice(stack.indexOf(id))) cyclic.add(member);
      return;
    }
    if (completed.has(id)) return;
    active.add(id);
    for (const predecessor of incoming.get(id) ?? []) visit(predecessor, [...stack, id]);
    active.delete(id);
    completed.add(id);
  };
  for (const id of byId.keys()) visit(id);
  for (const identity of cyclic) {
    report("dependency_cycle", byId.get(identity), {}, "hard");
  }
  for (const o of occurrences) {
    const rules = validatePlacementConstraints(byOccurrence[o.identity] ?? byTrack[o.trackKey]);
    check(o, o.plannedLocalDate, rules);
    if (o.schedulingPolicy !== "hybrid") continue;
    if (!rules.hybridWindow) {
      report("hybrid_window_missing", o);
      continue;
    }
    const { earliestOffsetDays, latestOffsetDays } = rules.hybridWindow;
    const choices = [];
    for (let i = earliestOffsetDays; i <= latestOffsetDays; i++) {
      const date = offset(o.originalLocalDate, i);
      // Exclude unknowns, hard constraints and warnings from "eligible".
      // Warnings can be reviewed separately; #127 owns overrides.
      if (check(o, date, rules, false).length === 0) choices.push(date);
    }
    alternatives[o.identity] = choices;
    if (!choices.length) report("no_eligible_hybrid_date", o);
  }
  const sort = (a, b) =>
    a.occurrenceId.localeCompare(b.occurrenceId) ||
    a.code.localeCompare(b.code) ||
    a.date.localeCompare(b.date);
  conflicts.sort(sort);
  warnings.sort(sort);
  unknown.sort(sort);
  return { conflicts, warnings, unknown, alternatives };
};
module.exports = { validatePlacementConstraints, evaluateScheduleConstraints };
