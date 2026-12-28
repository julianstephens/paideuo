/* oxlint-disable import/no-commonjs */
// Planning metadata belongs to the canonical structural graph. Its references
// pin immutable library content; actual execution remains independently sealed.
const { serialize } = require("./program-model-v2-domain.cjs");
const { fields, key, integer, text, strings, ref, array, reader } = require("./program-model-v2-planning-library.cjs");
const bad = (message) => { throw new BadRequestError(message); };
const same = (a, b) => serialize(a) === serialize(b);
const sections = ["trainingTracks", "trackPhaseBindings", "goalBindings", "dayPolicies", "placements", "prescriptionLinks"];
const unique = (items, identity) => new Set(items.map(identity)).size === items.length;
const dayKey = (d) => JSON.stringify([d.cycleKey, d.dayIndex]);
const assignmentKey = (d) => JSON.stringify([d.cycleKey, d.dayIndex, d.assignmentKey ?? d.relativePrescriptionKey]);
const ruleKey = (r) => JSON.stringify([r.trackKey, r.ruleKey ?? r.sourceRuleKey]);
const localTime = (v) => typeof v === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v);
const minutes = (v) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3));
const mode = (v) => ["fixed", "movable"].includes(v);
const data = (model) => Object.fromEntries(sections.map((s) => [s, model.planning?.[s] ?? []]));
const validate = (model) => {
  if (model.planning === undefined) return;
  if (!fields(model.planning, [], sections) || Object.values(model.planning).some((s) => !array(s, 10000)))
    bad("Invalid athlete planning graph.");
  const p = data(model);
  const cycles = new Map(model.cycles.map((c) => [c.key, c]));
  const tracks = new Map(model.tracks.map((t) => [t.key, t]));
  const days = new Map(model.relativeDays.map((d) => [dayKey(d), d]));
  const dayExists = (d) => cycles.get(d.cycleKey)?.kind === "micro" &&
    integer(d.dayIndex, 1, cycles.get(d.cycleKey).durationDays);
  const assignment = (d) => days.get(dayKey(d))?.prescriptions?.find((a) => a.key === d.assignmentKey && a.type === "workout");
  if (!p.trainingTracks.every((t) => fields(t, ["key", "name"], ["objective", "color", "defaultPriority"]) && key(t.key) &&
      text(t.name, 200) && (t.objective === undefined || text(t.objective)) &&
      (t.color === undefined || ["teal", "indigo", "amber", "violet", "green", "neutral"].includes(t.color)) &&
      (t.defaultPriority === undefined || ["required", "optional"].includes(t.defaultPriority))) || !unique(p.trainingTracks, (t) => t.key))
    bad("Invalid program training tracks.");
  if (!p.trackPhaseBindings.every((b) => fields(b, ["trainingTrackKey", "phaseKey", "trackKeys"]) &&
      p.trainingTracks.some((t) => t.key === b.trainingTrackKey) && cycles.get(b.phaseKey)?.kind === "meso" &&
      array(b.trackKeys, 2500) && b.trackKeys.length && unique(b.trackKeys, (k) => k) &&
      b.trackKeys.every((k) => tracks.has(k) && cycles.get(tracks.get(k).scopeCycleKey)?.parentKey === b.phaseKey)) ||
      !unique(p.trackPhaseBindings, (b) => JSON.stringify([b.trainingTrackKey, b.phaseKey])) ||
      !unique(p.trackPhaseBindings.flatMap((b) => b.trackKeys), (k) => k))
    bad("A local track must belong to at most one program track and its containing mesocycle.");
  if (!p.goalBindings.every((g) => fields(g, ["goal"], ["cycleKey"]) && ref(g.goal) &&
      (g.cycleKey === undefined || cycles.has(g.cycleKey))) ||
      !unique(p.goalBindings, (g) => JSON.stringify([g.goal.key, g.cycleKey ?? null])))
    bad("Invalid program goal binding.");
  const window = (w) => fields(w, ["key", "startLocalTime", "endLocalTime"], ["location", "equipment"]) &&
    key(w.key) && localTime(w.startLocalTime) && (localTime(w.endLocalTime) || w.endLocalTime === "24:00") &&
    w.startLocalTime < w.endLocalTime && (w.location === undefined || text(w.location, 200)) &&
    (w.equipment === undefined || strings(w.equipment));
  if (!p.dayPolicies.every((d) => fields(d, ["cycleKey", "dayIndex", "flexibility", "windows"],
      ["maxDurationMinutes", "recoveryProtocol"]) && dayExists(d) && mode(d.flexibility) && array(d.windows, 48) &&
      d.windows.every(window) && unique(d.windows, (w) => w.key) &&
      d.windows.every((w, i) => d.windows.every((x, j) => i === j || w.endLocalTime <= x.startLocalTime || x.endLocalTime <= w.startLocalTime)) &&
      (d.maxDurationMinutes === undefined || integer(d.maxDurationMinutes, 0, 1440)) &&
      (d.recoveryProtocol === undefined || (ref(d.recoveryProtocol) && ["rest", "mixed"].includes(days.get(dayKey(d))?.kind))) &&
      (days.get(dayKey(d))?.protectedRest !== true || d.flexibility === "fixed")) ||
      !unique(p.dayPolicies, dayKey)) bad("Invalid day policy or availability window.");
  const dayPolicies = new Map(p.dayPolicies.map((d) => [dayKey(d), d]));
  if (!p.placements.every((a) => fields(a, ["cycleKey", "dayIndex", "assignmentKey", "windowKey", "startLocalTime", "order", "durationMinutes", "flexibility"],
      ["location", "equipment", "minSpacingMinutes"]) && dayExists(a) && assignment(a) &&
      days.get(dayKey(a))?.kind !== "rest" && dayPolicies.get(dayKey(a))?.windows.some((w) => w.key === a.windowKey) &&
      localTime(a.startLocalTime) && integer(a.order, 1, 1000) && integer(a.durationMinutes, 1, 1440) &&
      mode(a.flexibility) && (a.location === undefined || text(a.location, 200)) &&
      (a.equipment === undefined || strings(a.equipment)) && (a.minSpacingMinutes === undefined || integer(a.minSpacingMinutes, 0, 1440))) ||
      !unique(p.placements, assignmentKey) || !unique(p.placements, (a) => JSON.stringify([dayKey(a), a.order])))
    bad("Invalid session placement; placements must reference a distinct training-day assignment and availability window.");
  const validLink = (r) => {
    if (fields(r, ["trackKey", "ruleKey", "prescription"]) && ref(r.prescription))
      return !!tracks.get(r.trackKey)?.prescriptionRules?.some((rule) => rule.key === r.ruleKey);
    return fields(r, ["cycleKey", "dayIndex", "assignmentKey", "prescription"]) && ref(r.prescription) &&
      !!assignment(r) && !assignment(r).binding;
  };
  if (!p.prescriptionLinks.every(validLink) ||
      !unique(p.prescriptionLinks, (r) => r.trackKey === undefined ? assignmentKey(r) : ruleKey(r)))
    bad("A reusable prescription link must reference one existing rule or unassigned session.");
};
const assertReferences = (db, owner, model) => {
  if (model.planning === undefined) return;
  validate(model);
  const p = data(model), resolve = reader(db, owner);
  for (const g of p.goalBindings) resolve("trainingGoal", g.goal);
  for (const d of p.dayPolicies) if (d.recoveryProtocol) resolve("recoveryProtocol", d.recoveryProtocol);
  for (const r of p.prescriptionLinks) {
    const snapshot = r.trackKey === undefined
      ? model.relativeDays.find((d) => dayKey(d) === dayKey(r)).prescriptions.find((a) => a.key === r.assignmentKey).prescription
      : model.tracks.find((t) => t.key === r.trackKey).prescriptionRules.find((rule) => rule.key === r.ruleKey).snapshot;
    const { trainingPeriod: _trainingPeriod, ...content } = snapshot;
    if (!same(content, resolve("sessionPrescription", r.prescription).prescription))
      bad("The assignment snapshot differs from its pinned reusable session prescription.");
  }
};
// Placement is checked against projected *active* rule variants, rather than
// assuming every repeated day has the same sessions. Drafts may be incomplete.
const assess = (model, projection) => {
  const p = data(model), blockers = [];
  if (!model.planning) return blockers;
  const policies = new Map(p.dayPolicies.map((d) => [dayKey(d), d]));
  const placements = new Map(p.placements.map((a) => [assignmentKey(a), a]));
  const contributions = new Map(projection.prescriptionContributions.map((c) => [c.identity, c]));
  const byInstanceDay = new Map();
  const block = (code, message) => blockers.push({ code, message });
  for (const b of projection.relativeDayBindings) {
    const policy = policies.get(dayKey(b)), placement = placements.get(assignmentKey(b));
    if (!policy) continue;
    if (!placement) {
      block("missing_session_placement", "Specify a placement for " + b.relativePrescriptionKey + " on " + b.date + ".");
      continue;
    }
    const w = policy.windows.find((w) => w.key === placement.windowKey);
    const start = minutes(placement.startLocalTime), end = start + placement.durationMinutes;
    const snapshot = contributions.get(b.contributionIdentity)?.prescriptionSnapshot;
    if (start < minutes(w.startLocalTime) || end > minutes(w.endLocalTime) || end > 1440)
      block("placement_outside_availability", "Session does not fit its availability window on " + b.date + ".");
    if (snapshot?.trainingPeriod && snapshot.trainingPeriod !== "midday" && snapshot.trainingPeriod !== (start < 720 ? "am" : "pm"))
      block("placement_period", "The legacy AM/PM label conflicts with the explicit placement on " + b.date + ".");
    if (snapshot && (snapshot.plannedDurationMax == null || placement.durationMinutes < snapshot.plannedDurationMax ||
        placement.durationMinutes < (snapshot.plannedDurationMin ?? 0)))
      block("placement_duration", "A bounded session duration must fit the reserved placement on " + b.date + ".");
    if ((placement.location !== undefined && placement.location !== w.location) ||
        (placement.equipment ?? []).some((e) => !(w.equipment ?? []).includes(e)))
      block("placement_resources", "Session location or equipment is unavailable on " + b.date + ".");
    const slot = JSON.stringify([b.instanceKey, b.dayIndex]);
    if (!byInstanceDay.has(slot)) byInstanceDay.set(slot, { policy, date: b.date, items: [] });
    byInstanceDay.get(slot).items.push({ ...placement, start, end });
  }
  for (const { policy, date, items } of byInstanceDay.values()) {
    items.sort((a, b) => a.start - b.start || a.order - b.order);
    if (items.reduce((sum, a) => sum + a.durationMinutes, 0) > (policy.maxDurationMinutes ?? 1440))
      block("day_capacity", "Planned sessions exceed the day capacity on " + date + ".");
    for (let i = 1; i < items.length; i++) {
      const prev = items[i - 1], next = items[i];
      if (prev.order >= next.order || next.start - prev.end < Math.max(prev.minSpacingMinutes ?? 0, next.minSpacingMinutes ?? 0))
        block("session_spacing", "Session order, spacing or overlap conflicts on " + date + ".");
    }
  }
  return blockers;
};
// Historical/protected-day comparison includes only applicable metadata, not
// a goal or track that is unrelated to this day.
const dayMetadata = (model, cycleKey, dayIndex) => {
  const p = data(model), d = { cycleKey, dayIndex };
  const day = model.relativeDays.find((a) => dayKey(a) === dayKey(d));
  const bindings = (day?.prescriptions ?? []).filter((a) => a.binding).map((a) => a.binding);
  const trackKeys = new Set(bindings.map((b) => b.trackKey));
  const ruleKeys = new Set(bindings.flatMap((b) => [b.ruleKey, ...(b.variants ?? []).map((v) => v.ruleKey)].map((r) => ruleKey({ trackKey: b.trackKey, ruleKey: r }))));
  const phaseBindings = p.trackPhaseBindings.filter((b) => b.trackKeys.some((k) => trackKeys.has(k)));
  return {
    policy: p.dayPolicies.find((a) => dayKey(a) === dayKey(d)) ?? null,
    placements: p.placements.filter((a) => dayKey(a) === dayKey(d)).sort((a, b) => a.order - b.order),
    links: p.prescriptionLinks.filter((r) => r.trackKey === undefined ? dayKey(r) === dayKey(d) : ruleKeys.has(ruleKey(r)))
      .sort((a, b) => serialize(a).localeCompare(serialize(b))),
    programTracks: p.trainingTracks.filter((t) => phaseBindings.some((b) => b.trainingTrackKey === t.key))
      .sort((a, b) => a.key.localeCompare(b.key)),
    trackPhaseBindings: phaseBindings.map((b) => ({ ...b, trackKeys: b.trackKeys.filter((k) => trackKeys.has(k)).sort() }))
      .sort((a, b) => serialize(a).localeCompare(serialize(b))),
  };
};
module.exports = { validate, assertReferences, assess, dayMetadata, assignmentKey, ruleKey, data };
