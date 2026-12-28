/* oxlint-disable import/no-commonjs */
const { isRest } = require("./training-prescription.cjs");

const componentCategory = (c) =>
  c.classification === "aerobic" &&
  (["cycling_4x4", "walking_intervals", "run_walk"].includes(c.samplingProtocol?.kind) ||
    c.targets?.work_seconds != null ||
    (c.targets?.segments ?? []).some((s) => s.type === "recovery"))
    ? "aerobic intervals"
    : c.classification || "unclassified component";

const counts = () => ({
  scheduled: 0,
  due: 0,
  notDue: 0,
  completedAsPrescribed: 0,
  modified: 0,
  skipped: 0,
  unresolved: 0,
  unknown: 0,
});
const statusKeys = {
  completed_as_prescribed: "completedAsPrescribed",
  modified: "modified",
  skipped: "skipped",
  unresolved: "unresolved",
  unknown: "unknown",
};
const summarize = (c) => {
  const resolved = c.completedAsPrescribed + c.modified + c.skipped;
  const declared = resolved + c.unresolved;
  return {
    ...c,
    resolved,
    declared,
    participation: resolved ? (c.completedAsPrescribed + c.modified) / resolved : null,
    adherence: resolved ? c.completedAsPrescribed / resolved : null,
    statusCoverage: c.due ? declared / c.due : null,
  };
};

// Score only explicit lifecycle declarations against each required immutable
// snapshot component. Session state defines eligibility, never component status.
const componentAdherence = (sessions) => {
  const total = counts();
  const groups = new Map();
  const sources = [];
  const seenSessions = new Set();
  for (const session of sessions) {
    if (seenSessions.has(session.id)) continue;
    seenSessions.add(session.id);
    if (isRest(session) || session.prescription?.optional) continue;
    const due =
      ["completed", "skipped"].includes(session.status) ||
      (session.status === "planned" && !!session.today && session.scheduledDate < session.today);
    const outcomes = new Map(
      (session.status === "completed" ? (session.componentExecutions ?? []) : []).map((entry) => [
        entry.componentKey,
        entry.status,
      ]),
    );
    const components = [];
    const seenKeys = new Set();
    for (const [position, component] of (session.prescription?.components ?? []).entries()) {
      if (component.optional) continue;
      // Repeated routine rounds have distinct snapshot keys. Historical
      // keyless components retain their individual position, but are unknown.
      const key = typeof component.key === "string" && component.key ? component.key : null;
      if (key && seenKeys.has(key)) continue;
      if (key) seenKeys.add(key);
      const name = componentCategory(component);
      if (!groups.has(name)) groups.set(name, counts());
      const group = groups.get(name);
      const declared = key && outcomes.get(key);
      const status = declared && Object.hasOwn(statusKeys, declared) ? declared : "unknown";
      for (const bucket of [total, group]) {
        bucket.scheduled++;
        if (!due) bucket.notDue++;
        else {
          bucket.due++;
          bucket[statusKeys[status]]++;
        }
      }
      if (due)
        components.push({
          componentKey: key,
          position,
          name: component.name || "Component " + (position + 1),
          category: name,
          status,
        });
    }
    if (components.length)
      sources.push({
        sessionId: session.id,
        date: session.scheduledDate,
        title: session.prescription.title || "Workout",
        components,
      });
  }
  return {
    ...summarize(total),
    groups: [...groups].map(([name, group]) => ({ name, ...summarize(group) })),
    sources,
  };
};
module.exports = { componentAdherence, componentCategory };
