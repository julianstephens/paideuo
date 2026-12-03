/* oxlint-disable import/no-commonjs */
const { form } = require("./google-health.js");

const failure = (outcome) => Object.assign(new Error(outcome), { outcome });

const retryDelay = (headers, now, attempt) => {
  const retryAfter = Object.entries(headers ?? {}).find(
    ([name]) => name.toLowerCase() === "retry-after",
  )?.[1]?.[0];
  const delay = /^\d+$/.test(retryAfter ?? "")
    ? Number(retryAfter) * 1000
    : Date.parse(retryAfter) - now;
  return Math.max(250 * 2 ** attempt, Number.isFinite(delay) ? delay : 0);
};

const fetchRecording = ({ config, refreshToken, window, send, wait, now }) => {
  const deadline = now() + 25000;
  const request = (options) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const remaining = deadline - now();
      if (remaining < 1000) throw failure("request_failed");
      let response;
      try {
        response = send({ ...options, timeout: Math.min(5, Math.floor(remaining / 1000)) });
      } catch {
        // Transport failures share the retry budget with transient HTTP failures.
      }
      if (response && ![429, 500, 502, 503, 504].includes(response.statusCode)) return response;
      const delay = retryDelay(response?.headers, now(), attempt);
      if (attempt === 2 || now() + delay + 1000 > deadline) throw failure("request_failed");
      wait(delay);
    }
    throw failure("request_failed");
  };

  const tokenResponse = request({
    url: "https://oauth2.googleapis.com/token",
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }),
  });
  if (tokenResponse.statusCode === 401 || tokenResponse.json?.error === "invalid_grant") {
    throw failure("reconnect_required");
  }
  const token = tokenResponse.json?.access_token;
  if (tokenResponse.statusCode !== 200 || typeof token !== "string" || !token) {
    throw failure("request_failed");
  }

  const { startedAt, stoppedAt } = window;
  const field = "heart_rate.sample_time.physical_time";
  const filter = `${field} >= "${new Date(startedAt).toISOString()}" AND ${field} < "${new Date(stoppedAt).toISOString()}"`;
  const endpoint = "https://health.googleapis.com/v4/users/me/dataTypes/heart-rate/dataPoints";
  const seen = new Set();
  const groups = new Map();
  const pageTokens = new Set();
  let firstSampleAt = null;
  let lastSampleAt = null;
  let pageToken = "";

  do {
    try {
      const response = request({
        url: endpoint + "?" + form({ filter, pageSize: 1000, ...(pageToken && { pageToken }) }),
        headers: { Authorization: "Bearer " + token, Accept: "application/json" },
      });
      if (response.statusCode === 401) throw failure("reconnect_required");
      if (response.statusCode === 403) throw failure("permission_denied");
      if (
        response.statusCode !== 200 ||
        !response.json ||
        typeof response.json !== "object" ||
        Array.isArray(response.json)
      ) {
        throw failure("request_failed");
      }
      const { dataPoints = [], nextPageToken = "" } = response.json;
      if (!Array.isArray(dataPoints) || typeof nextPageToken !== "string") {
        throw failure("request_failed");
      }
      for (const point of dataPoints) {
        const time = Date.parse(point?.heartRate?.sampleTime?.physicalTime);
        const bpm = Number(point?.heartRate?.beatsPerMinute);
        if (!Number.isFinite(time) || !Number.isInteger(bpm) || bpm < 1 || bpm > 300) {
          throw failure("request_failed");
        }
        if (time < startedAt || time >= stoppedAt) continue;
        const dataSource = point.dataSource;
        const source = Object.fromEntries(
          Object.entries({
            id: dataSource?.dataSourceId,
            platform: dataSource?.platform,
            app: dataSource?.application?.packageName,
            device: dataSource?.device?.model,
          }).filter(([, value]) => typeof value === "string" && value),
        );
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
      if (nextPageToken && (pageTokens.has(nextPageToken) || pageTokens.size >= 100)) {
        throw failure("incomplete");
      }
      pageTokens.add(nextPageToken);
      pageToken = nextPageToken;
    } catch (error) {
      if (pageToken && error.outcome === "request_failed") throw failure("incomplete");
      throw error;
    }
  } while (pageToken);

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
