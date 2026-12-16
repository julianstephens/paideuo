/* oxlint-disable import/no-commonjs */
const { configuration, forOwner } = require("./google-health.js");
const { failure } = require("./google-health-provider.js");
const ingestion = require("./google-health-ingestion.js");
const settings = require("./google-health-recovery-settings.js");
const { between, instant, local, weightResource } = require("./google-health-recovery-data.js");

const collection = "paideuo_google_health_weight_exports";
const parent = "users/me/dataTypes/weight";
const minute = 60000;
const readDelivery = (record) => settings.read(record, "delivery");

const matching = (db, owner, account, date) =>
  db.findRecordsByFilter(
    collection,
    "owner = {:owner} && health_account = {:account} && civil_date = {:date}",
    "",
    1,
    0,
    { owner, account, date },
  )[0];

const schedule = (db, owner, date, weight) => {
  const connection = forOwner(db, owner);
  const account = connection?.getString("health_user_id");
  if (!account) return;
  const state = settings.stored(connection);
  const existing = matching(db, owner, account, date);
  if (
    !settings.connected(connection) ||
    !settings.isEnabled(state, "weightExport") ||
    !settings.hasScope(state, "weightExport")
  ) {
    // A later opt-in must not send a pending value that was superseded while export was off.
    if (existing) {
      const delivery = readDelivery(existing);
      if (!delivery.remoteName && !delivery.attempt) db.delete(existing);
      else {
        existing.set("delivery", { ...delivery, state: "paused" });
        existing.set("next_at", 0);
        db.save(existing);
      }
    }
    return;
  }
  if (weight === null && !existing) return;
  const record = existing ?? new Record(db.findCollectionByNameOrId(collection));
  const timezone = state.timezone ?? "UTC";
  const delivery = readDelivery(existing) ?? {};
  if (!delivery.sampleTime) {
    const physicalTime = new DateTime(date + " 12:00:00", timezone)
      .time()
      .utc()
      .format("2006-01-02T15:04:05Z");
    delivery.sampleTime = {
      physicalTime,
      utcOffset: local(physicalTime, timezone).zone()[1] + "s",
    };
  }
  delivery.desiredKg = weight;
  delivery.state = weight > 1000 ? "invalid_weight" : "pending";
  if (weight === null && !delivery.remoteName && !delivery.attempt) {
    if (existing) db.delete(existing);
    return;
  }
  record.set("owner", owner);
  record.set("health_account", account);
  record.set("civil_date", date);
  record.set("delivery", delivery);
  record.set("next_at", delivery.state === "pending" ? Date.now() : 0);
  db.save(record);
};

const dateStatuses = (db, owner, account, start, end) =>
  Object.fromEntries(
    db
      .findRecordsByFilter(
        collection,
        "owner = {:owner} && health_account = {:account} && civil_date >= {:start} && civil_date <= {:end}",
        "",
        0,
        0,
        { owner, account, start, end },
      )
      .map((record) => [record.getString("civil_date"), readDelivery(record).state]),
  );

const listOwn = (api, account, attempt, sampleTime) => {
  const names = new Set();
  const time = instant(sampleTime.physicalTime);
  const upper = new Date(Date.parse(time) + 1000).toISOString();
  api(
    "weight",
    between("weight.sample_time.physical_time", time, upper),
    100,
    (page) => {
      for (const point of page) {
        const weight = point?.weight;
        if (
          instant(weight?.sampleTime?.physicalTime) !== time ||
          weight.weightGrams !== attempt.grams
        )
          continue;
        const name = weightResource(point.name, account);
        if (!name) throw failure("incomplete");
        names.add(name);
      }
    },
    { sourceFamily: "self-sources" },
  );
  return [...names];
};

const providerResult = (response) => {
  if (response.statusCode === 401) throw failure("reconnect_required");
  if (response.statusCode === 403) throw failure("permission_denied");
  if (response.statusCode === 429) throw failure("rate_limited");
  if (response.statusCode === 404) throw failure("remote_missing");
  if (response.statusCode === 400 || response.json?.error?.code === 3)
    throw failure("provider_rejected");
  if (response.statusCode !== 200 || response.json?.done !== true || response.json.error) {
    throw failure("request_failed");
  }
  return response.json.response;
};

const operation = (api, account, delivery, setAttempt) => {
  const { desiredKg, remoteName, attempt, sampleTime } = delivery;
  if (attempt) {
    const matches = listOwn(api, account, attempt, sampleTime);
    if (matches.length === 1)
      return { remoteName: matches[0], appliedKg: attempt.kg, reconciled: true };
    if (matches.length > 1 || Date.now() >= attempt.startedAt + 15 * minute) {
      throw failure("needs_review");
    }
    throw failure("confirming_create");
  }
  if (desiredKg === null) {
    try {
      providerResult(
        api.writeWeight("POST", parent + "/dataPoints:batchDelete", { names: [remoteName] }),
      );
    } catch (error) {
      if (error.outcome !== "remote_missing") throw error;
    }
    return { remoteName: null, appliedKg: null };
  }
  const weight = { sampleTime, weightGrams: Math.round(desiredKg * 1000) };
  if (remoteName) {
    providerResult(api.writeWeight("PATCH", remoteName, { name: remoteName, weight }));
    return { remoteName, appliedKg: desiredKg };
  }
  setAttempt({ kg: desiredKg, grams: weight.weightGrams, startedAt: Date.now() });
  const point = providerResult(api.writeWeight("POST", parent + "/dataPoints", { weight }));
  const created = weightResource(point?.name, account);
  if (!created) throw failure("request_failed");
  return { remoteName: created, appliedKg: desiredKg };
};

const deliver = (db, config, due) => {
  const owner = due.getString("owner");
  const account = due.getString("health_account");
  let claim;
  let snapshot;
  db.runInTransaction((tx) => {
    const connection = forOwner(tx, owner);
    if (!settings.connected(connection) || connection.getString("health_user_id") !== account)
      return;
    const state = settings.stored(connection);
    if (!settings.isEnabled(state, "weightExport") || !settings.hasScope(state, "weightExport"))
      return;
    const record = matching(tx, owner, account, due.getString("civil_date"));
    if (!record || record.getInt("next_at") <= 0 || record.getInt("next_at") > Date.now()) return;
    snapshot = readDelivery(record);
    claim = ingestion.claim(tx, owner);
  });
  if (!claim) return;
  const date = due.getString("civil_date");
  let result;
  let outcome;
  let startedCreate = false;
  try {
    const api = require("./google-health-recovery.js").client(config, claim);
    result = operation(api, account, snapshot, (attempt) => {
      db.runInTransaction((tx) => {
        const record = matching(tx, owner, account, date);
        const connection = forOwner(tx, owner);
        const latest = readDelivery(record);
        if (
          !latest ||
          latest.desiredKg !== snapshot.desiredKg ||
          connection?.getString("check_lease") !== claim.lease ||
          connection.getInt("check_lease_until") <= Date.now() ||
          connection.getString("encrypted_refresh_token") !== claim.ciphertext
        )
          throw failure("superseded");
        record.set("delivery", { ...latest, attempt });
        tx.save(record);
      });
      startedCreate = true;
    });
  } catch (error) {
    outcome = error.outcome ?? "request_failed";
  }

  ingestion.commit(db, owner, claim, (tx) => {
    const record = matching(tx, owner, account, date);
    if (!record) return;
    const latest = readDelivery(record);
    if (result) {
      latest.remoteName = result.remoteName;
      delete latest.attempt;
    } else if (
      startedCreate &&
      [
        "provider_rejected",
        "permission_denied",
        "reconnect_required",
        "rate_limited",
        "remote_missing",
      ].includes(outcome)
    ) {
      delete latest.attempt;
    }
    let state;
    let next = 0;
    if (result && result.appliedKg === latest.desiredKg) {
      state = "success";
    } else if (latest.desiredKg > 1000) {
      state = "invalid_weight";
    } else if (
      result ||
      outcome === "superseded" ||
      (!latest.attempt && latest.desiredKg !== snapshot.desiredKg)
    ) {
      state = "pending";
      next = Date.now();
    } else if (
      latest.attempt &&
      !["needs_review", "permission_denied", "reconnect_required"].includes(outcome)
    ) {
      state = "confirming_create";
      next = Date.now() + minute;
    } else {
      state = outcome;
      if (["rate_limited", "request_failed", "incomplete"].includes(outcome))
        next = Date.now() + 5 * minute;
    }
    if (latest.desiredKg === null && !latest.remoteName && !latest.attempt) {
      tx.delete(record);
    } else {
      record.set("delivery", { ...latest, state });
      record.set("next_at", next);
      tx.save(record);
    }
    const connection = forOwner(tx, owner);
    const prefs = settings.stored(connection);
    prefs.status ??= {};
    const previous = prefs.status.weightExport;
    prefs.status.weightExport = {
      ...previous,
      state,
      ...(result && { lastSuccess: new Date().toISOString() }),
    };
    settings.save(tx, connection, prefs);
  });
};

const wake = (db, owner, account, { review = false } = {}) => {
  for (const record of db.findRecordsByFilter(
    collection,
    "owner = {:owner} && health_account = {:account} && next_at = 0",
    "",
    0,
    0,
    { owner, account },
  )) {
    const { state } = readDelivery(record);
    if (
      ["permission_denied", "reconnect_required"].includes(state) ||
      (review && state === "needs_review")
    ) {
      record.set("next_at", Date.now());
      db.save(record);
    }
  }
};

const runDue = (db) => {
  const config = configuration();
  if (!config) return;
  const connections = db.findRecordsByFilter(
    "paideuo_google_health_connections",
    "encrypted_refresh_token != ''",
    "id",
    0,
    0,
  );
  for (const connection of connections) {
    const state = settings.stored(connection);
    if (
      !settings.isEnabled(state, "weightExport") ||
      !settings.hasScope(state, "weightExport") ||
      connection.getInt("check_lease_until") > Date.now()
    )
      continue;
    const due = db.findRecordsByFilter(
      collection,
      "owner = {:owner} && health_account = {:account} && next_at > 0 && next_at <= {:now}",
      "next_at,id",
      1,
      0,
      {
        owner: connection.getString("owner"),
        account: connection.getString("health_user_id"),
        now: Date.now(),
      },
    )[0];
    if (!due) continue;
    try {
      deliver(db, config, due);
    } catch {
      db.logger().error("Unable to run Google Health weight export");
    }
    break;
  }
};

module.exports = { collection, dateStatuses, listOwn, operation, runDue, schedule, wake };
