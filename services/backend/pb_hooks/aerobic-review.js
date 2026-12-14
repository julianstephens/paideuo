/* oxlint-disable import/no-commonjs */
const { cyclingWorkDurations } = require("./aerobic-measurements.cjs");
const { completionCollection, completionData, ownerFilter } = require("./calendar-sessions.js");
const { workoutWindow } = require("./google-health-workout-check.js");
const recordings = require("./google-health-recordings.js");
const local = require("./health-connect-recordings.js");
const { select } = require("./health-recording-selection.js");
const { currentRanges } = require("./heart-rate-component-ranges.js");

const benchmarkHistory = (db, owner, through) => {
  const rows = db.findRecordsByFilter(
    completionCollection,
    "session.deleted = false && session.status = 'completed' && aerobic_measurements != null && " +
      ownerFilter("session.") +
      (through ? " && completed_date <= {:through}" : ""),
    "-completed_date,-id",
    0,
    0,
    { owner, ...(through ? { through } : {}) },
  );
  return rows.flatMap((row) => {
    const completion = completionData(row);
    return (completion.aerobicMeasurements ?? [])
      .filter((log) => log.protocol.kind === "cycling_benchmark" && log.benchmark)
      .map((log) => ({ sessionId: row.getString("session"), completion, log }));
  });
};

const mean = (values) =>
  values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const workOffset = (component) => {
  let offset = 0;
  for (const segment of component?.targets?.segments ?? []) {
    if (segment.type !== "warmup") break;
    offset += segment.duration_seconds * 1000;
  }
  return offset;
};

const benchmarkResult = (db, owner, attempt) => {
  const { sessionId, completion, log } = attempt;
  const window = workoutWindow(db, sessionId, owner, false);
  const chosen =
    window &&
    select(
      local.read(db, owner, sessionId),
      recordings.read(db, owner, sessionId, window.exerciseId),
      window,
    );
  const recording = chosen && !chosen.stale ? chosen.recording : null;
  let heartRate = null;
  if (recording) {
    const { ownSession } = require("./calendar-sessions.js");
    const snapshot = JSON.parse(
      ownSession(db, sessionId, owner).getString("prescription_snapshot"),
    );
    const component = snapshot.components?.find(({ key }) => key === log.componentKey);
    const section = completion.timing?.sections.find(
      ({ target }) => target.kind === "component" && target.key === log.componentKey,
    );
    const range = currentRanges(db, owner, sessionId, window).find(
      ({ componentKey }) => componentKey === log.componentKey,
    );
    const base = section?.startedAt ?? (range && window.startedAt + range.startOffsetMs);
    const limit = section?.stoppedAt ?? (range && window.startedAt + range.endOffsetMs);
    const start = base == null ? null : base + workOffset(component);
    if (start != null && limit != null && start + 900000 <= limit) {
      const samples = recording.series.reduce(
        (best, series) => (series.samples.length > best.length ? series.samples : best),
        [],
      );
      heartRate = mean(
        samples.filter(([time]) => start <= time && time < start + 900000).map(([, bpm]) => bpm),
      );
    }
  }
  return {
    sessionId,
    date: completion.completedDate,
    setup: log.benchmark,
    watts: mean(
      log.samples
        .filter(({ cueSeconds, elapsedSeconds }) => (cueSeconds ?? elapsedSeconds) <= 900)
        .flatMap(({ watts }) => watts ?? []),
    ),
    heartRate,
    rpe: log.benchmarkRpe,
  };
};

const sameSetup = (a, b) =>
  a.bike === b.bike && a.resistance === b.resistance && a.targetRpm === b.targetRpm;

const aerobicReview = (db, owner, sessions) => {
  const groups = new Map();
  const benchmarkSessions = new Set();
  let through = "";
  for (const { id, completion, prescription } of sessions) {
    for (const log of completion?.aerobicMeasurements ?? []) {
      const key = log.protocol.kind + ":" + (log.protocol.intervalMinutes ?? "");
      if (!groups.has(key))
        groups.set(key, {
          protocol: log.protocol,
          logs: 0,
          observations: 0,
          power: [],
          expectedPowerSamples: 0,
          talk: { POS: 0, EQ: 0, NEG: 0 },
        });
      const group = groups.get(key);
      group.logs++;
      const intervals = log.protocol.kind === "cycling_4x4";
      const benchmark = log.protocol.kind === "cycling_benchmark";
      group.expectedPowerSamples += intervals
        ? cyclingWorkDurations(
            prescription?.components?.find(({ key }) => key === log.componentKey),
          ).reduce((sum, duration) => sum + Math.min(4, Math.floor(duration / 60)), 0)
        : benchmark
          ? 5
          : 0;
      for (const sample of log.samples) {
        if (
          sample.watts != null ||
          sample.rpm != null ||
          sample.resistance != null ||
          sample.talk != null
        )
          group.observations++;
        if (sample.talk) group.talk[sample.talk]++;
        if (sample.watts != null && (!intervals || sample.minute != null))
          group.power.push(sample.watts);
      }
      if (benchmark && log.benchmark && log.benchmarkSeconds >= 900) {
        benchmarkSessions.add(id);
        if (completion.completedDate > through) through = completion.completedDate;
      }
    }
  }
  const history = through
    ? benchmarkHistory(db, owner, through).filter(({ log }) => log.benchmarkSeconds >= 900)
    : [];
  const benchmarks = history.flatMap((current, index) => {
    if (!benchmarkSessions.has(current.sessionId)) return [];
    const previous = history
      .slice(index + 1)
      .find(
        (attempt) =>
          attempt.sessionId !== current.sessionId &&
          sameSetup(current.log.benchmark, attempt.log.benchmark),
      );
    return [
      {
        current: benchmarkResult(db, owner, current),
        previous: previous ? benchmarkResult(db, owner, previous) : null,
      },
    ];
  });
  return {
    protocols: [...groups.values()].map(({ power, ...group }) => ({
      ...group,
      watts: mean(power),
      powerSamples: power.length,
    })),
    benchmarks,
  };
};

module.exports = { aerobicReview, benchmarkHistory, workOffset };
