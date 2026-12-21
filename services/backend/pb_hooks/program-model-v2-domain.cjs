/* oxlint-disable import/no-commonjs */
// PMV2 logical model validation. This module is intentionally platform-neutral:
// backend write endpoints and migration dry-runs must invoke it before persistence.
const { validatePlacementConstraints } = require("./program-model-v2-constraints.cjs");
const { validatePrescriptionRules } = require("./program-model-v2-attribution.cjs");
const { validateRelativeDayBindings } = require("./program-model-v2-relative-day.cjs");
const fail = (message) => {
  throw new Error("Invalid PMV2 graph: " + message);
};
const check = (condition, message) => {
  if (!condition) fail(message);
};
const array = (value, name) => {
  check(Array.isArray(value), name + " must be an array");
  return value;
};
const natural = (value) => Number.isSafeInteger(value) && value > 0;
const nonnegative = (value) => Number.isSafeInteger(value) && value >= 0;
const key = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(value);
const date = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const stamp = new Date(Date.UTC(y, m - 1, d));
  return stamp.getUTCFullYear() === y && stamp.getUTCMonth() + 1 === m && stamp.getUTCDate() === d;
};
const KIND_ORDER = { macro: 0, meso: 1, micro: 2 };
const POLICY = new Set(["fixed", "sequential", "hybrid"]);
const BOUNDARY = new Set(["fixed", "elastic", "bounded_elastic"]);
const BASIS = new Set(["cycle_relative", "calendar_relative", "absolute_date"]);
const object = (value, name) => {
  check(value && typeof value === "object" && !Array.isArray(value), name + " must be an object");
  return value;
};
const localTime = (value) =>
  typeof value === "string" && /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(value);

const unique = (values, name) => {
  const set = new Set();
  for (const v of values) {
    check(!set.has(v), name + " duplicates " + v);
    set.add(v);
  }
};
const validJson = (value, name) => {
  const stack = [value];
  while (stack.length) {
    const item = stack.pop();
    check(item !== undefined && typeof item !== "function", name + " contains unsupported value");
    if (item && typeof item === "object") {
      check(!Array.isArray(item) || item.length <= 10000, name + " is too large");
      for (const [k, v] of Object.entries(item)) {
        check(
          k !== "__proto__" && k !== "constructor" && k !== "prototype",
          name + " contains forbidden key",
        );
        check(
          k !== "script" && k !== "expression" && k !== "eval",
          name + " cannot contain scripting",
        );
        stack.push(v);
      }
    }
  }
  check(JSON.stringify(value).length <= 1024 * 1024, name + " is too large");
};
const optionalRange = (track) => {
  const range = track.range ?? { mode: "inherit" };
  check(range && ["inherit", "explicit"].includes(range.mode), "track range mode is invalid");
  if (range.mode === "inherit") {
    check(
      range.startLocalDate === undefined && range.endLocalDate === undefined,
      "inherited dates cannot override parent",
    );
  } else {
    check(date(range.startLocalDate), "explicit range must have a valid start");
    check(range.endLocalDate === undefined || date(range.endLocalDate), "invalid end date");
    check(
      range.endLocalDate === undefined || range.startLocalDate <= range.endLocalDate,
      "end before start",
    );
  }
  return range;
};

const validateModelGraph = (model) => {
  check(model && typeof model === "object" && !Array.isArray(model), "root must be an object");
  check(model.modelVersion === 2, "modelVersion must be 2");
  check(key(model.programKey), "programKey is required");
  const cycles = array(model.cycles ?? [], "cycles");
  const days = array(model.relativeDays ?? [], "relativeDays");
  const instances = array(model.instances ?? [], "instances");
  const tracks = array(model.tracks ?? [], "tracks");
  const contributions = array(model.contributions ?? [], "contributions");
  unique(
    cycles.map((c) => c.key),
    "cycle key",
  );
  unique(
    tracks.map((t) => t.key),
    "track key",
  );
  unique(
    instances.map((i) => i.key),
    "instance key",
  );
  const byCycle = new Map(cycles.map((c) => [c.key, c]));
  const byInstance = new Map(instances.map((i) => [i.key, i]));
  const byTrack = new Map(tracks.map((t) => [t.key, t]));

  for (const cycle of cycles) {
    check(key(cycle.key), "invalid cycle key");
    check(Object.hasOwn(KIND_ORDER, cycle.kind), "invalid cycle kind " + cycle.key);
    check(natural(cycle.durationDays), "cycle duration must be positive integer");
    check(nonnegative(cycle.startOffsetDays ?? 0), "invalid startOffsetDays");
    check(BOUNDARY.has(cycle.boundaryPolicy ?? "fixed"), "invalid boundary policy");
    check(POLICY.has(cycle.schedulingPolicy ?? "fixed"), "invalid cycle scheduling policy");
    check(natural(cycle.revision ?? 1), "invalid cycle revision");
    if (cycle.parentKey != null) {
      const parent = byCycle.get(cycle.parentKey);
      check(parent && parent !== cycle, "cycle parent missing or self");
      check(
        KIND_ORDER[cycle.kind] === KIND_ORDER[parent.kind] + 1,
        "cycle nesting must be macro > meso > micro",
      );
      check(
        (cycle.startOffsetDays ?? 0) + cycle.durationDays <= parent.durationDays,
        "child cycle exceeds parent",
      );
    }
    validJson(array(cycle.objectives ?? [], "cycle objectives"), "cycle objectives");
    const boundaryOptions = object(cycle.boundaryOptions ?? {}, "cycle boundary options");
    if (cycle.boundaryPolicy === "bounded_elastic") {
      check(
        natural(boundaryOptions.minDurationDays) &&
          natural(boundaryOptions.maxDurationDays) &&
          boundaryOptions.minDurationDays <= boundaryOptions.maxDurationDays,
        "bounded elastic cycle requires valid minimum and maximum duration",
      );
      check(
        cycle.durationDays >= boundaryOptions.minDurationDays &&
          cycle.durationDays <= boundaryOptions.maxDurationDays,
        "cycle duration outside bounded elastic limits",
      );
    }
    validJson(boundaryOptions, "cycle boundary options");
  }

  unique(
    days.map((d) => d.cycleKey + ":" + d.dayIndex),
    "relative day",
  );
  for (const day of days) {
    const cycle = byCycle.get(day.cycleKey);
    check(cycle, "day references missing cycle");
    check(natural(day.dayIndex) && day.dayIndex <= cycle.durationDays, "relative day out of range");
    check(["training", "rest", "mixed"].includes(day.kind), "invalid relative day kind");
    check(!day.protectedRest || day.kind === "rest", "protected rest must use rest kind");
    const prescriptions = array(day.prescriptions ?? [], "day prescriptions");
    unique(
      prescriptions.map((p) => p.key),
      "prescription key within day",
    );
    for (const p of prescriptions) {
      check(key(p.key), "invalid prescription key");
      check(["workout", "rest", "recovery"].includes(p.type), "invalid prescription type");
      if (day.protectedRest)
        check(p.type !== "workout", "training cannot be scheduled on protected rest");
      validJson(p, "day prescription");
    }
    if (day.recoveryAssignment != null) {
      check(day.kind !== "training", "recovery assignment requires rest or mixed day");
      const recovery = object(day.recoveryAssignment, "recovery assignment");
      check(
        ["reusable", "one_off"].includes(recovery.kind),
        "unsupported recovery assignment kind",
      );
      if (recovery.preferredWindow != null) {
        const window = object(recovery.preferredWindow, "recovery preferred window");
        check(
          localTime(window.startLocalTime) && localTime(window.endLocalTime),
          "invalid recovery preferred window times",
        );
        check(window.startLocalTime < window.endLocalTime, "recovery window end must follow start");
        check(
          ["soft", "hard"].includes(window.constraintLevel ?? "soft"),
          "invalid recovery window constraint level",
        );
      }
      validJson(recovery, "recovery assignment");
    }
  }

  for (const instance of instances) {
    check(key(instance.key), "invalid cycle instance key");
    check(byCycle.has(instance.cycleKey), "instance references missing cycle");
    check(natural(instance.ordinal), "invalid instance ordinal");
    check(natural(instance.startRelativeDay), "invalid instance start");
    check(
      natural(instance.endRelativeDayExclusive) &&
        instance.endRelativeDayExclusive - instance.startRelativeDay ===
          byCycle.get(instance.cycleKey).durationDays,
      "instance interval must match definition duration",
    );
    if (instance.parentKey != null) {
      const parent = byInstance.get(instance.parentKey);
      check(parent && parent !== instance, "instance parent missing");
      check(
        parent.startRelativeDay <= instance.startRelativeDay &&
          instance.endRelativeDayExclusive <= parent.endRelativeDayExclusive,
        "instance outside parent",
      );
      check(
        byCycle.get(instance.cycleKey).parentKey === parent.cycleKey,
        "instance hierarchy mismatch",
      );
    }
  }
  unique(
    instances.map((i) => i.cycleKey + ":" + i.ordinal),
    "cycle instance ordinal",
  );

  for (const track of tracks) {
    check(key(track.key), "invalid track key");
    check(BASIS.has(track.temporalBasis), "invalid track basis");
    if (track.scopeCycleKey != null)
      check(byCycle.has(track.scopeCycleKey), "missing track scope cycle");
    if (track.temporalBasis === "cycle_relative") {
      check(track.scopeCycleKey != null, "cycle-relative track must identify a scope cycle");
      const recurrence = track.recurrence;
      check(recurrence?.kind === "each_cycle_instance", "invalid cycle-relative recurrence");
      const d = array(recurrence.dayIndices, "cycle-relative day indices");
      unique(d, "recurrence days");
      check(
        (d.length > 0 ||
          (/^track-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(track.key) &&
            Array.isArray(track.prescriptionRules) &&
            track.prescriptionRules.length === 0)) &&
          d.every((x) => natural(x) && x <= byCycle.get(track.scopeCycleKey).durationDays),
        "cycle-relative recurrence out of range",
      );
    } else if (track.temporalBasis === "calendar_relative") {
      check(
        track.recurrence?.kind === "weekly",
        "calendar-relative track must have weekly recurrence",
      );
      const d = array(track.recurrence.weekdays, "weekdays");
      unique(d, "weekdays");
      check(d.length > 0 && d.every((x) => natural(x) && x <= 7), "invalid weekdays");
    } else {
      check(track.recurrence?.kind === "dates", "absolute track must list dates");
      const d = array(track.recurrence.dates, "absolute dates");
      unique(d, "absolute dates");
      check(d.length > 0 && d.every(date), "invalid absolute dates");
    }
    optionalRange(track);
    check(POLICY.has(track.schedulingPolicy ?? "fixed"), "invalid scheduling policy");
    check(nonnegative(track.priority ?? 0), "invalid track priority");
    try {
      validatePlacementConstraints(track.constraints);
    } catch (error) {
      fail(error.message);
    }
    try {
      validatePrescriptionRules(track);
    } catch (error) {
      fail(error.message);
    }
    validJson(array(track.prescriptionRules ?? [], "track rules"), "track rules");
    validJson(object(track.compositionRule ?? {}, "composition rule"), "composition rule");
    validJson(array(track.exceptions ?? [], "track exceptions"), "track exceptions");
  }

  unique(
    contributions.map((c) => c.trackKey + ":" + c.ruleKey + ":" + c.ordinal),
    "contribution source iteration",
  );
  for (const contribution of contributions) {
    check(byTrack.has(contribution.trackKey), "contribution references missing track");
    check(
      key(contribution.ruleKey) && natural(contribution.ordinal),
      "invalid contribution identity",
    );
    check(natural(contribution.prescriptionVersion), "invalid snapshot version");
    if (contribution.cycleInstanceKey != null) {
      check(byInstance.has(contribution.cycleInstanceKey), "missing contribution cycle instance");
    }
    if (contribution.relativeDayIndex != null) {
      const scope = byCycle.get(byTrack.get(contribution.trackKey).scopeCycleKey);
      check(
        scope &&
          natural(contribution.relativeDayIndex) &&
          contribution.relativeDayIndex <= scope.durationDays,
        "invalid contribution relative day",
      );
    }
    for (const name of ["originalLocalDate", "plannedLocalDate"]) {
      if (contribution[name] != null) check(date(contribution[name]), "invalid " + name);
    }
    validJson(
      object(contribution.prescriptionSnapshot, "prescription snapshot"),
      "prescription snapshot",
    );
  }
  try {
    validateRelativeDayBindings(model);
  } catch (error) {
    fail(error.message);
  }
  return true;
};
// Stable request fingerprints must be independent of JSON object key insertion order.
// Keep semantics consistent with the V1 schedule revision canonical serializer.
const canonical = (value) => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical(value[k])]),
    );
  }
  return value;
};
const serialize = (value) => JSON.stringify(canonical(value));
module.exports = { validateModelGraph, serialize };
