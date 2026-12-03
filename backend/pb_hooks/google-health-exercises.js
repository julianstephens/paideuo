/* oxlint-disable import/no-commonjs */
const dates = require("./calendar-dates.js");
const { configuration } = require("./google-health.js");
const { failure, providerClient, sourceMetadata } = require("./google-health-provider.js");
const ingestion = require("./google-health-ingestion.js");

const collection = "paideuo_google_health_exercises";
const day = 86400000;
const text = (value, max) => (typeof value === "string" ? value.slice(0, max) : "");
const instant = (value) => {
  if (typeof value !== "string" || !/T.*(?:Z|[+-]\d\d:\d\d)$/.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
};
const offset = (value) => {
  if (typeof value !== "string" || !/^-?\d+s$/.test(value)) return null;
  const seconds = Number(value.slice(0, -1));
  return Math.abs(seconds) < 86400 ? seconds : null;
};

const normalize = (point) => {
  const name = point?.name;
  const exercise = point?.exercise;
  const interval = exercise?.interval;
  const startedAt = instant(interval?.startTime);
  const endedAt = instant(interval?.endTime);
  if (
    typeof name !== "string" ||
    name.length > 500 ||
    !/^users\/[^/]+\/dataTypes\/exercise\/dataPoints\/[^/]+$/.test(name) ||
    !startedAt ||
    !endedAt ||
    endedAt <= startedAt
  )
    return null;
  const startUtcOffsetSeconds = offset(interval.startUtcOffset);
  const endUtcOffsetSeconds = offset(interval.endUtcOffset);
  const source = Object.fromEntries(
    Object.entries(sourceMetadata(point.dataSource)).map(([key, value]) => [
      key,
      value.slice(0, 200),
    ]),
  );
  const civil = interval.civilStartTime?.date;
  const declaredDate =
    civil &&
    [
      String(civil.year).padStart(4, "0"),
      String(civil.month).padStart(2, "0"),
      String(civil.day).padStart(2, "0"),
    ].join("-");
  const civilStartDate = dates.parse(declaredDate)
    ? declaredDate
    : dates.format(new Date(Date.parse(startedAt) + (startUtcOffsetSeconds ?? 0) * 1000));
  const data = {
    provider: "google-health",
    startedAt,
    endedAt,
    civilStartDate,
    startUtcOffsetSeconds,
    endUtcOffsetSeconds,
    exerciseType: text(exercise.exerciseType, 120),
    displayName: text(exercise.displayName, 300),
    source,
  };
  return { name, data, updatedAt: instant(exercise.updateTime) ?? "", hash: ingestion.hash(data) };
};

const listExercises = (db, owner, healthAccount, startDate, endDate) =>
  db
    .findRecordsByFilter(
      collection,
      "owner = {:owner} && health_account = {:healthAccount} && civil_start_date >= {:startDate} && civil_start_date <= {:endDate}",
      "civil_start_date,id",
      0,
      0,
      { owner, healthAccount, startDate, endDate },
    )
    .map((record) => ({
      resourceName: record.getString("resource_name"),
      updatedAt: record.getString("provider_updated_at") || null,
      ...JSON.parse(record.getString("exercise")),
    }));

const persist = (db, owner, account, entry) => {
  const [existing] = db.findRecordsByFilter(
    collection,
    "owner = {:owner} && health_account = {:account} && resource_name = {:name}",
    "",
    1,
    0,
    { owner, account, name: entry.name },
  );
  const storedVersion = existing?.getString("provider_updated_at") ?? "";
  if (entry.updatedAt && storedVersion > entry.updatedAt) return "unchanged";
  const identical = existing?.getString("content_hash") === entry.hash;
  if (identical && entry.updatedAt <= storedVersion) return "unchanged";
  const record = existing ?? new Record(db.findCollectionByNameOrId(collection));
  record.set("owner", owner);
  record.set("health_account", account);
  record.set("resource_name", entry.name);
  record.set("provider_updated_at", entry.updatedAt || storedVersion);
  record.set("civil_start_date", entry.data.civilStartDate);
  record.set("content_hash", entry.hash);
  record.set("exercise", entry.data);
  db.save(record);
  return identical ? "unchanged" : existing ? "updated" : "created";
};

const errors = {
  reconnect_required: [400, "Reconnect Google Health and try again."],
  permission_denied: [403, "Google Health denied access to exercise data."],
  incomplete: [502, "The exercise sync stopped before all pages were fetched. Try again."],
  request_failed: [502, "Unable to fetch exercise data from Google Health. Try again."],
};

const sync = (event) => {
  event.response.header().set("Cache-Control", "no-store");
  const { startDate, endDate } = event.requestInfo().body;
  const start = dates.parse(startDate);
  const end = dates.parse(endDate);
  if (!start || !end || end < start || end - start >= 7 * day || endDate === "9999-12-31") {
    throw new BadRequestError("Choose a valid date range of up to seven days.");
  }
  const config = configuration();
  if (!config) throw new BadRequestError("Google Health is unavailable on this server.");
  const owner = event.auth.id;
  let claim;
  event.app.runInTransaction((tx) => {
    claim = ingestion.claim(tx, owner);
    if (!claim)
      throw new ApiError(409, "A Google Health sync is already running. Try again shortly.");
    if (!claim.healthAccount) throw new BadRequestError("Reconnect Google Health and try again.");
  });

  const entries = new Map();
  let skipped = 0;
  let fetchError;
  try {
    const field = "exercise.interval.civil_start_time";
    const filter = `${field} >= "${startDate}" AND ${field} < "${dates.format(new Date(end.getTime() + day))}"`;
    providerClient({
      config,
      refreshToken: toString($security.decrypt(claim.ciphertext, config.key)),
      send: (options) => $http.send(options),
      wait: (delay) => sleep(delay),
      now: () => Date.now(),
    })("exercise", filter, 25, (page) => {
      if (page.length > 25) throw failure("request_failed");
      for (const point of page) {
        const entry = normalize(point);
        if (!entry) {
          skipped++;
          continue;
        }
        const previous = entries.get(entry.name);
        if (
          !previous ||
          entry.updatedAt > previous.updatedAt ||
          (entry.updatedAt === previous.updatedAt && entry.hash > previous.hash)
        ) {
          entries.set(entry.name, entry);
        }
      }
    });
  } catch (error) {
    fetchError = error;
  }

  let summary;
  ingestion.commit(event.app, owner, claim, (tx) => {
    if (fetchError) return;
    const ordered = [...entries.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
    summary = { created: 0, updated: 0, unchanged: 0, skipped };
    for (const entry of ordered) summary[persist(tx, owner, claim.healthAccount, entry)]++;
    if (ordered.length) {
      require("./google-health-matching.js").onImport(
        tx,
        owner,
        claim.healthAccount,
        startDate,
        endDate,
      );
    }
    ingestion.audit(
      tx,
      owner,
      claim,
      "google-health-exercise",
      ingestion.hash({
        startDate,
        endDate,
        skipped,
        entries: ordered.map(({ name, hash, updatedAt }) => [name, hash, updatedAt]),
      }),
      summary,
    );
  });
  if (fetchError) {
    const [status, message] = errors[fetchError.outcome] ?? errors.request_failed;
    throw new ApiError(status, message);
  }
  if (!summary) throw new ApiError(409, "The Google Health connection changed. Try again.");
  return event.json(200, summary);
};

module.exports = { sync, listExercises };
