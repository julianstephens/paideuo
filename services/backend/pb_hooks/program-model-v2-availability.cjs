/* oxlint-disable import/no-commonjs */
// Deterministic, read-only availability resolution. Availability is not a
// recurrence or a publication authority. All dates are athlete-local civil dates.
const dateMs = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw Error("Invalid local date");
  const ms = Date.parse(value + "T00:00:00Z");
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== value)
    throw Error("Invalid local date");
  return ms;
};
const weekday = (date) => ((new Date(dateMs(date)).getUTCDay() + 6) % 7) + 1;
const minute = (value) => {
  if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value))
    throw Error("Invalid local wall-clock time");
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
};
const fields = (x, allowed) => {
  if (
    !x ||
    typeof x !== "object" ||
    Array.isArray(x) ||
    Object.keys(x).some((k) => !allowed.includes(k))
  )
    throw Error("Invalid availability object");
};
const validateWindow = (w) => {
  fields(w, ["key", "start", "end", "capacityMinutes", "equipment", "location", "hardness"]);
  if (
    typeof w.key !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(w.key) ||
    minute(w.end) <= minute(w.start)
  )
    throw Error("Invalid availability window");
  if (
    w.capacityMinutes !== undefined &&
    w.capacityMinutes !== null &&
    (!Number.isSafeInteger(w.capacityMinutes) ||
      w.capacityMinutes < 0 ||
      w.capacityMinutes > minute(w.end) - minute(w.start))
  )
    throw Error("Invalid window capacity");
  if (
    w.equipment !== undefined &&
    (!Array.isArray(w.equipment) ||
      !w.equipment.every((x) => typeof x === "string" && x.trim()) ||
      new Set(w.equipment).size !== w.equipment.length)
  )
    throw Error("Invalid equipment");
  if (w.location !== undefined && typeof w.location !== "string") throw Error("Invalid location");
  if (w.hardness !== undefined && !["hard", "soft"].includes(w.hardness))
    throw Error("Invalid availability hardness");
  return w;
};
const validateWindows = (windows) => {
  if (!Array.isArray(windows)) throw Error("Availability windows must be an array");
  const ids = new Set();
  for (const w of windows) {
    validateWindow(w);
    if (ids.has(w.key)) throw Error("Duplicate window key");
    ids.add(w.key);
  }
  // Overlapping windows cannot be summed as independent budgets until
  // allocation semantics explicitly model shared physical resources.
  for (let i = 0; i < windows.length; i++)
    for (let j = i + 1; j < windows.length; j++) {
      if (
        minute(windows[i].start) < minute(windows[j].end) &&
        minute(windows[j].start) < minute(windows[i].end)
      )
        throw Error("Overlapping availability windows require explicit resolution");
    }
  return windows;
};
const validateAvailability = (spec) => {
  fields(spec, ["timezone", "weekly", "exceptions", "effectiveStart", "effectiveEnd"]);
  if (typeof spec.timezone !== "string") throw Error("IANA timezone is required");
  // Goja may lack ECMA-402 Intl; named zones must also match the
  // authoritative anchor before they can be persisted.
  const pieces = spec.timezone.split("/");
  const nameValid =
    spec.timezone === "UTC" ||
    (pieces.length >= 2 &&
      /^[A-Za-z_]+$/.test(pieces[0]) &&
      pieces.slice(1).every((x) => /^[A-Za-z0-9_+-]+$/.test(x)));
  if (!nameValid) throw Error("Invalid IANA timezone");
  if (typeof Intl !== "undefined" && typeof Intl.DateTimeFormat === "function") {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: spec.timezone });
    } catch {
      throw Error("Invalid IANA timezone");
    }
  }
  if (spec.effectiveStart) dateMs(spec.effectiveStart);
  if (spec.effectiveEnd) dateMs(spec.effectiveEnd);
  if (spec.effectiveStart && spec.effectiveEnd && spec.effectiveStart > spec.effectiveEnd)
    throw Error("Invalid availability effective range");
  if (!Array.isArray(spec.weekly) || !Array.isArray(spec.exceptions))
    throw Error("Weekly rules and dated exceptions are required");
  const days = new Set(),
    dates = new Set();
  for (const rule of spec.weekly) {
    fields(rule, ["weekday", "windows"]);
    if (
      !Number.isInteger(rule.weekday) ||
      rule.weekday < 1 ||
      rule.weekday > 7 ||
      days.has(rule.weekday)
    )
      throw Error("Invalid or repeated weekday");
    days.add(rule.weekday);
    validateWindows(rule.windows);
  }
  for (const ex of spec.exceptions) {
    fields(ex, ["date", "kind", "windows"]);
    dateMs(ex.date);
    if (dates.has(ex.date) || !["closed", "replace"].includes(ex.kind))
      throw Error("Invalid or repeated dated exception");
    dates.add(ex.date);
    if (ex.kind === "replace") validateWindows(ex.windows);
    else if (ex.windows !== undefined) throw Error("Closed exception cannot provide windows");
  }
  return spec;
};
const resolveDay = (spec, date) => {
  validateAvailability(spec);
  dateMs(date);
  if (
    (spec.effectiveStart && date < spec.effectiveStart) ||
    (spec.effectiveEnd && date > spec.effectiveEnd)
  )
    return { date, status: "outside_effective_range", windows: [] };
  const ex = spec.exceptions.find((x) => x.date === date);
  if (ex)
    return {
      date,
      status: ex.kind === "closed" ? "closed" : "exception",
      windows: ex.kind === "closed" ? [] : ex.windows,
    };
  const rule = spec.weekly.find((x) => x.weekday === weekday(date));
  return { date, status: rule ? "recurring" : "unspecified", windows: rule?.windows ?? [] };
};
// An assignment is explicit: never infer that two co-dated contributions
// share a host or capacity pool. Missing duration/equipment is UNKNOWN.
const assessCapacity = (spec, date, assignments, protectedRest = false) => {
  const day = resolveDay(spec, date);
  if (!Array.isArray(assignments)) throw Error("Assignments must be an array");
  const conflicts = [],
    warnings = [],
    unknown = [],
    utilization = [];
  const report = (severity, code, details = {}) =>
    (severity === "soft" ? warnings : severity === "unknown" ? unknown : conflicts).push({
      date,
      code,
      severity,
      ...details,
    });
  if (!assignments.length) return { ...day, conflicts, warnings, unknown, utilization };
  if (protectedRest) report("hard", "protected_rest");
  if (day.status === "outside_effective_range" || day.status === "unspecified")
    report("unknown", "availability_unverified");
  else if (day.status === "closed" || day.windows.length === 0)
    report("hard", "availability_closed");
  const assigned = new Set();
  for (const a of assignments) {
    fields(a, ["identity", "windowKey", "durationMinutes", "equipment"]);
    if (typeof a.identity !== "string" || !a.identity || assigned.has(a.identity))
      throw Error("Invalid or duplicate assignment identity");
    assigned.add(a.identity);
    if (
      a.durationMinutes != null &&
      (!Number.isSafeInteger(a.durationMinutes) || a.durationMinutes < 0)
    )
      throw Error("Invalid duration");
    if (
      a.equipment != null &&
      (!Array.isArray(a.equipment) || !a.equipment.every((x) => typeof x === "string" && x.trim()))
    )
      throw Error("Invalid equipment request");
    if (!a.windowKey) {
      report("unknown", "window_assignment_unverified", { identity: a.identity });
      continue;
    }
    const window = day.windows.find((w) => w.key === a.windowKey);
    if (!window) {
      if (
        day.status !== "closed" &&
        day.status !== "unspecified" &&
        day.status !== "outside_effective_range"
      )
        report("hard", "window_not_available", { identity: a.identity, windowKey: a.windowKey });
      continue;
    }
    const severity = window.hardness ?? "hard";
    if (a.equipment == null || window.equipment == null)
      report("unknown", "equipment_unverified", { identity: a.identity, windowKey: window.key });
    else if (a.equipment.some((e) => !window.equipment.includes(e)))
      report(severity, "equipment_mismatch", { identity: a.identity, windowKey: window.key });
  }
  for (const window of day.windows) {
    const linked = assignments.filter((a) => a.windowKey === window.key);
    if (!linked.length) continue;
    if (linked.some((a) => a.durationMinutes == null) || window.capacityMinutes == null) {
      report("unknown", "capacity_unverified", { windowKey: window.key });
      continue;
    }
    const demand = linked.reduce((n, a) => n + a.durationMinutes, 0);
    utilization.push({
      windowKey: window.key,
      demandMinutes: demand,
      capacityMinutes: window.capacityMinutes,
    });
    if (demand > window.capacityMinutes)
      report(window.hardness ?? "hard", "capacity_exceeded", {
        windowKey: window.key,
        demandMinutes: demand,
        capacityMinutes: window.capacityMinutes,
      });
  }
  return { ...day, conflicts, warnings, unknown, utilization };
};
module.exports = { validateAvailability, resolveDay, assessCapacity };
