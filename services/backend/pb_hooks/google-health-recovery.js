/* oxlint-disable import/no-commonjs */
const { configuration, forOwner } = require("./google-health.js");
const { providerClient, failure } = require("./google-health-provider.js");
const ingestion = require("./google-health-ingestion.js");
const settings = require("./google-health-recovery-settings.js");
const data = require("./google-health-recovery-data.js");

const collection = "paideuo_google_health_recovery";
const connections = "paideuo_google_health_connections";
const hour = 3600000;

const client = (config, claim) =>
  providerClient({
    config,
    refreshToken: toString($security.decrypt(claim.ciphertext, config.key)),
    send: (options) => $http.send(options),
    wait: (delay) => sleep(delay),
    now: () => Date.now(),
  });

const rows = (db, owner, account, start, end, category) =>
  db.findRecordsByFilter(
    collection,
    "owner = {:owner} && health_account = {:account} && civil_date >= {:start} && civil_date <= {:end}" +
      (category ? " && category = {:category}" : ""),
    "civil_date,id",
    0,
    0,
    { owner, account, start, end, ...(category && { category }) },
  );
const readingOf = (record) => ({ ...settings.read(record, "reading"), id: record.id });
const latestWeight = (readings) =>
  readings
    .filter((reading) => reading.category === "weightImport")
    .sort((a, b) => b.measuredAt.localeCompare(a.measuredAt) || a.id.localeCompare(b.id))[0] ??
  null;
const publicReading = ({
  resourceName: _resourceName,
  providerUpdatedAt: _updatedAt,
  ...reading
}) => reading;

const suggest = (db, owner, date, id, weight) => {
  const connection = forOwner(db, owner);
  const state = settings.stored(connection);
  if (
    settings.connected(connection) &&
    settings.isEnabled(state, "weightImport") &&
    settings.hasScope(state, "weightImport")
  ) {
    const latest = latestWeight(
      rows(db, owner, connection.getString("health_user_id"), date, date, "weightImport").map(
        readingOf,
      ),
    );
    if (latest && latest.id === id && latest.value === weight) {
      return {
        date,
        measuredAt: latest.measuredAt,
        offsetSeconds: latest.offsetSeconds,
        timezone: latest.timezone,
        source: latest.source,
        readingId: id,
      };
    }
  }
  throw new BadRequestError(
    "This Google Health weigh-in changed. Refresh the check-in and choose it again.",
  );
};

const list = (event) => {
  event.response.header().set("Cache-Control", "no-store");
  const query = event.request.url.query();
  const { start, end } = data.dateRange(query.get("start"), query.get("end"));
  const connection = forOwner(event.app, event.auth.id);
  const account = connection?.getString("health_user_id");
  const state = settings.stored(connection);
  const status = settings.describe(connection);
  const byDate = {};
  const weighIns = {};
  const exportStatuses = account
    ? require("./google-health-weight-export.js").dateStatuses(
        event.app,
        event.auth.id,
        account,
        start,
        end,
      )
    : {};
  for (const record of account ? rows(event.app, event.auth.id, account, start, end) : []) {
    const reading = readingOf(record);
    const { date } = reading;
    if (reading.category === "weightImport") {
      (weighIns[date] ??= []).push(reading);
    } else {
      (byDate[date] ??= []).push(publicReading(reading));
    }
  }
  const canSuggest =
    status.categories.weightImport.enabled && status.categories.weightImport.granted;
  const days = {};
  for (let date = start; date <= end; date = data.shiftDate(date, 1)) {
    const readings = byDate[date] ?? [];
    const weight = latestWeight(weighIns[date] ?? []);
    days[date] = {
      readings,
      weight: weight ? publicReading(weight) : null,
      weightSuggestion: canSuggest && weight ? publicReading(weight) : null,
      weightExportState: exportStatuses[date] ?? null,
      availability: Object.fromEntries(
        settings.readKeys.map((key) => {
          const { state: outcome } = status.categories[key];
          const hasReading =
            key === "weightImport" ? weight : readings.some((reading) => reading.category === key);
          const coverage = state.status?.[key];
          return [
            key,
            hasReading
              ? "available"
              : outcome === "success"
                ? date >= coverage.start && date <= coverage.end
                  ? "no_reading"
                  : "pending"
                : outcome,
          ];
        }),
      ),
    };
  }
  return event.json(200, { ...status, days });
};

const fetchCategory = (api, claim, category, timezone, start, end) => {
  const { type } = data.streams[category];
  const filter = data.filterFor(category, start, end);
  const weights = category === "weightImport";
  const excluded = new Set();
  const sleepSources = new Map();
  const observations = new Map();
  let count = 0;
  let skipped = 0;
  if (weights) {
    api(
      type,
      filter,
      100,
      (page) => {
        for (const point of page) {
          const name = data.weightResource(point?.name, claim.healthAccount);
          if (!name || excluded.size >= 3000) throw failure("incomplete");
          excluded.add(name);
        }
      },
      { sourceFamily: "self-sources" },
    );
  }
  if (category === "sleep") {
    // Google returns wearable sleep through reconcile, but the raw list has its device metadata.
    api(type, filter, 100, (page) => {
      for (const point of page) {
        if (sleepSources.size >= 3000) throw failure("incomplete");
        if (typeof point?.name === "string" && point.dataSource)
          sleepSources.set(point.name.split("/").at(-1), point.dataSource);
      }
    });
  }
  api(
    type,
    filter,
    100,
    (page) => {
      count += page.length;
      if (count > 3000) throw failure("incomplete");
      for (const point of page) {
        const name = weights ? data.weightResource(point?.name, claim.healthAccount) : null;
        if (excluded.has(name)) continue;
        const sleepSource =
          category === "sleep" && typeof point?.dataPointName === "string"
            ? sleepSources.get(point.dataPointName.split("/").at(-1))
            : null;
        const reading = data.normalize(
          category,
          sleepSource ? { ...point, dataSource: sleepSource } : point,
          claim.healthAccount,
          timezone,
        );
        if (!reading) {
          skipped++;
          continue;
        }
        if (reading.date < start || reading.date > end) continue;
        const previous = observations.get(reading.resourceName);
        if (!previous || (previous.providerUpdatedAt ?? "") <= (reading.providerUpdatedAt ?? "")) {
          observations.set(reading.resourceName, reading);
        }
      }
    },
    { sourceFamily: weights ? "all-sources" : "google-wearables", reconcile: category === "sleep" },
  );
  return { observations, skipped };
};

const persist = (db, owner, account, category, { observations, skipped }, start, end) => {
  const existing = rows(db, owner, account, start, end, category);
  const byName = new Map(existing.map((record) => [record.getString("resource_name"), record]));
  for (const [name, reading] of observations) {
    const record =
      byName.get(name) ??
      db.findRecordsByFilter(
        collection,
        "owner = {:owner} && health_account = {:account} && category = {:category} && resource_name = {:name}",
        "",
        1,
        0,
        { owner, account, category, name },
      )[0] ??
      new Record(db.findCollectionByNameOrId(collection));
    const previous = settings.read(record, "reading");
    if (reading.providerUpdatedAt && previous?.providerUpdatedAt > reading.providerUpdatedAt)
      continue;
    if (previous && JSON.stringify(previous) === JSON.stringify(reading)) continue;
    record.set("owner", owner);
    record.set("health_account", account);
    record.set("category", category);
    record.set("resource_name", name);
    record.set("civil_date", reading.date);
    record.set("reading", reading);
    db.save(record);
  }
  if (skipped === 0) {
    for (const record of existing) {
      if (!observations.has(record.getString("resource_name"))) db.delete(record);
    }
  }
  return { count: observations.size, skipped };
};

const sync = (db, owner, range, automatic = false) => {
  const config = configuration();
  if (!config) throw new BadRequestError("Google Health is unavailable on this server.");
  let claim;
  let state;
  db.runInTransaction((tx) => {
    const connection = forOwner(tx, owner);
    if (!settings.connected(connection)) throw new BadRequestError("Connect Google Health first.");
    state = settings.stored(connection);
    if (settings.scheduled(state)) {
      claim = ingestion.claim(tx, owner);
      if (!claim) throw new ApiError(409, "A Google Health sync is running. Try again shortly.");
    }
  });
  if (!claim) return settings.describe(forOwner(db, owner));
  const timezone = state.timezone ?? "UTC";
  const today = data.localDate(new Date().toISOString(), timezone);
  const { start, end } = range ?? { start: data.shiftDate(today, -6), end: today };
  const outcomes = {};
  let api;
  let credentialFailure;
  try {
    api = client(config, claim);
  } catch (error) {
    credentialFailure = error.outcome ?? "request_failed";
  }
  for (const category of settings.readKeys) {
    if (!settings.isEnabled(state, category) || !settings.hasScope(state, category)) continue;
    try {
      outcomes[category] = credentialFailure
        ? { error: credentialFailure }
        : fetchCategory(api, claim, category, timezone, start, end);
    } catch (error) {
      outcomes[category] = { error: error.outcome ?? "request_failed" };
    }
  }
  let result;
  ingestion.commit(db, owner, claim, (tx) => {
    const connection = forOwner(tx, owner);
    const latest = settings.stored(connection);
    latest.status ??= {};
    const summary = {};
    const at = new Date().toISOString();
    for (const [category, outcome] of Object.entries(outcomes)) {
      const previous = latest.status[category];
      if (outcome.error) {
        latest.status[category] = { ...previous, state: outcome.error };
        summary[category] = { state: outcome.error };
        continue;
      }
      const counts = persist(tx, owner, claim.healthAccount, category, outcome, start, end);
      const state = counts.skipped === 0 ? "success" : "partial";
      latest.status[category] = { state, start, end, lastSuccess: at };
      summary[category] = { state, ...counts };
    }
    const onlyBlocked = Object.values(summary).every(({ state }) =>
      ["permission_denied", "reconnect_required"].includes(state),
    );
    settings.save(tx, connection, latest, onlyBlocked ? 0 : Date.now() + hour);
    ingestion.audit(
      tx,
      owner,
      claim,
      "google-health-recovery",
      ingestion.hash({ start, end, summary }),
      summary,
      automatic,
    );
    result = settings.describe(connection);
  });
  if (!result) throw new ApiError(409, "The Google Health connection changed. Try again.");
  return result;
};

const syncNow = (event) => {
  event.response.header().set("Cache-Control", "no-store");
  const { start, end } = event.requestInfo().body;
  const range = start !== undefined || end !== undefined ? data.dateRange(start, end) : null;
  const result = sync(event.app, event.auth.id, range);
  const connection = forOwner(event.app, event.auth.id);
  if (
    result.categories.weightExport.enabled &&
    result.categories.weightExport.granted &&
    connection
  ) {
    event.app.runInTransaction((tx) =>
      require("./google-health-weight-export.js").wake(
        tx,
        event.auth.id,
        connection.getString("health_user_id"),
        { review: true },
      ),
    );
  }
  return event.json(200, result);
};

const runDue = (db) => {
  if (!configuration()) return;
  const due = db.findRecordsByFilter(
    connections,
    "recovery_next_at > 0 && recovery_next_at <= {:now}",
    "recovery_next_at,id",
    1,
    0,
    { now: Date.now() },
  )[0];
  if (!due) return;
  try {
    sync(db, due.getString("owner"), null, true);
  } catch (error) {
    if (error.status !== 409) db.logger().error("Unable to run Google Health recovery sync");
  }
};

module.exports = {
  client,
  collection,
  fetchCategory,
  latestWeight,
  list,
  runDue,
  suggest,
  syncNow,
};
