/* oxlint-disable import/no-commonjs */
const { failure, providerClient, sourceMetadata } = require("./google-health-provider.js");

const fetchRecording = ({ window, ...transport }) => {
  const { startedAt, stoppedAt } = window;
  const field = "heart_rate.sample_time.physical_time";
  const filter = `${field} >= "${new Date(startedAt).toISOString()}" AND ${field} < "${new Date(stoppedAt).toISOString()}"`;
  const seen = new Set();
  const groups = new Map();
  let firstSampleAt = null;
  let lastSampleAt = null;

  providerClient(transport)("heart-rate", filter, 1000, (dataPoints) => {
    for (const point of dataPoints) {
      const time = Date.parse(point?.heartRate?.sampleTime?.physicalTime);
      const bpm = Number(point?.heartRate?.beatsPerMinute);
      if (!Number.isFinite(time) || !Number.isInteger(bpm) || bpm < 1 || bpm > 300) {
        throw failure("request_failed");
      }
      if (time < startedAt || time >= stoppedAt) continue;
      const source = sourceMetadata(point.dataSource);
      const sourceKey = JSON.stringify(source);
      const key = point.name || JSON.stringify([sourceKey, time, bpm]);
      if (seen.has(key)) continue;
      if (seen.size >= 100000 || sourceKey.length > 1024) throw failure("recording_too_large");
      seen.add(key);
      let group = groups.get(sourceKey);
      if (!group) {
        if (groups.size >= 128) throw failure("recording_too_large");
        group = { source, samples: [], totalBpm: 0, maxBpm: 0 };
        groups.set(sourceKey, group);
      }
      group.samples.push([time, bpm]);
      group.totalBpm += bpm;
      group.maxBpm = Math.max(group.maxBpm, bpm);
      firstSampleAt = Math.min(firstSampleAt ?? time, time);
      lastSampleAt = Math.max(lastSampleAt ?? time, time);
    }
  });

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
