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

const providerClient = ({ config, refreshToken, send, wait, now }) => {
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

  return (type, filter, pageSize, consume, { reconcile = false } = {}) => {
    const endpoint =
      "https://health.googleapis.com/v4/users/me/dataTypes/" +
      type +
      (reconcile ? "/dataPoints:reconcile" : "/dataPoints");
    const seen = new Set();
    let pageToken = "";
    do {
      try {
        const response = request({
          url: endpoint + "?" + form({ filter, pageSize, ...(pageToken && { pageToken }) }),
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
        if (nextPageToken && (seen.has(nextPageToken) || seen.size >= 100)) {
          throw failure("incomplete");
        }
        consume(dataPoints);
        seen.add(nextPageToken);
        pageToken = nextPageToken;
      } catch (error) {
        if (pageToken && error.outcome === "request_failed") throw failure("incomplete");
        throw error;
      }
    } while (pageToken);
  };
};

const sourceMetadata = (dataSource) =>
  Object.fromEntries(
    Object.entries({
      id: dataSource?.dataSourceId,
      platform: dataSource?.platform,
      app: dataSource?.application?.packageName,
      device: dataSource?.device?.model,
    }).filter(([, value]) => typeof value === "string" && value),
  );

module.exports = { failure, providerClient, sourceMetadata };
