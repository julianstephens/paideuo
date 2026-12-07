/* oxlint-disable import/no-commonjs */
const { failure, providerClient, sourceMetadata } = require("./google-health-provider.js");

const fetchRecording = ({ window, logDiagnostics, ...transport }) => {
  const { startedAt, stoppedAt } = window;
  const field = "heart_rate.sample_time.physical_time";
  const filter = `${field} >= "${new Date(startedAt).toISOString()}" AND ${field} < "${new Date(stoppedAt).toISOString()}"`;
  const pageSize = 1000;
  const seen = new Set();
  const groups = new Map();
  let firstSampleAt = null;
  let lastSampleAt = null;

  let dataPointsReturned = 0;
  let samplesOutsideWorkoutWindow = 0;
  let earliestReturnedSampleAt = null;
  let latestReturnedSampleAt = null;
  let completed = false;
  let reconciled = false;

  try {
    const fetchPoints = providerClient(transport);
    const consume = (dataPoints) => {
      dataPointsReturned += dataPoints.length;
      for (const point of dataPoints) {
        const time = Date.parse(point?.heartRate?.sampleTime?.physicalTime);
        if (Number.isFinite(time)) {
          earliestReturnedSampleAt = Math.min(earliestReturnedSampleAt ?? time, time);
          latestReturnedSampleAt = Math.max(latestReturnedSampleAt ?? time, time);
          if (time < startedAt || time >= stoppedAt) samplesOutsideWorkoutWindow++;
        }
        const bpm = Number(point?.heartRate?.beatsPerMinute);
        if (!Number.isFinite(time) || !Number.isInteger(bpm) || bpm < 1 || bpm > 300) {
          throw failure("request_failed");
        }
        if (time < startedAt || time >= stoppedAt) continue;
        const source = sourceMetadata(point.dataSource);
        const sourceKey = JSON.stringify(source);
        const key = point.name || point.dataPointName || JSON.stringify([sourceKey, time, bpm]);
        if (seen.has(key)) continue;
        if (seen.size >= 100000 || sourceKey.length > 1024) throw failure("recording_too_large");
        let group = groups.get(sourceKey);
        if (!group) {
          if (groups.size >= 128) throw failure("recording_too_large");
          group = { source, samples: [], totalBpm: 0, maxBpm: 0 };
          groups.set(sourceKey, group);
        }
        seen.add(key);
        group.samples.push([time, bpm]);
        group.totalBpm += bpm;
        group.maxBpm = Math.max(group.maxBpm, bpm);
        firstSampleAt = Math.min(firstSampleAt ?? time, time);
        lastSampleAt = Math.max(lastSampleAt ?? time, time);
      }
    };
    fetchPoints("heart-rate", filter, pageSize, consume);
    if (!seen.size) {
      reconciled = true;
      fetchPoints("heart-rate", filter, pageSize, consume, { reconcile: true });
    }
    completed = true;
  } finally {
    logDiagnostics({
      filter,
      pageSize,
      completed,
      reconciled,
      dataPointsReturned,
      samplesAccepted: seen.size,
      samplesOutsideWorkoutWindow,
      earliestReturnedSampleAt,
      latestReturnedSampleAt,
    });
  }

  const series = [...groups.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, group]) => {
      const { source, samples, totalBpm, maxBpm } = group;
      samples.sort(
        ([first, firstBpm], [second, secondBpm]) => first - second || firstBpm - secondBpm,
      );
      return {
        source,
        sampleCount: samples.length,
        firstSampleAt: samples[0][0],
        lastSampleAt: samples[samples.length - 1][0],
        averageBpm: totalBpm / samples.length,
        maxBpm,
        samples,
      };
    });
  const sources = [
    ...new Set(
      series
        .map(({ source }) =>
          [source.platform, source.app, source.device].filter(Boolean).join(" · "),
        )
        .filter(Boolean),
    ),
  ]
    .sort()
    .slice(0, 20)
    .map((label) => label.slice(0, 200));
  return {
    coverage: { sampleCount: seen.size, firstSampleAt, lastSampleAt, sources },
    series,
  };
};

module.exports = { fetchRecording };
