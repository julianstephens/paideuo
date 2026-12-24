/* oxlint-disable import/no-commonjs */
const dayMs = 86400000;
const normalize = (total, window) => {
  const days = window ? (Date.parse(window.end) - Date.parse(window.start)) / dayMs + 1 : null;
  const rate = (value) => (days > 0 && Number.isFinite(value) ? value / days : null);
  return {
    calendarDays: days,
    plannedMinutesPerDay: rate(total.compliance.plannedMinutes),
    actualMinutesPerDay: rate(total.compliance.actualMinutes),
    sessionLoadPerDay: rate(total.load),
  };
};
const reviewId = (cycleKey, window) =>
  "v2-cycle:" +
  $security.sha256(JSON.stringify([cycleKey, window?.start ?? null, window?.end ?? null]));

// The publication supplies the exact component-to-member mapping. Timer
// sections are already validated against the sealed prescription; never
// distribute session RPE or duration proportionally to a track.
const trackEvidence = (plan, workspace, sessions, { native = false } = {}) => {
  const items = new Map(plan.items.map((item) => ["v2-runtime:" + item.executionId, item]));
  const names = new Map(
    workspace.cycles.flatMap((c) => (c.assignments ?? []).map((a) => [a.trackKey, a.trackName])),
  );
  const tracks = new Map();
  let sessionActiveMs = null,
    attributedActiveMs = null,
    measuredSessions = 0,
    unknownSessions = 0;
  for (const session of sessions) {
    const item = items.get(session.id);
    if (!item) continue; // retained history has no inferred track
    const components = new Map(),
      routines = new Map();
    const results = new Set((session.componentResults ?? []).map((r) => r.componentKey));
    const trackSessions = new Set();
    let position = 0;
    for (const member of [...item.members].sort((a, b) => a.order - b.order)) {
      const key = member.trackKey;
      if (!tracks.has(key))
        tracks.set(key, {
          trackKey: key,
          name: names.get(key) ?? key,
          contributions: 0,
          contributionsInCompletedSessions: 0,
          recordedComponents: 0,
          timedActiveMs: null,
          sources: [],
        });
      const row = tracks.get(key);
      row.contributions++;
      if (session.status === "completed") row.contributionsInCompletedSessions++;
      if (!trackSessions.has(key)) {
        row.sources.push({ sessionId: session.id, date: session.scheduledDate });
        trackSessions.add(key);
      }
      for (const component of member.prescriptionSnapshot.components ?? []) {
        const componentKey = native ? "v2-component:" + position : component.key;
        position++;
        components.set(componentKey, row);
        if (session.status === "completed" && results.has(componentKey)) row.recordedComponents++;
        if (component.routine) {
          const id = native
            ? "v2-routine:" + member.order + ":" + component.routine.id
            : component.routine.id;
          routines.set(id, row);
        }
      }
    }
    if (session.status !== "completed") continue;
    const timing = session.completion?.timing;
    if (!Number.isSafeInteger(timing?.activeDurationMs) || timing.activeDurationMs < 0) {
      unknownSessions++;
      continue;
    }
    measuredSessions++;
    sessionActiveMs = (sessionActiveMs ?? 0) + timing.activeDurationMs;
    // Only explicit, non-overlapping active intervals count. Absence of an
    // active duration (e.g. a paused timer with only wall time) stays unknown.
    const sections = timing.sections ?? [];
    const allocations = [];
    let end = timing.startedAt;
    let sum = 0;
    let valid = true;
    for (const section of sections) {
      const row =
        section.target?.kind === "component"
          ? components.get(section.target.key)
          : section.target?.kind === "routine"
            ? routines.get(section.target.id)
            : null;
      if (
        !row ||
        !Number.isSafeInteger(section.startedAt) ||
        !Number.isSafeInteger(section.stoppedAt) ||
        section.startedAt < end ||
        section.stoppedAt < section.startedAt ||
        section.stoppedAt > timing.stoppedAt
      ) {
        valid = false;
        break;
      }
      end = section.stoppedAt;
      if (section.activeDurationMs == null) continue;
      if (
        !Number.isSafeInteger(section.activeDurationMs) ||
        section.activeDurationMs < 0 ||
        section.activeDurationMs > section.stoppedAt - section.startedAt
      ) {
        valid = false;
        break;
      }
      sum += section.activeDurationMs;
      allocations.push([row, section.activeDurationMs]);
    }
    if (!valid || sum > timing.activeDurationMs) continue;
    for (const [row, duration] of allocations) {
      row.timedActiveMs = (row.timedActiveMs ?? 0) + duration;
      attributedActiveMs = (attributedActiveMs ?? 0) + duration;
    }
  }
  return {
    tracks: [...tracks.values()],
    measuredSessions,
    unknownSessions,
    sessionActiveMs,
    attributedActiveMs,
    unattributedActiveMs:
      sessionActiveMs === null ? null : sessionActiveMs - (attributedActiveMs ?? 0),
  };
};
const protectedRestDays = (workspace, window) =>
  window
    ? new Set(
        workspace.cycles.flatMap((c) =>
          (c.days ?? [])
            .filter((d) => d.protectedRest && d.date >= window.start && d.date <= window.end)
            .map((d) => d.date),
        ),
      ).size
    : null;
module.exports = { normalize, reviewId, trackEvidence, protectedRestDays };
