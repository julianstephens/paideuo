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
  const request = (options, attempts = 3) => {
    for (let attempt = 0; attempt < attempts; attempt++) {
      const remaining = deadline - now();
      if (remaining < 1000) throw failure("request_failed");
      let response;
      try {
        response = send({ ...options, timeout: Math.min(5, Math.floor(remaining / 1000)) });
      } catch {
        // Transport failures share the retry budget with transient HTTP failures.
      }
      if (
        response &&
        (attempts === 1 || ![429, 500, 502, 503, 504].includes(response.statusCode))
      ) {
        return response;
      }
      const delay = retryDelay(response?.headers, now(), attempt);
      if (attempt + 1 === attempts || now() + delay + 1000 > deadline)
        throw failure("request_failed");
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

  const headers = { Authorization: "Bearer " + token, Accept: "application/json" };
  const list = (type, filter, pageSize, consume, { reconcile = false, sourceFamily } = {}) => {
    const endpoint =
      "https://health.googleapis.com/v4/users/me/dataTypes/" +
      type +
      (reconcile ? "/dataPoints:reconcile" : "/dataPoints");
    const seen = new Set();
    let pageToken = "";
    do {
      try {
        const response = request({
          url:
            endpoint +
            "?" +
            form({
              filter,
              pageSize,
              ...(pageToken && { pageToken }),
              ...(sourceFamily && {
                dataSourceFamily: "users/me/dataSourceFamilies/" + sourceFamily,
              }),
            }),
          headers,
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
  list.writeWeight = (method, resource, body) =>
    request(
      {
        method,
        url: "https://health.googleapis.com/v4/" + resource,
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      method === "POST" && !resource.endsWith(":batchDelete") ? 1 : 3,
    );
  return list;
};

const sourceMetadata = (dataSource) =>
  Object.fromEntries(
    Object.entries({
      id: dataSource?.dataSourceId,
      platform: dataSource?.platform,
      app: dataSource?.application?.packageName,
      device: dataSource?.device?.model || dataSource?.device?.displayName,
    }).filter(([, value]) => typeof value === "string" && value),
  );

module.exports = { failure, providerClient, sourceMetadata };
