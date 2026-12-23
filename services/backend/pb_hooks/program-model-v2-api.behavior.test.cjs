/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");

global.__hooks = __dirname;
global.$security = { sha256: (s) => createHash("sha256").update(s).digest("hex") };
global.BadRequestError = class BadRequestError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
};
global.NotFoundError = class NotFoundError extends Error {
  constructor(message) {
    super(message);
    this.status = 404;
  }
};
global.ApiError = class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
};

let nextId = 0;
global.Record = class Record {
  constructor(collection, values) {
    this.collection = collection.name;
    this.values = { ...values };
    this.id = String(++nextId).padStart(15, "0");
  }
  get(key) {
    return this.values[key];
  }
  getString(key) {
    const v = this.values[key];
    return v === null || v === undefined
      ? ""
      : typeof v === "object"
        ? JSON.stringify(v)
        : String(v);
  }
  getInt(key) {
    return Number(this.values[key] ?? 0);
  }
  getBool(key) {
    return Boolean(this.values[key]);
  }
  set(key, value) {
    this.values[key] = value;
  }
};

const { read, draft, preview, snapshot } = require("./program-model-v2.cjs");
const { create: createAnchor, read: readAnchor } = require("./program-model-v2-anchor.cjs");
const { readOnlyPreview } = require("./program-model-v2-revision-api.cjs");
const { confirmDraft } = require("./program-model-v2-revision-confirm.cjs");

const makeApp = () => {
  const tables = new Map();
  const operations = [];
  const getTable = (name) => {
    if (!tables.has(name)) tables.set(name, []);
    return tables.get(name);
  };
  const app = {
    tables,
    operations,
    findCollectionByNameOrId: (name) => ({ name }),
    findRecordsByFilter: (table, _filter, _sort, _limit, _offset, params = {}) =>
      getTable(table).filter((record) => {
        if (params.programId && table === "paideuo_programs" && record.id !== params.programId)
          return false;
        if (
          params.programId &&
          table !== "paideuo_programs" &&
          record.get("program") !== params.programId
        )
          return false;
        if (
          params.owner &&
          !["paideuo_workout_component_results", "paideuo_google_health_workout_checks"].includes(
            table,
          ) &&
          record.get("owner") !== params.owner
        )
          return false;
        if (params.compositionId && record.get("composition") !== params.compositionId)
          return false;
        if (params.id && record.id !== params.id) return false;
        if (params.sessionId && record.get("session") !== params.sessionId) return false;
        return true;
      }),
    save: (record) => {
      const table = getTable(record.collection);
      if (!table.includes(record)) table.push(record);
      operations.push({ table: record.collection, id: record.id });
    },
    runInTransaction: (fn) => fn(app),
  };
  return app;
};
const programId = "program12345678";
const makeEvent = (app, user = "owner123456789", model = null, operationId = "draft-one") => ({
  app,
  auth: { id: user },
  request: { pathValue: () => programId },
  requestInfo: () => ({ body: { operationId, model } }),
  json: (status, data) => ({ status, data }),
});
const graph = () => ({
  modelVersion: 2,
  programKey: programId,
  timezone: "America/New_York",
  cycles: [{ key: "nine-day", kind: "micro", durationDays: 9, position: 1 }],
  instances: [
    {
      key: "nine-day-1",
      cycleKey: "nine-day",
      ordinal: 1,
      startRelativeDay: 1,
      endRelativeDayExclusive: 10,
    },
  ],
  relativeDays: [
    { cycleKey: "nine-day", dayIndex: 3, kind: "rest", protectedRest: true },
    {
      cycleKey: "nine-day",
      dayIndex: 6,
      kind: "training",
      prescriptions: [
        { key: "climbing", type: "workout" },
        { key: "strength", type: "workout" },
      ],
    },
  ],
  tracks: [
    {
      key: "primary",
      temporalBasis: "cycle_relative",
      scopeCycleKey: "nine-day",
      recurrence: { kind: "each_cycle_instance", dayIndices: [1, 2, 4, 6, 8] },
    },
    {
      key: "sat",
      temporalBasis: "calendar_relative",
      recurrence: { kind: "weekly", weekdays: [6] },
      compositionRule: { kind: "attach_to_explicit_host" },
    },
  ],
  contributions: [
    {
      trackKey: "primary",
      ruleKey: "climb",
      ordinal: 1,
      cycleInstanceKey: "nine-day-1",
      relativeDayIndex: 6,
      prescriptionVersion: 1,
      prescriptionSnapshot: { title: "Primary climbing" },
    },
  ],
});
const setup = () => {
  const app = makeApp();
  const p = new Record({ name: "paideuo_programs" }, { owner: "owner123456789", status: "active" });
  p.id = programId;
  app.save(p);
  const original = new Record(
    { name: "paideuo_scheduled_sessions" },
    { scheduled_date: "2026-12-07", status: "completed" },
  );
  app.save(original);
  return { app, original };
};

test("initial V2 draft persists a nine-day cycle, protected rest, two prescriptions and independent tracks", () => {
  const { app, original } = setup();
  const input = graph();
  const created = draft(makeEvent(app, undefined, input));
  assert.equal(created.status, 201);
  assert.deepEqual(created.data.counts, {
    cycles: 1,
    instances: 1,
    days: 2,
    tracks: 2,
    contributions: 1,
  });
  const loaded = read(makeEvent(app));
  assert.equal(loaded.status, 200);
  assert.equal(loaded.data.cycles[0].duration_days, 9);
  assert.equal(loaded.data.tracks.length, 2);
  assert.equal(loaded.data.relative_days.find((d) => d.day_index === 6).prescriptions.length, 2);
  assert.equal(loaded.data.relative_days.find((d) => d.day_index === 3).protected_rest, true);
  assert.ok(
    loaded.data.relative_days.every((d) => d.program === programId),
    "relative days must be program-scoped for authorized reads",
  );
  assert.deepEqual(loaded.data.contributions[0].prescription_snapshot, {
    title: "Primary climbing",
  });
  assert.equal(loaded.data.revisions.length, 1);
  assert.equal(app.tables.get("paideuo_scheduled_sessions")[0], original);
  assert.equal(original.get("status"), "completed");
});

test("duplicate operation is idempotent; mismatched replay and non-revision edits conflict", () => {
  const { app } = setup();
  const input = graph();
  const original = draft(makeEvent(app, undefined, input, "same"));
  const count = app.operations.length;
  const replay = draft(makeEvent(app, undefined, input, "same"));
  assert.equal(replay.status, 200);
  assert.equal(replay.data.replayed, true);
  assert.equal(app.operations.length, count);
  const changed = graph();
  changed.cycles[0].durationDays = 10;
  changed.instances[0].endRelativeDayExclusive = 11;
  assert.throws(
    () => draft(makeEvent(app, undefined, changed, "same")),
    (e) => e.status === 409,
  );
  assert.throws(
    () => draft(makeEvent(app, undefined, graph(), "different")),
    (e) => e.status === 409,
  );
  assert.equal(original.data.operationId, "same");
});

test("cross-owner read/write is rejected without V2 record leakage", () => {
  const { app } = setup();
  draft(makeEvent(app, undefined, graph()));
  assert.throws(
    () => read(makeEvent(app, "otherowner12345")),
    (e) => e.status === 404,
  );
  assert.throws(
    () => draft(makeEvent(app, "otherowner12345", graph(), "evil")),
    (e) => e.status === 404,
  );
  assert.equal(app.tables.get("paideuo_v2_revisions").length, 1);
});

test("invalid graph is rejected before entering a transaction", () => {
  const { app } = setup();
  const bad = graph();
  bad.relativeDays[0].prescriptions = [{ key: "bad", type: "workout" }];
  assert.throws(
    () => draft(makeEvent(app, undefined, bad)),
    (e) => e.status === 400 && /protected rest/.test(e.message),
  );
  assert.equal(app.tables.has("paideuo_v2_cycles"), false);
});

test("program key and lifecycle are enforced", () => {
  const { app } = setup();
  const invalid = graph();
  invalid.programKey = "another-program";
  assert.throws(
    () => draft(makeEvent(app, undefined, invalid)),
    (e) => e.status === 400,
  );
  const program = app.tables.get("paideuo_programs")[0];
  program.set("status", "archived");
  assert.throws(
    () => draft(makeEvent(app, undefined, graph())),
    (e) => e.status === 400,
  );
});

test("read-only V2 preview hydrates owned records and leaves completed sessions intact", () => {
  const { app, original } = setup();
  draft(makeEvent(app, undefined, graph()));
  const before = app.operations.length;
  const event = makeEvent(app);
  event.requestInfo = () => ({
    body: {
      program: {
        startLocalDate: "2027-01-01",
        endLocalDate: "2027-01-09",
        timezone: "America/New_York",
      },
    },
  });
  const result = preview(event);
  assert.equal(result.status, 200);
  assert.equal(result.data.draft, true);
  assert.equal(result.data.occurrences.filter((x) => x.trackKey === "primary").length, 5);
  assert.deepEqual(
    result.data.occurrences.filter((x) => x.trackKey === "sat").map((x) => x.plannedLocalDate),
    ["2027-01-02", "2027-01-09"],
  );
  assert.equal(app.operations.length, before);
  assert.equal(app.tables.get("paideuo_scheduled_sessions")[0], original);
  assert.equal(original.get("status"), "completed");
  assert.throws(
    () => preview({ ...event, auth: { id: "otherowner12345" } }),
    (e) => e.status === 404,
  );
});

test("cycle policy and explicit track fixed override survive draft persistence", () => {
  const { app } = setup();
  const model = graph();
  model.cycles[0].schedulingPolicy = "sequential";
  model.tracks[1].schedulingPolicy = "fixed";
  draft(makeEvent(app, undefined, model));
  const source = read(makeEvent(app)).data;
  assert.deepEqual(source.cycles[0].policy_overrides, { schedulingPolicy: "sequential" });
  assert.deepEqual(source.tracks.find((t) => t.track_key === "sat").policy_overrides, {
    schedulingPolicy: "fixed",
  });
  assert.deepEqual(source.tracks.find((t) => t.track_key === "primary").policy_overrides, {});
  const { hydrateV2Graph } = require("./program-model-v2-hydrate.cjs");
  const restored = hydrateV2Graph(source, programId);
  assert.equal(restored.cycles[0].schedulingPolicy, "sequential");
  assert.equal(restored.tracks.find((t) => t.key === "primary").schedulingPolicy, undefined);
  assert.equal(restored.tracks.find((t) => t.key === "sat").schedulingPolicy, "fixed");
});

test("persisted hybrid windows return alternatives and respect protected rest", () => {
  const { app, original } = setup();
  const model = graph();
  model.tracks[0].schedulingPolicy = "hybrid";
  model.tracks[0].constraints = {
    hybridWindow: { earliestOffsetDays: -1, latestOffsetDays: 1 },
  };
  draft(makeEvent(app, undefined, model));
  const stored = read(makeEvent(app)).data;
  assert.deepEqual(
    stored.tracks.find((t) => t.track_key === "primary").policy_overrides.constraints,
    model.tracks[0].constraints,
  );
  const count = app.operations.length;
  const event = makeEvent(app);
  event.requestInfo = () => ({
    body: {
      program: {
        startLocalDate: "2027-01-01",
        endLocalDate: "2027-01-09",
        timezone: "America/New_York",
      },
    },
  });
  const result = preview(event);
  assert.equal(result.status, 200);
  const day2 = result.data.occurrences.find(
    (x) => x.trackKey === "primary" && x.relativeDayIndex === 2,
  );
  assert.deepEqual(result.data.alternatives[day2.identity], ["2027-01-01", "2027-01-02"]);
  assert.equal(
    result.data.occurrences.find((x) => x.identity === day2.identity).plannedLocalDate,
    "2027-01-02",
  );
  assert.equal(app.operations.length, count);
  assert.equal(app.tables.get("paideuo_scheduled_sessions")[0], original);
});

test("read-only draft preview attributes two prescriptions to one cycle day", () => {
  const { app, original } = setup();
  const model = graph();
  model.tracks[0].prescriptionRules = [
    { key: "climb", version: 1, when: { dayIndex: 6 }, snapshot: { title: "Primary climbing" } },
    { key: "supplement", version: 1, when: { dayIndex: 6 }, snapshot: { title: "Supplement" } },
  ];
  draft(makeEvent(app, undefined, model));
  const writes = app.operations.length;
  const event = makeEvent(app);
  event.requestInfo = () => ({
    body: {
      program: {
        startLocalDate: "2027-01-01",
        endLocalDate: "2027-01-09",
        timezone: "America/New_York",
      },
    },
  });
  const response = preview(event);
  assert.equal(response.status, 200);
  const attributed = response.data.prescriptionContributions.filter(
    (c) => c.relativeDayIndex === 6 && c.trackKey === "primary",
  );
  assert.deepEqual(
    attributed.map((c) => c.sourceRuleKey),
    ["climb", "supplement"],
  );
  assert.equal(attributed[0].prescriptionSnapshot.title, "Primary climbing");
  assert.equal(attributed[0].persistedContributionId != null, true);
  assert.equal(app.operations.length, writes);
  assert.equal(app.tables.get("paideuo_scheduled_sessions")[0], original);
});

test("relative-day bindings persist across mock API round-trip and preview deterministically", () => {
  const { app, original } = setup();
  const model = graph();
  const day = model.relativeDays.find((d) => d.dayIndex === 6);
  day.prescriptions[0].binding = { trackKey: "primary", ruleKey: "climb" };
  day.prescriptions[1].binding = { trackKey: "primary", ruleKey: "strength" };
  model.tracks[0].prescriptionRules = [
    { key: "climb", version: 1, when: { dayIndex: 6 }, snapshot: { title: "Primary climbing" } },
    { key: "strength", version: 1, when: { dayIndex: 6 }, snapshot: { title: "Strength" } },
  ];
  draft(makeEvent(app, undefined, model));
  const stored = read(makeEvent(app)).data;
  assert.deepEqual(
    stored.relative_days.find((d) => d.day_index === 6).prescriptions,
    day.prescriptions,
  );
  const initial = app.operations.length;
  const event = makeEvent(app);
  event.requestInfo = () => ({
    body: {
      program: {
        startLocalDate: "2027-01-01",
        endLocalDate: "2027-01-09",
        timezone: "America/New_York",
      },
    },
  });
  const result = preview(event);
  assert.equal(result.status, 200);
  assert.deepEqual(
    result.data.relativeDayBindings.map((b) => b.contributionIdentity),
    ["primary:climb:1", "primary:strength:1"],
  );
  assert.ok(
    !result.data.conflicts.some(
      (c) =>
        c.code.startsWith("unbound_relative_day") ||
        c.code.startsWith("missing_bound_contribution"),
    ),
  );
  assert.equal(preview(event).data.revisionHash, result.data.revisionHash);
  assert.equal(app.operations.length, initial);
  assert.equal(app.tables.get("paideuo_scheduled_sessions")[0], original);
});
test("unbound V2 relative-day drafts report hard conflicts rather than guessing ownership", () => {
  const { app } = setup();
  const model = graph();
  draft(makeEvent(app, undefined, model));
  const event = makeEvent(app);
  event.requestInfo = () => ({
    body: {
      program: {
        startLocalDate: "2027-01-01",
        endLocalDate: "2027-01-09",
        timezone: "America/New_York",
      },
    },
  });
  const result = preview(event);
  assert.equal(
    result.data.conflicts.filter((c) => c.code === "unbound_relative_day_prescription").length,
    2,
  );
  assert.deepEqual(result.data.relativeDayBindings, []);
});
test("cross-track or wrong-day relative prescription bindings fail before writes", () => {
  const { app } = setup();
  const model = graph();
  model.relativeDays[1].prescriptions[0].binding = {
    trackKey: "sat",
    ruleKey: "climb",
  };
  assert.throws(
    () => draft(makeEvent(app, undefined, model)),
    (e) => e.status === 400 && /cycle-relative track scoped/.test(e.message),
  );
  assert.equal(app.tables.has("paideuo_v2_cycles"), false);
});

test("authoritative anchor is owner-scoped, immutable, and idempotent", () => {
  const { app, original } = setup();
  assert.throws(
    () => createAnchor(makeEvent(app)),
    (e) => e.status === 400,
  );
  draft(makeEvent(app, undefined, graph()));
  const event = makeEvent(app);
  event.requestInfo = () => ({
    body: {
      operationId: "anchor-first",
      startLocalDate: "2027-01-01",
      endLocalDate: "2027-01-09",
      timezone: "America/New_York",
    },
  });
  const created = createAnchor(event);
  assert.equal(created.status, 201);
  assert.equal(created.data.revision, 1);
  assert.equal(readAnchor(event).data.startLocalDate, "2027-01-01");
  const writes = app.operations.length;
  assert.equal(createAnchor(event).data.replayed, true);
  assert.equal(app.operations.length, writes);
  assert.throws(
    () => createAnchor({ ...event, auth: { id: "another-owner" } }),
    (e) => e.status === 404,
  );
  assert.throws(
    () => readAnchor({ ...event, auth: { id: "another-owner" } }),
    (e) => e.status === 404,
  );
  const amended = {
    ...event,
    requestInfo: () => ({
      body: {
        operationId: "anchor-second",
        startLocalDate: "2027-01-02",
        endLocalDate: "2027-01-10",
        timezone: "America/New_York",
      },
    }),
  };
  assert.throws(
    () => createAnchor(amended),
    (e) => e.status === 409,
  );
  const previewEvent = { ...event, requestInfo: () => ({ body: {} }) };
  const projected = preview(previewEvent);
  assert.equal(projected.status, 200);
  assert.equal(projected.data.authoritativeAnchor, true);
  assert.equal(projected.data.commitEnabled, false);
  assert.equal(projected.data.range.start, "2027-01-01");
  assert.equal(preview(previewEvent).data.revisionHash, projected.data.revisionHash);
  const spoof = {
    ...event,
    requestInfo: () => ({
      body: {
        program: {
          startLocalDate: "2027-01-02",
          endLocalDate: "2027-01-10",
          timezone: "America/New_York",
        },
      },
    }),
  };
  assert.throws(
    () => preview(spoof),
    (e) => e.status === 409,
  );
  assert.equal(app.tables.get("paideuo_scheduled_sessions")[0], original);
});
test("schedule anchor enforces model timezone, complete cycle horizon and civil dates", () => {
  const { app } = setup();
  draft(makeEvent(app, undefined, graph()));
  const request = (body) => {
    const event = makeEvent(app);
    event.requestInfo = () => ({ body });
    return () => createAnchor(event);
  };
  const good = {
    operationId: "anchor",
    startLocalDate: "2027-01-01",
    endLocalDate: "2027-01-09",
    timezone: "America/New_York",
  };
  assert.throws(request({ ...good, timezone: "Europe/London" }), (e) => e.status === 400);
  assert.throws(request({ ...good, endLocalDate: "2027-01-07" }), (e) => e.status === 400);
  assert.throws(request({ ...good, startLocalDate: "2027-02-30" }), (e) => e.status === 400);
  assert.equal(app.tables.get("paideuo_v2_schedule_anchors")?.length ?? 0, 0);
  assert.equal(request(good)().status, 201);
});

test("initial anchor refuses to backfill a published or composed V2 state", () => {
  const { app } = setup();
  draft(makeEvent(app, undefined, graph()));
  const originalContribution = app.tables.get("paideuo_v2_contributions")[0];
  originalContribution.set("state", "published");
  const event = makeEvent(app);
  event.requestInfo = () => ({
    body: {
      operationId: "anchor",
      startLocalDate: "2027-01-01",
      endLocalDate: "2027-01-09",
      timezone: "America/New_York",
    },
  });
  assert.throws(
    () => createAnchor(event),
    (e) => e.status === 409 && /audited anchor reconciliation/.test(e.message),
  );
  assert.equal(app.tables.get("paideuo_v2_schedule_anchors")?.length ?? 0, 0);
});

const anchoredRevisionFixture = () => {
  const { app, original } = setup();
  const m = graph();
  m.tracks[0].recurrence.dayIndices = [6];
  m.tracks[0].prescriptionRules = [
    {
      key: "climb",
      version: 1,
      when: { dayIndex: 6 },
      snapshot: { title: "Primary climbing" },
    },
  ];
  m.relativeDays[1].prescriptions = [
    { key: "climbing", type: "workout", binding: { trackKey: "primary", ruleKey: "climb" } },
  ];
  draft(makeEvent(app, undefined, m));
  const anchorEvent = makeEvent(app);
  anchorEvent.requestInfo = () => ({
    body: {
      operationId: "anchor-revision",
      startLocalDate: "2027-01-01",
      endLocalDate: "2027-01-09",
      timezone: "America/New_York",
    },
  });
  createAnchor(anchorEvent);
  const call = (body, user = "owner123456789") => {
    const event = makeEvent(app, user);
    event.requestInfo = () => ({ body });
    return readOnlyPreview(event, "2027-01-01");
  };
  const base = call({}).data.baseRevision;
  return { app, original, call, base };
};
test("authenticated V2 revision preview loads saved anchor, returns stable owner-scoped token and never writes", () => {
  const { app, original, call, base } = anchoredRevisionFixture();
  const writes = app.operations.length;
  const command = {
    kind: "move",
    contributionIdentity: "primary:climb:1",
    toLocalDate: "2027-01-07",
    reason: "Travel",
  };
  const result = call({ expectedRevision: base, command });
  assert.equal(result.status, 200);
  assert.equal(result.data.ready, true);
  assert.equal(result.data.commitEnabled, false);
  assert.deepEqual(result.data.affectedContributionIds, ["primary:climb:1"]);
  assert.equal(result.data.changes[0].after.plannedLocalDate, "2027-01-07");
  assert.equal(result.data.actorId, "owner123456789");
  assert.equal(call({ expectedRevision: base, command }).data.previewHash, result.data.previewHash);
  assert.equal(app.operations.length, writes);
  assert.equal(app.tables.get("paideuo_scheduled_sessions")[0], original);
  assert.throws(
    () => call({ expectedRevision: base, command }, "otherowner12345"),
    (e) => e.status === 404,
  );
  assert.throws(
    () => call({ expectedRevision: base, command, evidence: [] }),
    (e) => e.status === 400,
  );
});
test("V2 revision fingerprint tracks persisted contribution state, rejects stale and incomplete history", () => {
  const { app, call, base } = anchoredRevisionFixture();
  const command = {
    kind: "move",
    contributionIdentity: "primary:climb:1",
    toLocalDate: "2027-01-07",
  };
  const saved = app.tables.get("paideuo_v2_contributions")[0];
  saved.set("state", "published");
  const stale = call({ expectedRevision: base, command });
  assert.equal(stale.data.ready, false);
  assert.equal(stale.data.conflicts[0].code, "stale_revision");
  const missing = call({ expectedRevision: stale.data.baseRevision, command });
  assert.equal(missing.data.ready, false);
  assert.equal(missing.data.conflicts[0].code, "historical_evidence_unverified");
});
test("completed or composition-linked V2 contributions are never treated as free draft work", () => {
  const { app, call } = anchoredRevisionFixture();
  const saved = app.tables.get("paideuo_v2_contributions")[0];
  saved.set("state", "published");
  const schedule = new Record(
    { name: "paideuo_program_schedules" },
    {
      program: programId,
      status: "active",
      start_date: "2027-01-01",
      timezone: "America/New_York",
    },
  );
  app.save(schedule);
  const session = new Record(
    { name: "paideuo_scheduled_sessions" },
    {
      schedule: schedule.id,
      scheduled_date: "2027-01-06",
      original_date: "2027-01-06",
      status: "completed",
    },
  );
  app.save(session);
  const composition = new Record(
    { name: "paideuo_v2_compositions" },
    {
      owner: "owner123456789",
      program: programId,
      scheduled_session: session.id,
      composition_key: "host-1",
      planned_local_date: "2027-01-06",
      state: "published",
      revision: 1,
      host_binding: { kind: "explicit" },
    },
  );
  app.save(composition);
  app.save(
    new Record(
      { name: "paideuo_v2_composition_members" },
      {
        owner: "owner123456789",
        program: programId,
        composition: composition.id,
        contribution: saved.id,
        position: 1,
      },
    ),
  );
  const token = call({}).data.baseRevision;
  const result = call({
    expectedRevision: token,
    command: {
      kind: "move",
      contributionIdentity: "primary:climb:1",
      toLocalDate: "2027-01-07",
    },
  });
  assert.equal(result.data.ready, false);
  assert.ok(result.data.conflicts.some((c) => c.code === "immutable_execution_or_deletion"));
  assert.ok(result.data.conflicts.some((c) => c.code === "host_revalidation_required"));
});
test("revision preview requires an authoritative anchor and preserves private ownership", () => {
  const { app } = setup();
  draft(makeEvent(app, undefined, graph()));
  const event = makeEvent(app);
  event.requestInfo = () => ({ body: {} });
  assert.throws(
    () => readOnlyPreview(event, "2027-01-01"),
    (e) => e.status === 409,
  );
  assert.throws(
    () => readOnlyPreview({ ...event, auth: { id: "otherowner12345" } }, "2027-01-01"),
    (e) => e.status === 404,
  );
});

test("hosted sessions on a foreign program cannot establish editable evidence", () => {
  const { app, call } = anchoredRevisionFixture();
  const saved = app.tables.get("paideuo_v2_contributions")[0];
  saved.set("state", "published");
  const foreignSchedule = new Record(
    { name: "paideuo_program_schedules" },
    { program: "foreign-program", status: "active" },
  );
  app.save(foreignSchedule);
  const session = new Record(
    { name: "paideuo_scheduled_sessions" },
    { schedule: foreignSchedule.id, scheduled_date: "2027-01-06", status: "planned" },
  );
  app.save(session);
  const composition = new Record(
    { name: "paideuo_v2_compositions" },
    {
      owner: "owner123456789",
      program: programId,
      scheduled_session: session.id,
      composition_key: "host",
      state: "published",
      revision: 1,
    },
  );
  app.save(composition);
  app.save(
    new Record(
      { name: "paideuo_v2_composition_members" },
      {
        owner: "owner123456789",
        program: programId,
        composition: composition.id,
        contribution: saved.id,
        position: 1,
      },
    ),
  );
  const token = call({}).data.baseRevision;
  const result = call({
    expectedRevision: token,
    command: {
      kind: "move",
      contributionIdentity: "primary:climb:1",
      toLocalDate: "2027-01-07",
    },
  });
  assert.equal(result.data.ready, false);
  assert.equal(result.data.conflicts[0].code, "historical_evidence_unverified");
});

const hostedEvidenceFixture = () => {
  const { app, call } = anchoredRevisionFixture();
  const saved = app.tables.get("paideuo_v2_contributions")[0];
  saved.set("state", "published");
  const schedule = new Record(
    { name: "paideuo_program_schedules" },
    {
      program: programId,
      status: "active",
      start_date: "2027-01-01",
      timezone: "America/New_York",
    },
  );
  app.save(schedule);
  const session = new Record(
    { name: "paideuo_scheduled_sessions" },
    {
      schedule: schedule.id,
      scheduled_date: "2027-01-06",
      original_date: "2027-01-06",
      status: "planned",
    },
  );
  app.save(session);
  const composition = new Record(
    { name: "paideuo_v2_compositions" },
    {
      owner: "owner123456789",
      program: programId,
      scheduled_session: session.id,
      composition_key: "host",
      planned_local_date: "2027-01-06",
      state: "published",
      revision: 1,
    },
  );
  app.save(composition);
  app.save(
    new Record(
      { name: "paideuo_v2_composition_members" },
      {
        owner: "owner123456789",
        program: programId,
        composition: composition.id,
        contribution: saved.id,
        position: 1,
      },
    ),
  );
  const command = {
    kind: "move",
    contributionIdentity: "primary:climb:1",
    toLocalDate: "2027-01-07",
  };
  return { app, call, session, command };
};
test("component results and Health Connect evidence block revision even for a planned host", () => {
  const { app, call, session, command } = hostedEvidenceFixture();
  app.save(
    new Record(
      { name: "paideuo_workout_component_results" },
      {
        session: session.id,
        component_key: "strength",
        strength_sets: [{ reps: 5, load: 30 }],
      },
    ),
  );
  app.save(
    new Record(
      { name: "paideuo_health_connect_recordings" },
      {
        session: session.id,
        owner: "owner123456789",
        content_hash: "private-hash",
        recording: { hr: [120, 130, 140] },
      },
    ),
  );
  const base = call({}).data.baseRevision;
  const writes = app.operations.length;
  const result = call({ expectedRevision: base, command });
  assert.equal(result.data.ready, false);
  assert.equal(result.data.commitEnabled, false);
  assert.equal(result.data.offlineSyncStatus, "unverified");
  assert.deepEqual(
    result.data.executionEvidenceBarriers[0].barriers.map((x) => x.family),
    ["component_results", "health_connect_recording"],
  );
  assert.equal(result.data.conflicts[0].code, "historical_evidence_unverified");
  assert.equal(app.operations.length, writes);
  assert.ok(
    !JSON.stringify(result.data).includes("private-hash"),
    "Health recordings must never appear in API payload",
  );
});
test("Google Health links and observations change revision token without exposing records", () => {
  const { app, call, session, command } = hostedEvidenceFixture();
  const base = call({}).data.baseRevision;
  const link = new Record(
    { name: "paideuo_google_health_exercise_links" },
    {
      session: session.id,
      owner: "owner123456789",
      exercise: "external01",
      state: "confirmed",
      revision: "rev01",
    },
  );
  app.save(link);
  const stale = call({ expectedRevision: base, command });
  assert.equal(stale.data.conflicts[0].code, "stale_revision");
  const valid = call({ expectedRevision: stale.data.baseRevision, command });
  assert.ok(
    valid.data.executionEvidenceBarriers[0].barriers.some(
      (x) => x.family === "google_health_exercise_link",
    ),
  );
  const prior = valid.data.baseRevision;
  link.set("revision", "rev02");
  assert.notEqual(call({}).data.baseRevision, prior);
});
test("a failed execution-evidence query is never interpreted as an empty result", () => {
  const { app, call, command } = hostedEvidenceFixture();
  const originalQuery = app.findRecordsByFilter.bind(app);
  app.findRecordsByFilter = (table, ...args) => {
    if (table === "paideuo_health_connect_recordings")
      throw new Error("Health Connect evidence temporarily unavailable");
    return originalQuery(table, ...args);
  };
  assert.throws(() => call({ command }), /Health Connect evidence temporarily unavailable/);
});

const draftConfirmationFixture = () => {
  const { app, call, base } = anchoredRevisionFixture();
  const confirm = (body, user = "owner123456789") => {
    const event = makeEvent(app, user);
    event.requestInfo = () => ({ body });
    return confirmDraft(event, "2027-01-01");
  };
  const command = {
    kind: "move",
    contributionIdentity: "primary:climb:1",
    toLocalDate: "2027-01-07",
    reason: "travel",
  };
  const preview = call({ expectedRevision: base, command }).data;
  assert.equal(preview.ready, true);
  return { app, call, confirm, base, command, preview };
};
test("draft confirmation atomically records a move and preserves original source metadata", () => {
  const { app, call, confirm, base, command, preview } = draftConfirmationFixture();
  const original = app.tables.get("paideuo_v2_contributions")[0];
  const snapshot = original.get("prescription_snapshot");
  const result = confirm({
    operationId: "confirmed-move",
    expectedRevision: base,
    previewHash: preview.previewHash,
    command,
  });
  assert.equal(result.status, 201);
  assert.equal(result.data.plannedLocalDate, "2027-01-07");
  assert.equal(result.data.originalLocalDate, "2027-01-06");
  assert.equal(original.get("original_local_date"), "2027-01-06");
  assert.equal(original.get("planned_local_date"), "2027-01-07");
  assert.equal(original.get("prescription_snapshot"), snapshot);
  assert.equal(original.get("state"), "draft");
  const receipts = app.tables.get("paideuo_v2_revisions");
  assert.equal(receipts.length, 2);
  assert.equal(receipts[1].get("kind"), "reschedule");
  const latest = call({}).data.baseRevision;
  assert.notEqual(latest, base);
  assert.equal(call({ expectedRevision: base, command }).data.conflicts[0].code, "stale_revision");
  const second = call({
    expectedRevision: latest,
    command: {
      ...command,
      toLocalDate: "2027-01-08",
    },
  }).data;
  assert.equal(second.ready, true, "confirmed draft revisions must remain projectable");
  assert.equal(second.changes[0].before.plannedLocalDate, "2027-01-07");
});
test("idempotent replay returns same receipt without duplicate writes", () => {
  const { app, confirm, base, command, preview } = draftConfirmationFixture();
  const input = {
    operationId: "stable-confirm",
    expectedRevision: base,
    previewHash: preview.previewHash,
    command,
  };
  const first = confirm(input);
  const count = app.operations.length;
  const again = confirm(input);
  assert.equal(again.status, 200);
  assert.equal(again.data.replayed, true);
  assert.equal(again.data.plannedLocalDate, first.data.plannedLocalDate);
  assert.equal(app.operations.length, count);
  assert.throws(
    () => confirm({ ...input, command: { ...command, toLocalDate: "2027-01-08" } }),
    (e) => e.status === 409,
  );
});
test("confirmation rejects stale state, forged previews, cross-user edits and unsupported skip", () => {
  const { confirm, base, command, preview } = draftConfirmationFixture();
  const input = {
    operationId: "safe",
    expectedRevision: base,
    previewHash: preview.previewHash,
    command,
  };
  assert.throws(
    () => confirm({ ...input, previewHash: "0".repeat(64) }),
    (e) => e.status === 409,
  );
  assert.throws(
    () => confirm({ ...input, expectedRevision: "0".repeat(64) }),
    (e) => e.status === 409,
  );
  assert.throws(
    () => confirm(input, "otherowner12345"),
    (e) => e.status === 404,
  );
  assert.throws(
    () =>
      confirm({
        ...input,
        command: { kind: "skip", contributionIdentity: command.contributionIdentity },
      }),
    (e) => e.status === 400,
  );
});
test("confirmation does not mutate historical sessions, hosted contributions or protected rest", () => {
  const { app, confirm, base, command, preview } = draftConfirmationFixture();
  const original = app.tables.get("paideuo_scheduled_sessions")[0];
  const row = app.tables.get("paideuo_v2_contributions")[0];
  row.set("state", "published");
  assert.throws(
    () =>
      confirm({
        operationId: "reject-hosted",
        expectedRevision: base,
        previewHash: preview.previewHash,
        command,
      }),
    (e) => e.status === 409,
  );
  assert.equal(row.get("planned_local_date"), "");
  assert.equal(original.get("status"), "completed");
  assert.equal(app.tables.get("paideuo_v2_revisions").length, 1);
});

const { exportDraft, importDraft, normalize } = require("./program-model-v2-interchange.cjs");
test("nine-day multi-track V2 model round-trips without weekly flattening", () => {
  const { app } = setup();
  const model = graph();
  assert.equal(draft(makeEvent(app, undefined, model, "draft-interchange")).status, 201);
  const exported = exportDraft(makeEvent(app));
  assert.equal(exported.status, 200);
  assert.equal(exported.data.schemaVersion, 2);
  assert.deepEqual(exported.data.model, model);
  assert.equal(exported.data.model.cycles[0].durationDays, 9);
  assert.equal(exported.data.model.tracks.length, 2);
  const destination = "importtarget1234";
  const program = new Record(
    { name: "paideuo_programs" },
    {
      owner: "owner123456789",
      status: "active",
    },
  );
  program.id = destination;
  app.save(program);
  const targetEvent = {
    ...makeEvent(app),
    request: { pathValue: () => destination },
    requestInfo: () => ({
      body: {
        operationId: "import-v2-first",
        document: exported.data,
      },
    }),
  };
  assert.equal(importDraft(targetEvent).status, 201);
  assert.equal(importDraft(targetEvent).status, 200);
  const imported = read(targetEvent).data;
  assert.equal(imported.cycles[0].duration_days, 9);
  assert.equal(imported.tracks.length, 2);
  assert.equal(imported.contributions.length, 1);
  assert.equal(imported.relative_days.find((d) => d.day_index === 3).protected_rest, true);
});
test("interchange rejects content tampering, unknown fields and invalid source graph", () => {
  const { app } = setup();
  draft(makeEvent(app, undefined, graph(), "draft-interchange-hash"));
  const document = exportDraft(makeEvent(app)).data;
  const changed = JSON.parse(JSON.stringify(document));
  changed.model.cycles[0].durationDays = 7;
  assert.throws(() => normalize(changed, "destination"), /hash/i);
  const unknown = { ...document, unknown: true };
  assert.throws(() => normalize(unknown, "destination"), /envelope/i);
  const wrong = { ...document, sourceProgramKey: "other" };
  assert.throws(() => normalize(wrong, "destination"), /envelope/i);
});
test("interchange export fails closed after draft revisions or foreign owner", () => {
  const { app } = setup();
  draft(makeEvent(app, undefined, graph(), "draft-interchange-revision"));
  const revision = new Record(
    { name: "paideuo_v2_revisions" },
    {
      owner: "owner123456789",
      program: programId,
      kind: "structure_edit",
    },
  );
  app.save(revision);
  assert.throws(
    () => exportDraft(makeEvent(app)),
    (error) => error.status === 409,
  );
  assert.throws(
    () => exportDraft(makeEvent(app, "other-owner")),
    (error) => error instanceof NotFoundError,
  );
});

const v2Mcp = require("./mcp-v2-program.cjs");
test("V2 MCP exports and imports an independent nine-day source graph", () => {
  const { app } = setup();
  const input = graph();
  assert.equal(draft(makeEvent(app, undefined, input, "v2-mcp-source")).status, 201);
  const principal = { ownerId: "owner123456789" };
  const args = { programId };
  const exported = v2Mcp.run(makeEvent(app), principal, "export_v2_program_draft", args);
  assert.equal(exported.status, 200);
  assert.deepEqual(exported.value.model, input);
  assert.equal(exported.value.model.tracks[1].temporalBasis, "calendar_relative");
  const target = "target123456789";
  const p = new Record(
    { name: "paideuo_programs" },
    {
      owner: principal.ownerId,
      status: "active",
    },
  );
  p.id = target;
  app.save(p);
  const request = {
    programId: target,
    operationId: "v2-mcp-import-one",
    document: exported.value,
  };
  const imported = v2Mcp.run(makeEvent(app), principal, "import_v2_program_draft", request);
  assert.equal(imported.status, 201);
  assert.equal(
    v2Mcp.run(makeEvent(app), principal, "import_v2_program_draft", request).status,
    200,
  );
  const actual = v2Mcp.run(
    {
      ...makeEvent(app),
    },
    principal,
    "get_v2_program_graph",
    { programId: target },
  );
  assert.equal(actual.status, 200);
  assert.equal(actual.value.cycles[0].duration_days, 9);
  assert.equal(actual.value.tracks.length, 2);
  assert.equal(actual.value.contributions.length, 1);
  assert.equal(actual.value.relative_days.find((d) => d.day_index === 3).protected_rest, true);
});
test("V2 MCP rejects invalid program IDs, extra fields and cross-owner reads", () => {
  const { app } = setup();
  const principal = { ownerId: "owner123456789" };
  assert.throws(
    () =>
      v2Mcp.run(makeEvent(app), principal, "get_v2_program_graph", { programId: "../../program" }),
    /Invalid V2 MCP/,
  );
  assert.throws(
    () =>
      v2Mcp.run(makeEvent(app), principal, "get_v2_program_graph", { programId, unexpected: 1 }),
    /Invalid V2 MCP/,
  );
  assert.throws(
    () =>
      v2Mcp.run(makeEvent(app), { ownerId: "other-owner" }, "get_v2_program_graph", { programId }),
    (error) => error instanceof NotFoundError,
  );
});

const { audit: auditV2RevisionState } = require("./program-model-v2-revision-export.cjs");
test("revision-state audit preserves nine-day graph and is never importable", () => {
  const { app } = setup();
  draft(makeEvent(app, undefined, graph(), "audit-source"));
  const state = auditV2RevisionState(snapshot(app, programId, "owner123456789"), programId);
  assert.equal(state.schemaVersion, 2);
  assert.equal(state.importable, false);
  assert.equal(state.revisionCount, 1);
  assert.equal(state.model.cycles[0].durationDays, 9);
  assert.equal(state.model.tracks.length, 2);
  assert.equal(state.executionEnabled, false);
  assert.match(state.stateHash, /^[a-f0-9]{64}$/);
});
test("revision-state audit tracks confirmed moves and rejects divergent rows", () => {
  const { app } = setup();
  draft(makeEvent(app, undefined, graph(), "audit-move"));
  const [row] = app.tables.get("paideuo_v2_contributions");
  const key = "primary:climb:1";
  const before = "2027-01-06",
    after = "2027-01-08";
  row.set("original_local_date", before);
  row.set("planned_local_date", after);
  const revision = new Record(
    { name: "paideuo_v2_revisions" },
    {
      owner: "owner123456789",
      program: programId,
      operation_id: "confirmed-move",
      request_hash: "b".repeat(64),
      kind: "reschedule",
      before_state: {
        recordId: row.id,
        identity: key,
        plannedLocalDate: before,
        state: "draft",
      },
      after_state: {
        changes: [
          {
            identity: key,
            before: { plannedLocalDate: before },
            after: { plannedLocalDate: after },
          },
        ],
        after: { recordId: row.id, identity: key, plannedLocalDate: after, state: "draft" },
      },
    },
  );
  app.save(revision);
  const source = snapshot(app, programId, "owner123456789");
  const state = auditV2RevisionState(source, programId);
  assert.equal(state.revisionCount, 2);
  assert.equal(state.receipts[0].afterLocalDate, after);
  assert.equal(state.model.contributions[0].plannedLocalDate, after);
  row.set("planned_local_date", "2027-01-09");
  assert.throws(
    () => auditV2RevisionState(snapshot(app, programId, "owner123456789"), programId),
    (error) => error.status === 409,
  );
});
test("revision-state audit refuses unsupported history and non-draft evidence", () => {
  const { app } = setup();
  draft(makeEvent(app, undefined, graph(), "audit-block"));
  const source = snapshot(app, programId, "owner123456789");
  source.revisions.push({ ...source.revisions[0], kind: "publication" });
  assert.throws(
    () => auditV2RevisionState(source, programId),
    (error) => error.status === 409,
  );
  source.revisions.pop();
  source.contributions[0].state = "published";
  assert.throws(
    () => auditV2RevisionState(source, programId),
    (error) => error.status === 409,
  );
});

const {
  exportTransfer,
  importTransfer,
  validate: validateTransfer,
} = require("./program-model-v2-revision-transfer.cjs");
const { serialize: serializeV2Transfer } = require("./program-model-v2-domain.cjs");
const sourceWithConfirmedMove = (model = graph(), move = true) => {
  const { app } = setup();
  draft(makeEvent(app, undefined, model, "transfer-source"));
  app.save(
    new Record(
      { name: "paideuo_v2_schedule_anchors" },
      {
        owner: "owner123456789",
        program: programId,
        start_local_date: "2027-01-01",
        end_local_date: "2027-01-09",
        timezone: "America/New_York",
        revision: 1,
      },
    ),
  );
  if (!move) return { app };
  const [row] = app.tables.get("paideuo_v2_contributions");
  const before = "2027-01-06",
    after = "2027-01-08",
    key = "primary:climb:1";
  row.set("original_local_date", before);
  row.set("planned_local_date", after);
  app.save(
    new Record(
      { name: "paideuo_v2_revisions" },
      {
        owner: "owner123456789",
        program: programId,
        operation_id: "move-source",
        request_hash: "b".repeat(64),
        kind: "reschedule",
        before_state: { recordId: row.id, identity: key, plannedLocalDate: before, state: "draft" },
        after_state: {
          changes: [
            {
              identity: key,
              before: { plannedLocalDate: before },
              after: { plannedLocalDate: after },
            },
          ],
          after: { recordId: row.id, identity: key, plannedLocalDate: after, state: "draft" },
        },
      },
    ),
  );
  return { app };
};
test("audited nine-day revision transfer recreates anchor and reschedule evidence atomically", () => {
  const { app } = sourceWithConfirmedMove();
  const source = exportTransfer(makeEvent(app)).data;
  assert.equal(source.kind, "v2_program_revision_transfer");
  assert.equal(source.receipts.length, 1);
  assert.equal(source.anchor.timezone, "America/New_York");
  const target = "target123456789";
  const destination = new Record(
    { name: "paideuo_programs" },
    {
      owner: "owner123456789",
      status: "draft",
    },
  );
  destination.id = target;
  app.save(destination);
  const request = {
    ...makeEvent(app),
    request: { pathValue: () => target },
    requestInfo: () => ({ body: { operationId: "transfer-target", document: source } }),
  };
  const result = importTransfer(request);
  assert.equal(result.status, 201);
  assert.equal(result.data.revisionCount, 2);
  assert.equal(result.data.executionEnabled, false);
  const replay = importTransfer(request);
  assert.equal(replay.status, 200);
  assert.equal(replay.data.replayed, true);
  const persisted = snapshot(app, target, "owner123456789");
  assert.equal(persisted.cycles[0].duration_days, 9);
  assert.equal(persisted.tracks.length, 2);
  assert.equal(persisted.contributions[0].planned_local_date, "2027-01-08");
  assert.equal(persisted.relative_days.find((d) => d.day_index === 3).protected_rest, true);
  const targetRevisions = app.tables
    .get("paideuo_v2_revisions")
    .filter((r) => r.get("program") === target);
  assert.equal(targetRevisions.length, 2);
  assert.equal(targetRevisions[1].get("after_state").sourceProvenance.operationId, "move-source");
  assert.notEqual(targetRevisions[1].getString("operation_id"), "move-source");
  assert.notEqual(
    targetRevisions[1].get("before_state").recordId,
    source.initialModel.contributions[0].persistedId,
  );
  const targetAnchor = app.tables
    .get("paideuo_v2_schedule_anchors")
    .find((r) => r.get("program") === target);
  assert.equal(targetAnchor.getString("start_local_date"), "2027-01-01");
  assert.equal(targetAnchor.getString("end_local_date"), "2027-01-09");
});
test("revision transfer rejects tampering, broken move chains and conflicting targets", () => {
  const { app } = sourceWithConfirmedMove();
  const source = exportTransfer(makeEvent(app)).data;
  const target = "target123456789";
  const bad = {
    ...source,
    finalPlacements: [
      {
        contributionIdentity: "primary:climb:1",
        plannedLocalDate: "2027-01-07",
      },
    ],
  };
  assert.throws(() => validateTransfer(bad, target), /hash/i);
  bad.transferHash = $security.sha256(
    serializeV2Transfer({
      sourceProgramKey: bad.sourceProgramKey,
      initialModel: bad.initialModel,
      anchor: bad.anchor,
      receipts: bad.receipts,
      finalPlacements: bad.finalPlacements,
    }),
  );
  assert.throws(() => validateTransfer(bad, target), /placement/i);
  const destination = new Record(
    { name: "paideuo_programs" },
    {
      owner: "owner123456789",
      status: "active",
    },
  );
  destination.id = target;
  app.save(destination);
  app.save(
    new Record(
      { name: "paideuo_v2_revisions" },
      {
        owner: "owner123456789",
        program: target,
        kind: "structure_edit",
        operation_id: "another-operation",
      },
    ),
  );
  assert.throws(
    () =>
      importTransfer({
        ...makeEvent(app),
        request: { pathValue: () => target },
        requestInfo: () => ({ body: { operationId: "transfer-target", document: source } }),
      }),
    (error) => error.status === 409,
  );
});
test("revision transfer refuses to export unmodeled availability and composition state", () => {
  const { app } = sourceWithConfirmedMove();
  app.save(
    new Record(
      { name: "paideuo_v2_availability" },
      {
        owner: "owner123456789",
        program: programId,
      },
    ),
  );
  assert.throws(
    () => exportTransfer(makeEvent(app)),
    (error) => error.status === 409,
  );
});

test("V2 revision state returns not found for legacy programs with no V2 draft", () => {
  const { app } = setup();
  const { read: readRevisionState } = require("./program-model-v2-revision-export.cjs");
  assert.throws(
    () => readRevisionState(makeEvent(app)),
    (error) => error instanceof NotFoundError,
  );
});

test("configured revision transfer retains mixed-rhythm availability and bindings, with new target authority", () => {
  const model = graph();
  model.tracks[0].prescriptionRules = [
    {
      key: "climb",
      version: 1,
      when: { dayIndex: 6 },
      snapshot: model.contributions[0].prescriptionSnapshot,
    },
  ];
  model.tracks[1].recurrence.weekdays = [3];
  model.tracks[1].prescriptionRules = [
    { key: "strength", version: 1, when: { weekday: 3 }, snapshot: { title: "Strength" } },
  ];
  const { app } = sourceWithConfirmedMove(model, false);
  const saveAvailability = require("./program-model-v2-availability-api.cjs").save;
  const saveComposition = require("./program-model-v2-composition-api.cjs").save;
  const spec = {
    timezone: "America/New_York",
    weekly: [
      {
        weekday: 3,
        windows: [
          {
            key: "wednesday",
            start: "07:00",
            end: "10:00",
            capacityMinutes: 120,
            equipment: ["wall"],
          },
        ],
      },
    ],
    exceptions: [],
  };
  const bindings = [
    {
      contributionIdentity: "primary:climb:1",
      mode: "host",
      windowKey: "wednesday",
      durationMinutes: 60,
      equipment: ["wall"],
      order: 0,
    },
    {
      contributionIdentity: "sat:strength:1",
      mode: "attach",
      hostIdentity: "primary:climb:1",
      durationMinutes: 30,
      equipment: [],
      order: 1,
    },
  ];
  const input = (body) => ({ ...makeEvent(app), requestInfo: () => ({ body }) });
  assert.equal(
    saveAvailability(input({ operationId: "availability-source", expectedRevision: 0, spec }))
      .status,
    201,
  );
  assert.equal(
    saveComposition(input({ operationId: "composition-source", expectedRevision: 0, bindings }))
      .status,
    201,
  );
  const document = exportTransfer(makeEvent(app)).data;
  const principal = { ownerId: "owner123456789" };
  const schema = v2Mcp.tools.find((tool) => tool.name === "import_v2_program_revision_transfer")
    .inputSchema.properties.document;
  assert.equal(schema.additionalProperties, false);
  assert.ok(schema.properties.configuration && schema.properties.phasePlan);
  assert.deepEqual(
    v2Mcp.run(makeEvent(app), principal, "export_v2_program_revision_transfer", { programId })
      .value,
    document,
  );
  assert.throws(
    () => exportDraft(makeEvent(app)),
    (error) => error.status === 409,
  );
  assert.deepEqual(document.configuration, { availability: spec, compositionBindings: bindings });
  const target = "target123456789";
  const destination = new Record(
    { name: "paideuo_programs" },
    { owner: "owner123456789", status: "draft" },
  );
  destination.id = target;
  app.save(destination);
  const request = {
    ...input({ operationId: "transfer-configured", document }),
    request: { pathValue: () => target },
  };
  const result = importTransfer(request);
  assert.equal(result.status, 201);
  assert.equal(result.data.configurationImported, true);
  assert.equal(result.data.revisionCount, 2);
  assert.equal(result.data.executionEnabled, false);
  assert.equal(
    v2Mcp.run(makeEvent(app), principal, "import_v2_program_revision_transfer", {
      programId: target,
      operationId: "transfer-configured",
      document,
    }).value.replayed,
    true,
  );
  const targetRead = { ...makeEvent(app), request: request.request };
  const targetDoc = exportTransfer(targetRead).data;
  const reviewed = require("./program-model-v2-revision-export.cjs").read(targetRead).data;
  assert.equal(reviewed.receipts.length, reviewed.revisionCount - 1);
  assert.deepEqual(reviewed.configuration, targetDoc.configuration);
  assert.deepEqual(targetDoc.configuration, document.configuration);
  assert.deepEqual(targetDoc.finalPlacements, document.finalPlacements);
  const targetBinding = app.tables
    .get("paideuo_v2_composition_bindings")
    .find((r) => r.get("program") === target);
  assert.equal(targetBinding.getInt("revision"), 1);
  const record = app.tables.get("paideuo_v2_availability").find((r) => r.get("program") === target);
  assert.notEqual(record.getString("operation_id"), "availability-source");
  const changed = structuredClone(document);
  changed.configuration.availability.weekly[0].windows[0].capacityMinutes = 119;
  assert.throws(() => validateTransfer(changed, target), /hash/i);
  targetBinding.set("bindings", []);
  assert.throws(
    () => exportTransfer(targetRead),
    (e) => e.status === 409,
  );
});
