/* oxlint-disable import/no-commonjs */
const { validateModelGraph, serialize } = require("./program-model-v2-domain.cjs");
const { resolveEffectivePolicy } = require("./program-model-v2-policy.cjs");
const { evaluateScheduleConstraints } = require("./program-model-v2-constraints.cjs");
const { attributeOccurrences } = require("./program-model-v2-attribution.cjs");
const { reconcileRelativeDays } = require("./program-model-v2-relative-day.cjs");

// Civil-day arithmetic deliberately uses UTC dates, not elapsed local hours.
// The athlete's IANA timezone belongs to the schedule and time-of-day resolver.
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
const addCivilDays = (date, count) => {
  if (!Number.isSafeInteger(count)) throw new Error("Invalid civil day offset");
  return new Date(civilMs(date) + count * 86400000).toISOString().slice(0, 10);
};
const daysBetween = (start, end) => (civilMs(end) - civilMs(start)) / 86400000;
const weekday = (date) => ((new Date(civilMs(date)).getUTCDay() + 6) % 7) + 1;
const minDate = (a, b) => (a < b ? a : b);
const maxDate = (a, b) => (a > b ? a : b);

const projectSchedule = ({ program, model, throughLocalDate }) => {
  validateModelGraph(model);
  if (!program || typeof program !== "object" || program.key !== model.programKey) {
    throw new Error("Program key does not match V2 model");
  }
  const start = program.startLocalDate;
  civilMs(start);
  const end = throughLocalDate ?? program.endLocalDate;
  civilMs(end);
  if (end < start) throw new Error("Projection ends before program starts");
  if (program.endLocalDate && end > program.endLocalDate) {
    throw new Error("Projection horizon exceeds the explicit program end");
  }
  const timezone = program.timezone ?? model.timezone;
  if (typeof timezone !== "string" || !timezone.trim()) {
    throw new Error("IANA timezone is required");
  }
  const cycles = new Map((model.cycles ?? []).map((c) => [c.key, c]));
  const instances = (model.instances ?? [])
    .slice()
    .sort((a, b) => a.startRelativeDay - b.startRelativeDay || a.key.localeCompare(b.key));
  const windowsFor = (scopeKey) => {
    if (!scopeKey) return [{ start, end, instance: null }];
    return instances
      .filter((i) => i.cycleKey === scopeKey)
      .map((i) => ({
        start: addCivilDays(start, i.startRelativeDay - 1),
        end: addCivilDays(start, i.endRelativeDayExclusive - 2),
        instance: i,
      }))
      .filter((w) => w.start <= end && w.end >= start);
  };

  const occurrences = [];
  const conflicts = [];
  for (const track of (model.tracks ?? [])
    .slice()
    .sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0) || a.key.localeCompare(b.key))) {
    const cycle = track.scopeCycleKey ? cycles.get(track.scopeCycleKey) : null;
    const resolved = resolveEffectivePolicy({ program, cycles: model.cycles ?? [], track });
    const policy = resolved.policy;
    const windows = windowsFor(track.scopeCycleKey);
    if (track.scopeCycleKey && !windows.length) {
      conflicts.push({ code: "missing_scope_instance", trackKey: track.key });
      continue;
    }
    const range = track.range ?? { mode: "inherit" };
    if (range.mode === "explicit") {
      if (
        range.startLocalDate < start ||
        (program.endLocalDate && (range.endLocalDate ?? end) > program.endLocalDate)
      ) {
        conflicts.push({ code: "range_outside_program", trackKey: track.key });
        continue;
      }
    }
    const first = range.mode === "explicit" ? range.startLocalDate : start;
    const last = range.mode === "explicit" ? (range.endLocalDate ?? end) : end;
    const omitted = new Set(
      (track.exceptions ?? [])
        .filter((x) => x?.kind === "omit" && typeof x.date === "string")
        .map((x) => x.date),
    );
    const seen = new Set();
    const emit = (date, sourceRuleKey, instance, dayIndex) => {
      if (date < first || date > last || date < start || date > end || omitted.has(date)) return;
      const identity =
        track.key +
        ":" +
        (instance?.key ?? "calendar") +
        ":" +
        sourceRuleKey +
        ":" +
        (instance ? instance.ordinal : date);
      if (seen.has(identity)) return;
      seen.add(identity);
      const recurrenceOrdinal =
        instance?.ordinal ??
        (track.temporalBasis === "calendar_relative"
          ? Math.floor(daysBetween(start, date) / 7) + 1
          : track.recurrence.dates.slice().sort().indexOf(date) + 1);
      occurrences.push({
        identity,
        trackKey: track.key,
        sourceRuleKey,
        recurrenceOrdinal,
        cycleInstanceKey: instance?.key ?? null,
        relativeDayIndex: dayIndex ?? null,
        originalLocalDate: date,
        plannedLocalDate: date,
        timezone,
        schedulingPolicy: policy,
        policySource: resolved.source,
        temporalBasis: track.temporalBasis,
        activeRange: { start: first, end: last },
        ...(instance
          ? {
              cycleRange: {
                start: addCivilDays(start, instance.startRelativeDay - 1),
                end: addCivilDays(start, instance.endRelativeDayExclusive - 2),
              },
            }
          : {}),
        status: "proposed",
      });
    };

    if (track.temporalBasis === "cycle_relative") {
      for (const w of windows) {
        const i = w.instance;
        for (const dayIndex of track.recurrence.dayIndices) {
          const date = addCivilDays(start, i.startRelativeDay + dayIndex - 2);
          emit(date, "day:" + dayIndex, i, dayIndex);
        }
      }
    } else if (track.temporalBasis === "calendar_relative") {
      for (const w of windows) {
        let date = maxDate(first, maxDate(start, w.start));
        const finish = minDate(last, minDate(end, w.end));
        for (; date <= finish; date = addCivilDays(date, 1)) {
          const d = weekday(date);
          if (track.recurrence.weekdays.includes(d)) {
            emit(date, "weekday:" + d, null, null);
          }
        }
      }
    } else {
      for (const date of track.recurrence.dates.slice().sort()) {
        if (windows.some((w) => date >= w.start && date <= w.end)) {
          emit(date, "date:" + date, null, null);
        }
      }
    }
  }
  occurrences.sort(
    (a, b) =>
      a.plannedLocalDate.localeCompare(b.plannedLocalDate) ||
      a.trackKey.localeCompare(b.trackKey) ||
      a.identity.localeCompare(b.identity),
  );
  const protectedDates = [];
  for (const day of model.relativeDays ?? []) {
    if (!day.protectedRest) continue;
    for (const instance of instances) {
      if (instance.cycleKey === day.cycleKey) {
        const date = addCivilDays(start, instance.startRelativeDay + day.dayIndex - 2);
        if (date >= start && date <= end) protectedDates.push(date);
      }
    }
  }
  const diagnostics = evaluateScheduleConstraints({
    occurrences,
    protectedDates,
    range: { start, end },
    byTrack: Object.fromEntries((model.tracks ?? []).map((t) => [t.key, t.constraints])),
  });
  const attribution = attributeOccurrences({ model, occurrences, range: { start, end } });
  const byOccurrence = Object.fromEntries(
    attribution.contributions.map((c) => [
      c.identity,
      { ...c.constraints, dependencies: c.dependencies },
    ]),
  );
  const projectedByIdentity = new Map(occurrences.map((o) => [o.identity, o]));
  const projectedContributions = attribution.contributions.map((c) => {
    const parent = projectedByIdentity.get(c.occurrenceId);
    return {
      ...c,
      originalLocalDate: parent.originalLocalDate,
      plannedLocalDate: parent.plannedLocalDate,
      timezone: parent.timezone,
      schedulingPolicy: c.schedulingPolicy,
      activeRange: parent.activeRange,
      cycleRange: parent.cycleRange,
    };
  });
  const relativeDayReconciliation = reconcileRelativeDays({
    model,
    contributions: projectedContributions,
    programStartLocalDate: start,
    range: { start, end },
  });
  const prescriptionDiagnostics = evaluateScheduleConstraints({
    occurrences: projectedContributions,
    byOccurrence,
    protectedDates,
    range: { start, end },
  });
  conflicts.push(
    ...diagnostics.conflicts,
    ...attribution.conflicts,
    ...relativeDayReconciliation.conflicts,
    ...prescriptionDiagnostics.conflicts,
  );
  conflicts.sort((a, b) => serialize(a).localeCompare(serialize(b)));
  const warnings = [...diagnostics.warnings, ...prescriptionDiagnostics.warnings];
  const unknown = [
    ...diagnostics.unknown,
    ...attribution.unknown,
    ...prescriptionDiagnostics.unknown,
  ];
  const alternatives = { ...diagnostics.alternatives, ...prescriptionDiagnostics.alternatives };
  const revisionInput = serialize({
    programKey: program.key,
    timezone,
    throughLocalDate: end,
    occurrences,
    prescriptionContributions: projectedContributions,
    relativeDayBindings: relativeDayReconciliation.bindings,
    conflicts,
    warnings,
    unknown,
    alternatives,
  });
  // No writes or implicit shifting, even for sequential/hybrid. #127 owns
  // rescheduling proposals; #135 owns contribution host selection.
  return {
    timezone,
    range: { start, end },
    occurrences,
    prescriptionContributions: projectedContributions,
    relativeDayBindings: relativeDayReconciliation.bindings,
    conflicts,
    warnings,
    unknown,
    alternatives,
    revisionInput,
  };
};
module.exports = { projectSchedule, addCivilDays, daysBetween, weekday };
