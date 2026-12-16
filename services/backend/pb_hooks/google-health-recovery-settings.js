/* oxlint-disable import/no-commonjs */
const dates = require("./calendar-dates.js");

const scope = (name) => "https://www.googleapis.com/auth/googlehealth." + name;
const metrics = scope("health_metrics_and_measurements.readonly");
const scopes = {
  sleep: scope("sleep.readonly"),
  restingHeartRate: metrics,
  hrv: metrics,
  weightImport: metrics,
  weightExport: scope("health_metrics_and_measurements.writeonly"),
};
const keys = Object.keys(scopes);
const readKeys = keys.filter((key) => key !== "weightExport");
const read = (record, field) => JSON.parse(record?.getString(field) || "null");
const stored = (connection) => read(connection, "recovery_sync") ?? {};
const hrvAvailable = () => $os.getenv("PAIDEUO_GOOGLE_HEALTH_HRV_VALIDATED") === "true";
const connected = (connection) => Boolean(connection?.getString("encrypted_refresh_token"));
const isEnabled = (settings, key) =>
  settings.enabled?.[key] === true && (key !== "hrv" || hrvAvailable());
const hasScope = (settings, key) => (settings.scopes ?? [metrics]).includes(scopes[key]);
const scheduled = (settings) =>
  readKeys.some((key) => isEnabled(settings, key) && hasScope(settings, key));

const save = (db, connection, settings, nextAt) => {
  connection.set("recovery_sync", settings);
  if (nextAt !== undefined) connection.set("recovery_next_at", nextAt);
  db.save(connection);
};

const describe = (connection) => {
  const settings = stored(connection);
  return {
    timezone: settings.timezone ?? null,
    categories: Object.fromEntries(
      keys.map((key) => {
        const enabled = isEnabled(settings, key);
        const detail = settings.status?.[key];
        return [
          key,
          {
            enabled,
            granted: connected(connection) && hasScope(settings, key),
            available: key !== "hrv" || hrvAvailable(),
            state:
              enabled && connected(connection)
                ? hasScope(settings, key)
                  ? (detail?.state ?? "pending")
                  : "permission_denied"
                : "paused",
            lastSuccess: detail?.lastSuccess ?? null,
          },
        ];
      }),
    ),
  };
};

const checkedTimezone = (timezone) => {
  if (!dates.validTimezone(timezone)) throw new BadRequestError("Choose a valid IANA timezone.");
  return timezone;
};

const checkedCategory = (category) => {
  if (!Object.hasOwn(scopes, category) || (category === "hrv" && !hrvAvailable())) {
    throw new BadRequestError("This Google Health category is unavailable.");
  }
  return category;
};

const update = (event) => {
  const { category, enabled, timezone } = event.requestInfo().body;
  checkedTimezone(timezone);
  if (category !== undefined) {
    checkedCategory(category);
    if (typeof enabled !== "boolean")
      throw new BadRequestError("Choose whether to sync this category.");
  }
  let result;
  event.app.runInTransaction((tx) => {
    const connection = require("./google-health.js").forOwner(tx, event.auth.id);
    if (!connected(connection)) throw new BadRequestError("Connect Google Health first.");
    if (connection.getInt("check_lease_until") > Date.now()) {
      throw new ApiError(409, "A Google Health sync is running. Try again shortly.");
    }
    const settings = stored(connection);
    if (enabled && !hasScope(settings, category)) {
      throw new ApiError(403, "Allow this permission in Google Health to enable sync.");
    }
    settings.timezone = timezone;
    if (category !== undefined) {
      settings.enabled = { ...settings.enabled, [category]: enabled };
      if (enabled && settings.status?.[category]?.state === "permission_denied") {
        settings.status[category].state = "pending";
      }
    }
    save(tx, connection, settings, scheduled(settings) ? Date.now() : 0);
    if (category === "weightExport" && enabled) {
      require("./google-health-weight-export.js").wake(
        tx,
        event.auth.id,
        connection.getString("health_user_id"),
      );
    }
    result = describe(connection);
  });
  return event.json(200, result);
};

module.exports = {
  checkedCategory,
  checkedTimezone,
  connected,
  describe,
  hasScope,
  isEnabled,
  read,
  readKeys,
  save,
  scheduled,
  scopes,
  stored,
  update,
};
