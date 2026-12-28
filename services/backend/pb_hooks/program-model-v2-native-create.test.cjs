/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
global.__hooks = __dirname;
global.$security = { sha256: (value) => createHash("sha256").update(value).digest("hex") };
global.BadRequestError = class extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
};
global.ApiError = class extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
};
global.NotFoundError = class extends Error {};
let next = 0;
global.Record = class {
  constructor(collection, values) {
    this.collection = collection.name;
    this.values = { ...values };
    this.id = String(++next).padStart(15, "0");
  }
  get(key) {
    return this.values[key];
  }
  getString(key) {
    const value = this.get(key);
    return value == null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
  }
  getBool(key) {
    return this.get(key) === true;
  }
  getInt(key) {
    return Number(this.get(key) ?? 0);
  }
  set(key, value) {
    this.values[key] = value;
  }
};
const { create, isNativeCreated } = require("./program-model-v2-native-create.cjs");
const input = {
  name: "Winter Capacity",
  objective: "Build capacity",
  startLocalDate: "2027-01-01",
  timezone: "America/New_York",
  microcycleDays: 9,
  repeatCount: 2,
  operationId: "00000000-0000-4000-8000-000000000001",
};
const setup = () => {
  const tables = new Map();
  const table = (name) => {
    if (!tables.has(name)) tables.set(name, []);
    return tables.get(name);
  };
  const app = {
    hasTable: () => true,
    findCollectionByNameOrId: (name) => ({ name }),
    findRecordsByFilter: (name, _filter, _sort, _limit, _offset, params) =>
      table(name).filter(
        (row) =>
          (!params.owner || row.getString("owner") === params.owner) &&
          (!params.id || row.id === params.id) &&
          (!params.programId ||
            (name === "paideuo_programs" ? row.id : row.getString("program")) ===
              params.programId) &&
          (!params.operationId || row.getString("operation_id") === params.operationId) &&
          (!params.definitionId || row.getString("definition_id") === params.definitionId),
      ),
    findRecordById: (name, id) => table(name).find((row) => row.id === id),
    delete(row) {
      tables.set(
        row.collection,
        table(row.collection).filter((r) => r !== row),
      );
    },
    save(row) {
      if (row.collection === app.failTable) throw Error("injected save failure");
      if (!table(row.collection).includes(row)) table(row.collection).push(row);
    },
    runInTransaction(fn) {
      const backup = new Map([...tables].map(([name, rows]) => [name, [...rows]]));
      const values = new Map(
        [...tables.values()].flat().map((row) => [row, structuredClone(row.values)]),
      );
      try {
        fn(app);
      } catch (error) {
        for (const [row, fields] of values) row.values = fields;
        tables.clear();
        for (const [name, rows] of backup) tables.set(name, rows);
        throw error;
      }
    },
  };
  const call = (body = input, owner = "owner1") =>
    create({
      app,
      auth: { id: owner },
      requestInfo: () => ({ body }),
      json: (status, data) => ({ status, data }),
    });
  return { app, table, call };
};
test("native creation atomically creates only a real repeated microcycle and authoritative horizon", () => {
  const f = setup(),
    created = f.call();
  assert.equal(created.status, 201);
  const id = created.data.id;
  assert.equal(created.data.anchor.startLocalDate, "2027-01-01");
  assert.equal(created.data.anchor.endLocalDate, "2027-01-18");
  assert.equal(created.data.anchor.revision, 1);
  assert.equal(f.table("paideuo_programs")[0].getString("status"), "draft");
  assert.equal(f.table("paideuo_v2_cycles")[0].getInt("duration_days"), 9);
  assert.deepEqual(
    f
      .table("paideuo_v2_cycle_instances")
      .map((row) => [row.getInt("start_relative_day"), row.getInt("end_relative_day_exclusive")]),
    [
      [1, 10],
      [10, 19],
    ],
  );
  for (const name of [
    "paideuo_v2_tracks",
    "paideuo_v2_relative_days",
    "paideuo_v2_contributions",
    "paideuo_program_schedules",
    "paideuo_scheduled_sessions",
    "paideuo_v2_published_executions",
    "paideuo_v2_native_authority",
    "paideuo_v2_execution_results",
  ])
    assert.equal(f.table(name).length, 0, name);
  assert.equal(isNativeCreated(f.app, id, "owner1"), true);
  assert.equal(isNativeCreated(f.app, id, "owner2"), false);
});
test("identical retry returns original ID, changed request conflicts, and owners are independent", () => {
  const f = setup(),
    first = f.call();
  const replay = f.call();
  assert.equal(replay.status, 200);
  assert.equal(replay.data.id, first.data.id);
  assert.equal(replay.data.replayed, true);
  assert.equal(f.table("paideuo_programs").length, 1);
  assert.throws(() => f.call({ ...input, objective: "different" }), { status: 409 });
  assert.throws(
    () =>
      f.call({
        ...input,
        name: " winter capacity ",
        operationId: "00000000-0000-4000-8000-000000000002",
      }),
    { status: 400 },
  );
  assert.notEqual(f.call(input, "owner2").data.id, first.data.id);
  assert.equal(f.table("paideuo_programs").length, 2);
});
test("invalid civil dates, timezone, horizon, metadata or operation identity leave no records", () => {
  const f = setup();
  for (const patch of [
    { name: " " },
    { startLocalDate: "2027-02-29" },
    { timezone: "Invalid/Timezone" },
    { timezone: "Local" },
    { microcycleDays: 0 },
    { repeatCount: 520, microcycleDays: 365 },
    { operationId: "bad" },
    { owner: "owner2" },
    { startLocalDate: "9999-12-31" },
  ])
    assert.throws(() => f.call({ ...input, ...patch }), { status: 400 });
  assert.equal(f.table("paideuo_programs").length, 0);
});
test("anchor write or source write failure rolls back the entire native program", () => {
  for (const name of ["paideuo_v2_cycle_instances", "paideuo_v2_schedule_anchors"]) {
    const f = setup();
    f.app.failTable = name;
    assert.throws(() => f.call(), /injected save failure/);
    for (const table of [
      "paideuo_programs",
      "paideuo_v2_cycles",
      "paideuo_v2_cycle_instances",
      "paideuo_v2_revisions",
      "paideuo_v2_schedule_anchors",
    ])
      assert.equal(f.table(table).length, 0);
    f.app.failTable = "";
    assert.equal(f.call().status, 201);
  }
});
test("native creation never treats a malformed or changed receipt as a fresh request", () => {
  const f = setup(),
    first = f.call();
  f.table("paideuo_v2_revisions")[0].set("request_hash", "corrupt");
  assert.throws(() => f.call(), { status: 409 });
  assert.equal(f.table("paideuo_programs").length, 1);
  assert.equal(isNativeCreated(f.app, first.data.id, "owner1"), true);
});

test("V1-only schema repair remains writable but partial V2 schemas fail closed", () => {
  const f = setup();
  f.app.hasTable = () => false;
  f.app.findRecordsByFilter = () => {
    throw Error("missing table must not be queried");
  };
  assert.equal(isNativeCreated(f.app, "legacy", "owner1"), false);
  f.app.hasTable = (name) => name === "paideuo_v2_revisions";
  assert.throws(() => isNativeCreated(f.app, "legacy", "owner1"), { status: 409 });
  f.app.hasTable = (name) => name === "paideuo_v2_schedule_anchors";
  assert.throws(() => isNativeCreated(f.app, "legacy", "owner1"), { status: 409 });
  f.app.hasTable = () => true;
  assert.throws(() => isNativeCreated(f.app, "legacy", "owner1"), /missing table/);
});

const hierarchy = require("./program-model-v2-cycle-structure.cjs");
const { snapshot } = require("./program-model-v2.cjs");
const { audit } = require("./program-model-v2-revision-export.cjs");
const hierarchyEvent = (f, id, body, owner = "owner1") => ({
  app: f.app,
  auth: { id: owner },
  request: { pathValue: () => id },
  requestInfo: () => ({ body }),
  json: (status, data) => ({ status, data }),
});
const hierarchyCommand = { mesocycleKey: "capacity", macrocycleKey: "season" };
test("native hierarchy preview and atomic confirmation preserve existing identities and anchor", () => {
  const f = setup(),
    id = f.call().data.id,
    initial = snapshot(f.app, id, "owner1");
  const preview = hierarchy.preview(hierarchyEvent(f, id, hierarchyCommand)).data;
  assert.equal(preview.durationDays, 18);
  assert.deepEqual(snapshot(f.app, id, "owner1"), initial);
  const request = {
    ...hierarchyCommand,
    previewHash: preview.previewHash,
    operationId: "hierarchy:00000000-0000-4000-8000-000000000001",
  };
  assert.throws(
    () => hierarchy.confirm(hierarchyEvent(f, id, { ...request, previewHash: "0".repeat(64) })),
    { status: 409 },
  );
  assert.throws(
    () => hierarchy.preview(hierarchyEvent(f, id, hierarchyCommand, "owner2")),
    NotFoundError,
  );
  const confirmed = hierarchy.confirm(hierarchyEvent(f, id, request));
  assert.equal(confirmed.status, 200);
  const current = snapshot(f.app, id, "owner1");
  const read = audit(current, id);
  assert.equal(read.revisionCount, 2);
  assert.equal(read.model.cycles.find((c) => c.kind === "micro").parentKey, "capacity");
  assert.equal(read.model.cycles.find((c) => c.kind === "meso").parentKey, "season");
  assert.deepEqual(
    current.cycle_instances
      .filter((i) => initial.cycle_instances.some((r) => r.id === i.id))
      .map((i) => [i.id, i.start_relative_day, i.end_relative_day_exclusive]),
    initial.cycle_instances.map((i) => [i.id, i.start_relative_day, i.end_relative_day_exclusive]),
  );
  assert.equal(current.cycles.find((c) => c.kind === "micro").id, initial.cycles[0].id);
  assert.equal(hierarchy.confirm(hierarchyEvent(f, id, request)).data.replayed, true);
  assert.throws(
    () => hierarchy.confirm(hierarchyEvent(f, id, { ...request, mesocycleKey: "different" })),
    { status: 409 },
  );
  assert.throws(() => hierarchy.preview(hierarchyEvent(f, id, hierarchyCommand)), { status: 409 });
});
test("cycle hierarchy rollback and tampering are rejected", () => {
  const f = setup(),
    id = f.call().data.id,
    initial = snapshot(f.app, id, "owner1");
  const preview = hierarchy.preview(hierarchyEvent(f, id, { mesocycleKey: "capacity" })).data;
  const request = {
    mesocycleKey: "capacity",
    previewHash: preview.previewHash,
    operationId: "hierarchy:00000000-0000-4000-8000-000000000002",
  };
  f.app.failTable = "paideuo_v2_revisions";
  assert.throws(() => hierarchy.confirm(hierarchyEvent(f, id, request)), /injected save failure/);
  assert.deepEqual(snapshot(f.app, id, "owner1"), initial);
  f.app.failTable = "";
  hierarchy.confirm(hierarchyEvent(f, id, request));
  f.table("paideuo_v2_cycle_instances")[0].set("parent_instance", "");
  assert.throws(() => audit(snapshot(f.app, id, "owner1"), id), { status: 409 });
});

const dayAuthoring = require("./program-model-v2-relative-day-authoring.cjs");
const marked = (dayIndex, kind, protectedRest = false) => ({ dayIndex, kind, protectedRest });
const dayBody = (days) => ({ cycleKey: "initial-microcycle", days });
const dayRequest = (f, id, days, n) => {
  const command = dayBody(days);
  const p = dayAuthoring.preview(hierarchyEvent(f, id, command)).data;
  return {
    ...command,
    previewHash: p.previewHash,
    operationId: "relative-days:00000000-0000-4000-8000-" + String(n).padStart(12, "0"),
  };
};
test("relative-day edits are versioned across repeated microcycles and preserve retained row IDs", () => {
  const f = setup(),
    id = f.call().data.id;
  const hierarchyP = hierarchy.preview(hierarchyEvent(f, id, hierarchyCommand)).data;
  const hierarchyRequest = {
    ...hierarchyCommand,
    previewHash: hierarchyP.previewHash,
    operationId: "hierarchy:00000000-0000-4000-8000-000000000001",
  };
  hierarchy.confirm(hierarchyEvent(f, id, hierarchyRequest));
  const first = [marked(2, "training"), marked(4, "rest", true), marked(9, "mixed")];
  const preview = dayAuthoring.preview(hierarchyEvent(f, id, dayBody(first))).data;
  assert.equal(preview.affectedOccurrences, 6);
  assert.equal(preview.changes[1].firstDate, "2027-01-04");
  assert.equal(preview.changes[1].lastDate, "2027-01-13");
  assert.equal(f.table("paideuo_v2_relative_days").length, 0);
  const req = dayRequest(f, id, first, 1);
  const competing = dayRequest(f, id, [marked(1, "training")], 2);
  assert.throws(
    () => dayAuthoring.confirm(hierarchyEvent(f, id, { ...req, previewHash: "0".repeat(64) })),
    { status: 409 },
  );
  assert.throws(
    () => dayAuthoring.preview(hierarchyEvent(f, id, dayBody(first), "owner2")),
    NotFoundError,
  );
  dayAuthoring.confirm(hierarchyEvent(f, id, req));
  const retained = f.table("paideuo_v2_relative_days").find((d) => d.getInt("day_index") === 4).id;
  assert.throws(() => dayAuthoring.confirm(hierarchyEvent(f, id, competing)), { status: 409 });
  const second = dayRequest(f, id, [marked(4, "rest"), marked(8, "rest", true)], 3);
  dayAuthoring.confirm(hierarchyEvent(f, id, second));
  assert.equal(
    f.table("paideuo_v2_relative_days").find((d) => d.getInt("day_index") === 4).id,
    retained,
  );
  assert.equal(f.table("paideuo_v2_relative_days").length, 2);
  const read = audit(snapshot(f.app, id, "owner1"), id);
  assert.equal(read.revisionCount, 4);
  assert.equal(read.relativeDaysEditable, true);
  assert.equal(read.model.relativeDays.find((d) => d.dayIndex === 8).protectedRest, true);
  assert.equal(dayAuthoring.confirm(hierarchyEvent(f, id, req)).data.replayed, true);
  assert.equal(hierarchy.confirm(hierarchyEvent(f, id, hierarchyRequest)).data.replayed, true);
  assert.equal(f.table("paideuo_v2_contributions").length, 0);
  assert.equal(f.table("paideuo_v2_published_executions").length, 0);
});
test("bare native relative day edits reject invalid types, roll back and detect forged persistence", () => {
  const f = setup(),
    id = f.call().data.id;
  for (const days of [
    [marked(10, "rest")],
    [marked(2, "training", true)],
    [marked(2, "rest"), marked(2, "mixed")],
    [],
  ]) {
    assert.throws(() => dayAuthoring.preview(hierarchyEvent(f, id, dayBody(days))), {
      status: 400,
    });
  }
  const request = dayRequest(f, id, [marked(1, "rest", true)], 4);
  dayAuthoring.confirm(hierarchyEvent(f, id, request));
  const before = snapshot(f.app, id, "owner1");
  const remove = dayRequest(f, id, [], 5);
  f.app.failTable = "paideuo_v2_revisions";
  assert.throws(() => dayAuthoring.confirm(hierarchyEvent(f, id, remove)), /injected save failure/);
  assert.deepEqual(snapshot(f.app, id, "owner1"), before);
  f.app.failTable = "";
  dayAuthoring.confirm(hierarchyEvent(f, id, remove));
  assert.equal(audit(snapshot(f.app, id, "owner1"), id).model.relativeDays.length, 0);
  const req = dayRequest(f, id, [marked(5, "training")], 6);
  dayAuthoring.confirm(hierarchyEvent(f, id, req));
  f.table("paideuo_v2_relative_days")[0].set("day_kind", "mixed");
  assert.throws(() => audit(snapshot(f.app, id, "owner1"), id), { status: 409 });
});

const workouts = require("./program-model-v2-workout-authoring.cjs");
const workout = (n, title, notes = "") => ({
  key: "session-00000000-0000-4000-8000-" + String(n).padStart(12, "0"),
  type: "workout",
  title,
  notes,
});
const workoutCommand = (dayIndex, list) => ({
  cycleKey: "initial-microcycle",
  dayIndex,
  workouts: list,
});
const workoutRequest = (f, id, cmd, n) => ({
  ...cmd,
  previewHash: workouts.preview(hierarchyEvent(f, id, cmd)).data.previewHash,
  operationId: "workouts:00000000-0000-4000-8000-" + String(n).padStart(12, "0"),
});
test("authored workouts remain unbound draft intentions with versioned order, edits and repeat dates", () => {
  const f = setup(),
    id = f.call().data.id;
  const h = hierarchy.preview(hierarchyEvent(f, id, hierarchyCommand)).data;
  const hr = {
    ...hierarchyCommand,
    previewHash: h.previewHash,
    operationId: "hierarchy:00000000-0000-4000-8000-000000000001",
  };
  hierarchy.confirm(hierarchyEvent(f, id, hr));
  const dr = dayRequest(
    f,
    id,
    [marked(2, "training"), marked(4, "rest", true), marked(7, "mixed"), marked(8, "rest")],
    1,
  );
  dayAuthoring.confirm(hierarchyEvent(f, id, dr));
  const original = snapshot(f.app, id, "owner1");
  const cmd = workoutCommand(2, [workout(1, "Limit bouldering"), workout(2, "Strength")]);
  const p = workouts.preview(hierarchyEvent(f, id, cmd)).data;
  assert.deepEqual([p.firstDate, p.lastDate, p.repeatCount], ["2027-01-02", "2027-01-11", 2]);
  assert.deepEqual(snapshot(f.app, id, "owner1"), original);
  const first = workoutRequest(f, id, cmd, 1),
    stale = workoutRequest(f, id, workoutCommand(7, [workout(3, "Mobility")]), 2);
  assert.throws(() => workouts.preview(hierarchyEvent(f, id, cmd, "owner2")), NotFoundError);
  workouts.confirm(hierarchyEvent(f, id, first));
  assert.throws(() => workouts.confirm(hierarchyEvent(f, id, stale)), { status: 409 });
  const second = workoutRequest(
    f,
    id,
    workoutCommand(2, [workout(2, "Strength", "Technique focus"), workout(1, "Bouldering")]),
    3,
  );
  workouts.confirm(hierarchyEvent(f, id, second));
  const read = audit(snapshot(f.app, id, "owner1"), id);
  assert.equal(read.relativeDaysEditable, false);
  assert.equal(read.workoutsEditable, true);
  assert.equal(read.revisionCount, 5);
  assert.deepEqual(
    read.model.relativeDays.find((d) => d.dayIndex === 2).prescriptions,
    second.workouts,
  );
  assert.equal(
    f.table("paideuo_v2_relative_days").find((d) => d.getInt("day_index") === 2).id,
    original.relative_days.find((d) => d.day_index === 2).id,
  );
  assert.equal(workouts.confirm(hierarchyEvent(f, id, first)).data.replayed, true);
  assert.equal(dayAuthoring.confirm(hierarchyEvent(f, id, dr)).data.replayed, true);
  assert.equal(hierarchy.confirm(hierarchyEvent(f, id, hr)).data.replayed, true);
  assert.throws(() => dayAuthoring.preview(hierarchyEvent(f, id, dayBody([marked(2, "rest")]))), {
    status: 409,
  });
  for (const table of [
    "paideuo_v2_tracks",
    "paideuo_v2_contributions",
    "paideuo_v2_published_executions",
    "paideuo_v2_native_authority",
    "paideuo_v2_execution_results",
  ])
    assert.equal(f.table(table).length, 0);
});
test("workout authoring rejects rest, unclassified days, unsafe binding, duplicates and tampering; failed receipts roll back", () => {
  const f = setup(),
    id = f.call().data.id;
  dayAuthoring.confirm(
    hierarchyEvent(
      f,
      id,
      dayRequest(f, id, [marked(2, "training"), marked(4, "rest", true), marked(8, "rest")], 1),
    ),
  );
  for (const cmd of [
    workoutCommand(4, [workout(1, "Climb")]),
    workoutCommand(8, [workout(1, "Climb")]),
    workoutCommand(3, [workout(1, "Climb")]),
    workoutCommand(2, [workout(1, " ")]),
    workoutCommand(2, [workout(1, "Climb"), workout(1, "Strength")]),
    workoutCommand(2, [{ ...workout(1, "Climb"), binding: { trackKey: "x", ruleKey: "y" } }]),
  ])
    assert.throws(() => workouts.preview(hierarchyEvent(f, id, cmd)), { status: 400 });
  const req = workoutRequest(f, id, workoutCommand(2, [workout(1, "Climb")]), 1);
  const original = snapshot(f.app, id, "owner1");
  f.app.failTable = "paideuo_v2_revisions";
  assert.throws(() => workouts.confirm(hierarchyEvent(f, id, req)), /injected save failure/);
  assert.deepEqual(snapshot(f.app, id, "owner1"), original);
  f.app.failTable = "";
  workouts.confirm(hierarchyEvent(f, id, req));
  const remove = workoutRequest(f, id, workoutCommand(2, []), 2);
  workouts.confirm(hierarchyEvent(f, id, remove));
  assert.equal(
    audit(snapshot(f.app, id, "owner1"), id).model.relativeDays.find((d) => d.dayIndex === 2)
      .prescriptions.length,
    0,
  );
  f.table("paideuo_v2_relative_days")
    .find((r) => r.getInt("day_index") === 2)
    .set("prescriptions", [workout(3, "Forged")]);
  assert.throws(() => audit(snapshot(f.app, id, "owner1"), id), { status: 409 });
});

test("MCP native authoring uses identical handlers, receipts and cross-channel replay", () => {
  const adapter = require("./mcp-v2-program.cjs");
  const f = setup(),
    principal = { ownerId: "owner1" };
  const mcp = (name, args, owner = principal) =>
    adapter.run({ app: f.app, auth: { id: "ignored" } }, owner, name, args).value;
  const created = mcp("create_native_program", input),
    id = created.id;
  assert.equal(f.call().data.id, id);
  assert.deepEqual(mcp("get_program_schedule_anchor", { programId: id }), created.anchor);
  const wrap = { programId: id, ...hierarchyCommand };
  const hp = mcp("preview_program_cycle_structure", wrap);
  assert.deepEqual(hp, hierarchy.preview(hierarchyEvent(f, id, hierarchyCommand)).data);
  const hr = {
    ...wrap,
    previewHash: hp.previewHash,
    operationId: "hierarchy:00000000-0000-4000-8000-000000000001",
  };
  mcp("confirm_program_cycle_structure", hr);
  const rest = { ...hr };
  delete rest.programId;
  assert.equal(hierarchy.confirm(hierarchyEvent(f, id, rest)).data.replayed, true);
  const d = { programId: id, ...dayBody([marked(2, "training"), marked(4, "rest", true)]) };
  const dp = mcp("preview_program_relative_days", d);
  const dr = {
    ...d,
    previewHash: dp.previewHash,
    operationId: "relative-days:00000000-0000-4000-8000-000000000001",
  };
  mcp("confirm_program_relative_days", dr);
  const cmd = workoutCommand(2, [workout(1, "Strength")]),
    args = { programId: id, ...cmd };
  const wp = mcp("preview_program_workouts", args);
  assert.deepEqual(wp, workouts.preview(hierarchyEvent(f, id, cmd)).data);
  const wr = {
    ...args,
    previewHash: wp.previewHash,
    operationId: "workouts:00000000-0000-4000-8000-000000000001",
  };
  mcp("confirm_program_workouts", wr);
  assert.equal(mcp("confirm_program_workouts", wr).replayed, true);
  const body = { ...wr };
  delete body.programId;
  assert.equal(workouts.confirm(hierarchyEvent(f, id, body)).data.replayed, true);
  assert.throws(() => mcp("preview_program_workouts", args, { ownerId: "other" }), NotFoundError);
  assert.throws(
    () => mcp("confirm_program_workouts", { ...wr, ownerId: "other" }),
    BadRequestError,
  );
  assert.throws(() => mcp("confirm_program_workouts", { ...wr, previewHash: "0".repeat(64) }), {
    status: 409,
  });
  assert.equal(audit(snapshot(f.app, id, "owner1"), id).revisionCount, 4);
  assert.equal(f.table("paideuo_v2_published_executions").length, 0);
});

const trackAuthoring = require("./program-model-v2-track-authoring.cjs");
const track = (n, name, workoutKeys) => ({
  key: "track-00000000-0000-4000-8000-" + String(n).padStart(12, "0"),
  name,
  workoutKeys,
});
const trackCommand = (tracks) => ({ cycleKey: "initial-microcycle", tracks });
const trackRequest = (f, id, cmd, n) => ({
  ...cmd,
  previewHash: trackAuthoring.preview(hierarchyEvent(f, id, cmd)).data.previewHash,
  operationId: "tracks:00000000-0000-4000-8000-" + String(n).padStart(12, "0"),
});
const seedTrackDraft = () => {
  const f = setup(),
    id = f.call().data.id;
  const dr = dayRequest(
    f,
    id,
    [marked(2, "training"), marked(4, "rest", true), marked(7, "mixed")],
    1,
  );
  dayAuthoring.confirm(hierarchyEvent(f, id, dr));
  const a = workout(1, "Climbing"),
    b = workout(2, "Strength"),
    c = workout(3, "Technique");
  const wr = workoutRequest(f, id, workoutCommand(2, [a, b]), 1);
  workouts.confirm(hierarchyEvent(f, id, wr));
  workouts.confirm(hierarchyEvent(f, id, workoutRequest(f, id, workoutCommand(7, [c]), 2)));
  return { f, id, dr, wr, a, b, c };
};
test("independent tracks preserve workout identities and create explicit recurrence rules without contributions", () => {
  const { f, id, dr, wr, a, b, c } = seedTrackDraft(),
    original = snapshot(f.app, id, "owner1");
  const first = trackCommand([track(1, "Climbing", [a.key, c.key]), track(2, "Strength", [b.key])]);
  const p = trackAuthoring.preview(hierarchyEvent(f, id, first)).data;
  assert.equal(p.boundWorkouts, 3);
  assert.equal(p.unboundWorkouts, 0);
  assert.equal(p.repeatCount, 2);
  assert.deepEqual(snapshot(f.app, id, "owner1"), original);
  const req = trackRequest(f, id, first, 1),
    stale = trackRequest(f, id, trackCommand([track(1, "Climbing", [a.key])]), 2);
  assert.throws(
    () => trackAuthoring.preview(hierarchyEvent(f, id, first, "owner2")),
    NotFoundError,
  );
  trackAuthoring.confirm(hierarchyEvent(f, id, req));
  const read = audit(snapshot(f.app, id, "owner1"), id);
  assert.equal(read.tracksEditable, true);
  assert.equal(read.workoutsEditable, true);
  const climb = read.model.tracks.find((t) => t.name === "Climbing");
  assert.deepEqual(climb.recurrence.dayIndices, [2, 7]);
  assert.deepEqual(
    climb.prescriptionRules.map((r) => r.key),
    [a.key, c.key],
  );
  assert.deepEqual(read.model.relativeDays.find((d) => d.dayIndex === 2).prescriptions[1].binding, {
    trackKey: first.tracks[1].key,
    ruleKey: b.key,
  });
  const projection = require("./program-model-v2-projection.cjs").projectSchedule({
    model: read.model,
    program: {
      key: id,
      startLocalDate: "2027-01-01",
      endLocalDate: "2027-01-18",
      timezone: "America/New_York",
    },
  });
  assert.equal(projection.relativeDayBindings.length, 6);
  assert.equal(projection.prescriptionContributions.length, 6);
  assert.equal(
    projection.conflicts.some((c) =>
      [
        "unbound_relative_day_prescription",
        "missing_bound_contribution",
        "ambiguous_bound_contribution",
      ].includes(c.code),
    ),
    false,
  );
  assert.throws(() => trackAuthoring.confirm(hierarchyEvent(f, id, stale)), { status: 409 });
  const climbId = f.table("paideuo_v2_tracks").find((t) => t.getString("name") === "Climbing").id;
  const changed = trackCommand([
    track(1, "Technique", [c.key]),
    track(2, "Strength", [a.key, b.key]),
  ]);
  trackAuthoring.confirm(hierarchyEvent(f, id, trackRequest(f, id, changed, 3)));
  const updated = f.table("paideuo_v2_tracks").find((t) => t.getString("name") === "Technique");
  assert.equal(updated.id, climbId);
  assert.equal(updated.getInt("revision"), 2);
  assert.equal(trackAuthoring.confirm(hierarchyEvent(f, id, req)).data.replayed, true);
  assert.equal(workouts.confirm(hierarchyEvent(f, id, wr)).data.replayed, true);
  assert.equal(dayAuthoring.confirm(hierarchyEvent(f, id, dr)).data.replayed, true);
  assert.deepEqual(
    snapshot(f.app, id, "owner1").relative_days.map((d) => d.id),
    original.relative_days.map((d) => d.id),
  );
  for (const table of [
    "paideuo_v2_contributions",
    "paideuo_v2_published_executions",
    "paideuo_v2_native_authority",
    "paideuo_v2_execution_results",
  ])
    assert.equal(f.table(table).length, 0, table);
  const clear = trackRequest(f, id, trackCommand([]), 4);
  trackAuthoring.confirm(hierarchyEvent(f, id, clear));
  const cleared = audit(snapshot(f.app, id, "owner1"), id);
  assert.equal(cleared.model.tracks.length, 0);
  assert.equal(
    cleared.model.relativeDays.find((d) => d.dayIndex === 2).prescriptions[0].binding,
    undefined,
  );
  assert.equal(cleared.tracksEditable, true);
  assert.equal(cleared.workoutsEditable, true);
});
test("track authoring rejects duplicate and unknown workouts, stale state, rollback and forged bindings; MCP agrees", () => {
  const { f, id, a, b } = seedTrackDraft();
  for (const cmd of [
    trackCommand([track(1, "A", [a.key]), track(2, "B", [a.key])]),
    trackCommand([track(1, "A", [workout(99, "Unknown").key])]),
    trackCommand([track(1, "A", [a.key]), track(2, "a", [b.key])]),
  ]) {
    assert.throws(() => trackAuthoring.preview(hierarchyEvent(f, id, cmd)), { status: 400 });
  }
  const cmd = trackCommand([track(1, "Climbing", [a.key])]),
    req = trackRequest(f, id, cmd, 1);
  const original = snapshot(f.app, id, "owner1");
  f.app.failTable = "paideuo_v2_revisions";
  assert.throws(() => trackAuthoring.confirm(hierarchyEvent(f, id, req)), /injected save failure/);
  assert.deepEqual(snapshot(f.app, id, "owner1"), original);
  f.app.failTable = "";
  const mcp = require("./mcp-v2-program.cjs");
  const call = (name, args) =>
    mcp.run({ app: f.app }, { ownerId: "owner1" }, name, { programId: id, ...args }).value;
  assert.deepEqual(
    call("preview_program_tracks", cmd),
    trackAuthoring.preview(hierarchyEvent(f, id, cmd)).data,
  );
  assert.equal(call("confirm_program_tracks", req).replayed, false);
  assert.equal(trackAuthoring.confirm(hierarchyEvent(f, id, req)).data.replayed, true);
  assert.throws(() => workouts.preview(hierarchyEvent(f, id, workoutCommand(2, [a]))), {
    status: 409,
  });
  f.table("paideuo_v2_tracks")[0].set("priority", 99);
  assert.throws(() => audit(snapshot(f.app, id, "owner1"), id), { status: 409 });
  f.table("paideuo_v2_tracks")[0].set("priority", 0);
  const row = f.table("paideuo_v2_relative_days").find((d) => d.getInt("day_index") === 2);
  row.set("prescriptions", [a, b]);
  assert.throws(() => audit(snapshot(f.app, id, "owner1"), id), { status: 409 });
});

test("equal-length mesocycle grouping preserves all repeat identities, audits through track authoring and replays across MCP", () => {
  const f = setup(),
    created = f.call({ ...input, repeatCount: 4 }).data,
    id = created.id;
  const original = snapshot(f.app, id, "owner1");
  const invalid = [0, 3, 5, 1.5, null, "2"];
  for (const size of invalid) {
    assert.throws(
      () =>
        hierarchy.preview(
          hierarchyEvent(f, id, { ...hierarchyCommand, microcyclesPerMesocycle: size }),
        ),
      { status: 400 },
    );
  }
  const cmd = { ...hierarchyCommand, microcyclesPerMesocycle: 2 };
  const p = hierarchy.preview(hierarchyEvent(f, id, cmd)).data;
  assert.equal(p.microcycleCount, 4);
  assert.equal(p.mesocycleCount, 2);
  assert.equal(p.microcyclesPerMesocycle, 2);
  assert.equal(p.cycles.find((c) => c.kind === "meso").durationDays, 18);
  assert.deepEqual(snapshot(f.app, id, "owner1"), original);
  const req = {
    ...cmd,
    previewHash: p.previewHash,
    operationId: "hierarchy:00000000-0000-4000-8000-000000000005",
  };
  const mcp = require("./mcp-v2-program.cjs");
  const call = (name, args) =>
    mcp.run({ app: f.app }, { ownerId: "owner1" }, name, { programId: id, ...args }).value;
  assert.deepEqual(call("preview_program_cycle_structure", cmd), p);
  f.app.failTable = "paideuo_v2_revisions";
  assert.throws(() => call("confirm_program_cycle_structure", req), /injected save failure/);
  assert.deepEqual(snapshot(f.app, id, "owner1"), original);
  f.app.failTable = "";
  assert.equal(call("confirm_program_cycle_structure", req).replayed, false);
  const read = audit(snapshot(f.app, id, "owner1"), id);
  const containers = read.model.instances
    .filter((i) => i.cycleKey === "capacity")
    .sort((a, b) => a.ordinal - b.ordinal);
  assert.deepEqual(
    containers.map((i) => [i.key, i.startRelativeDay, i.endRelativeDayExclusive]),
    [
      ["capacity-1", 1, 19],
      ["capacity-2", 19, 37],
    ],
  );
  const after = snapshot(f.app, id, "owner1");
  assert.deepEqual(
    after.cycle_instances
      .filter((i) => original.cycle_instances.some((x) => x.id === i.id))
      .map((i) => [i.id, i.instance_key, i.start_relative_day, i.end_relative_day_exclusive]),
    original.cycle_instances.map((i) => [
      i.id,
      i.instance_key,
      i.start_relative_day,
      i.end_relative_day_exclusive,
    ]),
  );
  assert.deepEqual(
    read.model.instances
      .filter((i) => i.cycleKey === "initial-microcycle")
      .sort((a, b) => a.ordinal - b.ordinal)
      .map((i) => i.parentKey),
    ["capacity-1", "capacity-1", "capacity-2", "capacity-2"],
  );
  assert.equal(hierarchy.confirm(hierarchyEvent(f, id, req)).data.replayed, true);
  assert.throws(
    () => hierarchy.confirm(hierarchyEvent(f, id, { ...req, microcyclesPerMesocycle: 1 })),
    { status: 409 },
  );
  const dr = dayRequest(f, id, [marked(2, "training")], 1);
  dayAuthoring.confirm(hierarchyEvent(f, id, dr));
  const a = workout(1, "Climbing");
  workouts.confirm(hierarchyEvent(f, id, workoutRequest(f, id, workoutCommand(2, [a]), 1)));
  trackAuthoring.confirm(
    hierarchyEvent(f, id, trackRequest(f, id, trackCommand([track(1, "Climbing", [a.key])]), 1)),
  );
  const tracked = audit(snapshot(f.app, id, "owner1"), id);
  assert.equal(tracked.tracksEditable, true);
  const projection = require("./program-model-v2-projection.cjs").projectSchedule({
    model: tracked.model,
    program: {
      key: id,
      startLocalDate: created.anchor.startLocalDate,
      endLocalDate: created.anchor.endLocalDate,
      timezone: created.anchor.timezone,
    },
  });
  assert.equal(projection.relativeDayBindings.length, 4);
  assert.equal(projection.prescriptionContributions.length, 4);
  assert.equal(hierarchy.confirm(hierarchyEvent(f, id, req)).data.replayed, true);
  for (const table of [
    "paideuo_v2_contributions",
    "paideuo_v2_published_executions",
    "paideuo_v2_native_authority",
    "paideuo_v2_execution_results",
  ])
    assert.equal(f.table(table).length, 0, table);
  const micro = f
    .table("paideuo_v2_cycle_instances")
    .find((i) => i.getString("instance_key") === "initial-microcycle-3");
  const wrong = f
    .table("paideuo_v2_cycle_instances")
    .find((i) => i.getString("instance_key") === "capacity-1");
  micro.set("parent_instance", wrong.id);
  assert.throws(() => audit(snapshot(f.app, id, "owner1"), id), { status: 409 });
});

test("per-repeat workout selection is previewed, persisted, projected and replayed through the same track authority", () => {
  const { f, id, a, b, c } = seedTrackDraft();
  const base = trackCommand([track(1, "Climbing", [a.key, b.key, c.key])]);
  const originalRequest = trackRequest(f, id, base, 1);
  trackAuthoring.confirm(hierarchyEvent(f, id, originalRequest));
  const before = snapshot(f.app, id, "owner1");
  const changed = structuredClone(base);
  changed.tracks[0].repeatAssignments = [
    { workoutKey: a.key, ordinals: [1] },
    { workoutKey: c.key, ordinals: [2] },
  ];
  for (const repeats of [
    [{ workoutKey: a.key, ordinals: [] }],
    [{ workoutKey: a.key, ordinals: [3] }],
    [{ workoutKey: a.key, ordinals: [1, 1] }],
    [{ workoutKey: "unknown", ordinals: [1] }],
    [
      { workoutKey: a.key, ordinals: [1] },
      { workoutKey: a.key, ordinals: [2] },
    ],
  ]) {
    const invalid = structuredClone(base);
    invalid.tracks[0].repeatAssignments = repeats;
    assert.throws(() => trackAuthoring.preview(hierarchyEvent(f, id, invalid)), { status: 400 });
  }
  const preview = trackAuthoring.preview(hierarchyEvent(f, id, changed)).data;
  assert.deepEqual(snapshot(f.app, id, "owner1"), before);
  const request = {
    ...preview.command,
    previewHash: preview.previewHash,
    operationId: "tracks:00000000-0000-4000-8000-000000000008",
  };
  const mcp = require("./mcp-v2-program.cjs");
  const call = (name, args) =>
    mcp.run({ app: f.app }, { ownerId: "owner1" }, name, { programId: id, ...args }).value;
  assert.deepEqual(call("preview_program_tracks", changed), preview);
  f.app.failTable = "paideuo_v2_revisions";
  assert.throws(() => call("confirm_program_tracks", request), /injected save failure/);
  assert.deepEqual(snapshot(f.app, id, "owner1"), before);
  f.app.failTable = "";
  assert.equal(call("confirm_program_tracks", request).replayed, false);
  const after = snapshot(f.app, id, "owner1"),
    read = audit(after, id);
  assert.deepEqual(before.cycle_instances, after.cycle_instances);
  assert.equal(before.tracks[0].id, after.tracks[0].id);
  assert.deepEqual(read.model.tracks[0].exceptions, [{ kind: "omit", date: "2027-01-07" }]);
  const projection = require("./program-model-v2-projection.cjs").projectSchedule({
    model: read.model,
    program: {
      key: id,
      startLocalDate: "2027-01-01",
      endLocalDate: "2027-01-18",
      timezone: "America/New_York",
    },
  });
  assert.deepEqual(
    projection.relativeDayBindings.map((r) => [r.relativePrescriptionKey, r.date]).sort(),
    [
      [a.key, "2027-01-02"],
      [b.key, "2027-01-02"],
      [b.key, "2027-01-11"],
      [c.key, "2027-01-16"],
    ].sort(),
  );
  assert.equal(projection.prescriptionContributions.length, 4);
  assert.equal(
    projection.conflicts.some((c) => c.code.includes("bound_contribution")),
    false,
  );
  assert.equal(
    projection.unknown.some((c) => c.code === "unattributed_recurrence"),
    false,
  );
  assert.equal(trackAuthoring.confirm(hierarchyEvent(f, id, request)).data.replayed, true);
  assert.equal(trackAuthoring.confirm(hierarchyEvent(f, id, originalRequest)).data.replayed, true);
  const oldRule = read.model.tracks[0].prescriptionRules.find((r) => r.key === a.key);
  oldRule.when.ordinals = [2];
  assert.throws(
    () => require("./program-model-v2-domain.cjs").validateModelGraph(read.model),
    /active ordinals/,
  );
  for (const table of [
    "paideuo_v2_contributions",
    "paideuo_v2_published_executions",
    "paideuo_v2_native_authority",
    "paideuo_v2_execution_results",
  ])
    assert.equal(f.table(table).length, 0, table);
  const row = f.table("paideuo_v2_relative_days").find((d) => d.getInt("day_index") === 2);
  const prescriptions = structuredClone(row.get("prescriptions"));
  delete prescriptions[0].binding.activeOrdinals;
  row.set("prescriptions", prescriptions);
  assert.throws(() => audit(snapshot(f.app, id, "owner1"), id), { status: 409 });
});

test("empty tracks and atomic session edits preserve receipts and ownership across REST and MCP", () => {
  const f = setup(),
    id = f.call().data.id;
  dayAuthoring.confirm(
    hierarchyEvent(f, id, dayRequest(f, id, [marked(2, "training"), marked(4, "rest", true)], 1)),
  );
  const t = track(1, "Technique", []),
    empty = trackCommand([t]);
  const first = trackRequest(f, id, empty, 1);
  trackAuthoring.confirm(hierarchyEvent(f, id, first));
  const initial = audit(snapshot(f.app, id, "owner1"), id);
  assert.equal(initial.tracksEditable, true);
  assert.equal(initial.workoutsEditable, true);
  assert.deepEqual(initial.model.tracks[0].recurrence.dayIndices, []);
  const a = workout(1, "Board climbing"),
    cmd = {
      ...trackCommand([{ ...t, workoutKeys: [a.key] }]),
      dayEdit: { dayIndex: 2, workouts: [a] },
    };
  const request = trackRequest(f, id, cmd, 2),
    before = snapshot(f.app, id, "owner1");
  const mcp = require("./mcp-v2-program.cjs");
  const call = (name, args) =>
    mcp.run({ app: f.app }, { ownerId: "owner1" }, name, { programId: id, ...args }).value;
  assert.deepEqual(
    call("preview_program_tracks", cmd),
    trackAuthoring.preview(hierarchyEvent(f, id, cmd)).data,
  );
  f.app.failTable = "paideuo_v2_revisions";
  assert.throws(() => call("confirm_program_tracks", request), /injected save failure/);
  assert.deepEqual(snapshot(f.app, id, "owner1"), before);
  f.app.failTable = "";
  assert.equal(call("confirm_program_tracks", request).replayed, false);
  const stored = audit(snapshot(f.app, id, "owner1"), id);
  assert.equal(stored.model.tracks[0].prescriptionRules[0].key, a.key);
  assert.equal(stored.model.relativeDays[0].prescriptions[0].binding.trackKey, t.key);
  const updated = {
    ...cmd,
    dayEdit: { dayIndex: 2, workouts: [{ ...a, title: "Limit climbing" }] },
  };
  const edit = trackRequest(f, id, updated, 3);
  trackAuthoring.confirm(hierarchyEvent(f, id, edit));
  const after = audit(snapshot(f.app, id, "owner1"), id);
  assert.equal(after.model.tracks[0].prescriptionRules[0].snapshot.title, "Limit climbing");
  assert.equal(after.model.tracks[0].persistedId, stored.model.tracks[0].persistedId);
  assert.equal(call("confirm_program_tracks", request).replayed, true);
  assert.equal(trackAuthoring.confirm(hierarchyEvent(f, id, first)).data.replayed, true);
  assert.throws(
    () =>
      trackAuthoring.preview(
        hierarchyEvent(f, id, { ...updated, dayEdit: { dayIndex: 4, workouts: [a] } }),
      ),
    { status: 400 },
  );
  assert.throws(
    () => trackAuthoring.preview(hierarchyEvent(f, id, updated, "owner2")),
    NotFoundError,
  );
  const clear = { ...empty, dayEdit: { dayIndex: 2, workouts: [] } };
  trackAuthoring.confirm(hierarchyEvent(f, id, trackRequest(f, id, clear, 4)));
  assert.deepEqual(audit(snapshot(f.app, id, "owner1"), id).model.tracks[0].prescriptionRules, []);
  for (const table of [
    "paideuo_v2_contributions",
    "paideuo_v2_published_executions",
    "paideuo_v2_native_authority",
    "paideuo_v2_execution_results",
  ])
    assert.equal(f.table(table).length, 0, table);
});

const phased = require("./program-model-v2-phase-plan.cjs");
const details = {
  name: "Climbing Performance",
  objective: "Build capacity",
  startLocalDate: "2027-01-04",
  timezone: "America/New_York",
  operationId: "12345678-0000-4000-8000-000000000001",
};
const phaseCommand = { name: "Base", microcycleDays: 8, repeatCount: 4, startingPattern: "empty" };
const phaseCreate = (f) => phased.create(hierarchyEvent(f, "", details));
const append = (f, id, cmd, n) => {
  const p = phased.preview(hierarchyEvent(f, id, cmd)).data;
  const request = {
    ...cmd,
    previewHash: p.previewHash,
    operationId: "phase-append:12345678-0000-4000-8000-00000000000" + n,
  };
  return { request, state: phased.confirm(hierarchyEvent(f, id, request)).data };
};
test("details-only draft has no synthetic cycle or schedule anchor; independent phases append with real spans and identities", () => {
  const f = setup(),
    created = phaseCreate(f),
    id = created.data.id;
  assert.equal(phaseCreate(f).data.id, id);
  assert.equal(isNativeCreated(f.app, id, "owner1"), true);
  assert.deepEqual(phased.read(hierarchyEvent(f, id, {})).data.phases, []);
  assert.equal(phased.read(hierarchyEvent(f, id, {})).data.endLocalDate, null);
  assert.equal(f.table("paideuo_v2_cycles").length, 0);
  const first = append(f, id, phaseCommand, 1);
  assert.equal(first.state.endLocalDate, "2027-02-04");
  const ids = f.table("paideuo_v2_cycle_instances").map((r) => r.id);
  const second = append(
    f,
    id,
    { ...phaseCommand, name: "Build", microcycleDays: 9, repeatCount: 2 },
    2,
  );
  assert.equal(second.state.phases[1].startLocalDate, "2027-02-05");
  assert.equal(second.state.endLocalDate, "2027-02-22");
  assert.deepEqual(
    f
      .table("paideuo_v2_cycle_instances")
      .slice(0, ids.length)
      .map((r) => r.id),
    ids,
  );
  assert.equal(f.table("paideuo_v2_cycles").length, 4);
  assert.equal(phased.confirm(hierarchyEvent(f, id, first.request)).data.replayed, true);
  assert.equal(audit(snapshot(f.app, id, "owner1"), id).model.cycles.length, 4);
  for (const name of [
    "schedule_anchors",
    "execution_staging",
    "published_executions",
    "native_authority",
    "contributions",
  ])
    assert.equal(f.table("paideuo_v2_" + name).length, 0);
});
test("phase confirmation rejects stale preview, unauthorized writes, tampering and rollback; MCP uses the same command", () => {
  const f = setup(),
    id = phaseCreate(f).data.id;
  const stale = phased.preview(hierarchyEvent(f, id, phaseCommand)).data;
  const request = {
    ...phaseCommand,
    previewHash: stale.previewHash,
    operationId: "phase-append:12345678-0000-4000-8000-000000000009",
  };
  f.app.failTable = "paideuo_v2_cycle_instances";
  assert.throws(() => phased.confirm(hierarchyEvent(f, id, request)), /injected save failure/);
  assert.equal(f.table("paideuo_v2_cycles").length, 0);
  f.app.failTable = "";
  assert.throws(() => phased.confirm(hierarchyEvent(f, id, request, "owner2")), NotFoundError);
  append(f, id, { ...phaseCommand, name: "Different" }, 1);
  assert.throws(() => phased.confirm(hierarchyEvent(f, id, request)), { status: 409 });
  const mcp = require("./mcp-v2-program.cjs");
  const preview = mcp.run({ app: f.app }, { ownerId: "owner1" }, "preview_program_mesocycle", {
    programId: id,
    ...phaseCommand,
  });
  const result = mcp.run({ app: f.app }, { ownerId: "owner1" }, "confirm_program_mesocycle", {
    programId: id,
    ...phaseCommand,
    previewHash: preview.value.previewHash,
    operationId: request.operationId,
  });
  assert.equal(result.value.phases.length, 2);
  f.table("paideuo_v2_cycles")[0].set("duration_days", 999);
  assert.throws(() => phased.read(hierarchyEvent(f, id, {})), { status: 409 });
});
test("phase patterns persist canonical session bindings and independent day types before and after appending another phase", () => {
  const f = setup(),
    id = phaseCreate(f).data.id;
  append(f, id, phaseCommand, 1);
  const key = "session-12345678-0000-4000-8000-000000000001",
    track = "track-12345678-0000-4000-8000-000000000001";
  const cmd = {
    phaseKey: "phase-1",
    days: [
      {
        dayIndex: 1,
        kind: "training",
        protectedRest: false,
        workouts: [
          { key, type: "workout", title: "Technique", notes: "", trainingPeriod: "midday" },
        ],
      },
      { dayIndex: 2, kind: "rest", protectedRest: true, workouts: [] },
    ],
    tracks: [{ key: track, name: "Climbing", workoutKeys: [key] }],
  };
  const mcp = require("./mcp-v2-program.cjs"),
    principal = { ownerId: "owner1" };
  const p = mcp.run({ app: f.app }, principal, "preview_program_phase_pattern", {
    programId: id,
    ...cmd,
  }).value;
  const request = {
    ...cmd,
    previewHash: p.previewHash,
    operationId: "phase-pattern:12345678-0000-4000-8000-000000000001",
  };
  const result = phased.confirmPattern(hierarchyEvent(f, id, request)).data;
  assert.deepEqual(result.patterns["phase-1"].days, cmd.days);
  assert.equal(
    f.table("paideuo_v2_relative_days")[0].get("prescriptions")[0].binding.trackKey,
    track,
  );
  assert.equal(f.table("paideuo_v2_tracks")[0].getString("name"), "Climbing");
  const dayIds = f.table("paideuo_v2_relative_days").map((row) => row.id);
  const next = append(
    f,
    id,
    { ...phaseCommand, name: "Performance", microcycleDays: 9, repeatCount: 1 },
    2,
  );
  assert.equal(next.state.phases.length, 2);
  assert.deepEqual(next.state.patterns["phase-1"].days, cmd.days);
  assert.equal(phased.confirmPattern(hierarchyEvent(f, id, request)).data.replayed, true);
  const second = {
    phaseKey: "phase-2",
    days: [{ dayIndex: 9, kind: "rest", protectedRest: true, workouts: [] }],
    tracks: [],
  };
  const preview = mcp.run({ app: f.app }, principal, "preview_program_phase_pattern", {
    programId: id,
    ...second,
  }).value;
  const saved = mcp.run({ app: f.app }, principal, "confirm_program_phase_pattern", {
    programId: id,
    ...second,
    previewHash: preview.previewHash,
    operationId: "phase-pattern:12345678-0000-4000-8000-000000000002",
  }).value;
  assert.equal(saved.patterns["phase-2"].days[0].dayIndex, 9);
  assert.deepEqual(
    f
      .table("paideuo_v2_relative_days")
      .slice(0, 2)
      .map((r) => r.id),
    dayIds,
  );
  assert.equal(audit(snapshot(f.app, id, "owner1"), id).model.tracks.length, 1);
  f.table("paideuo_v2_relative_days")[0].set("prescriptions", []);
  assert.throws(() => phased.read(hierarchyEvent(f, id, {})), { status: 409 });
});

test("length-aware starting presets agree with web catalog and avoid duplicate options", async () => {
  const { startingPatterns } = require("./phase-starting-patterns.cjs");
  const web = await import("../../../apps/web/src/features/programs/phaseStartingPatterns.ts");
  for (let length = 0; length <= 366; length++)
    assert.deepEqual(
      web.startingPatterns(length).map(({ id, days }) => ({ id, days })),
      startingPatterns(length),
    );
  assert.deepEqual(
    startingPatterns(1).map((p) => p.id),
    ["empty", "training-day-v1", "rest-day-v1"],
  );
  assert.deepEqual(
    startingPatterns(2).map((p) => p.id),
    ["empty", "alternating-v1"],
  );
  assert.deepEqual(
    startingPatterns(8).map((p) => p.days.filter((d) => d === "training").length),
    [0, 4, 5, 6],
  );
});
test("seeded phase days are previewed, persisted, editable, replayable and isolated from execution authority", () => {
  const f = setup(),
    id = phaseCreate(f).data.id;
  const cmd = { ...phaseCommand, startingPattern: "two-on-v1" };
  assert.throws(() => phased.preview(hierarchyEvent(f, id, { ...cmd, microcycleDays: 2 })), {
    status: 400,
  });
  const p = phased.preview(hierarchyEvent(f, id, cmd)).data;
  assert.deepEqual(
    p.startingDays.map((d) => d.kind),
    ["training", "training", "rest", "training", "training", "rest", "training", "rest"],
  );
  assert.equal(f.table("paideuo_v2_relative_days").length, 0);
  const mcp = require("./mcp-v2-program.cjs"),
    principal = { ownerId: "owner1" };
  assert.deepEqual(
    mcp.run({ app: f.app }, principal, "preview_program_mesocycle", { programId: id, ...cmd })
      .value,
    p,
  );
  const request = {
    ...cmd,
    previewHash: p.previewHash,
    operationId: "phase-append:12345678-0000-4000-8000-000000000001",
  };
  f.app.failTable = "paideuo_v2_relative_days";
  assert.throws(() => phased.confirm(hierarchyEvent(f, id, request)), /injected save failure/);
  assert.equal(f.table("paideuo_v2_cycles").length, 0);
  f.app.failTable = "";
  const saved = mcp.run({ app: f.app }, principal, "confirm_program_mesocycle", {
    programId: id,
    ...request,
  }).value;
  assert.deepEqual(saved.patterns["phase-1"], { days: p.startingDays, tracks: [] });
  assert.equal(f.table("paideuo_v2_relative_days").length, 8);
  const ids = f.table("paideuo_v2_relative_days").map((r) => r.id);
  assert.equal(phased.confirm(hierarchyEvent(f, id, request)).data.replayed, true);
  const edit = { phaseKey: "phase-1", days: [{ ...p.startingDays[0], kind: "rest" }], tracks: [] };
  const preview = phased.previewPattern(hierarchyEvent(f, id, edit)).data;
  phased.confirmPattern(
    hierarchyEvent(f, id, {
      ...edit,
      previewHash: preview.previewHash,
      operationId: "phase-pattern:12345678-0000-4000-8000-000000000001",
    }),
  );
  assert.deepEqual(
    f.table("paideuo_v2_relative_days").map((r) => r.id),
    [ids[0]],
  );
  const next = append(
    f,
    id,
    { ...cmd, name: "Build", microcycleDays: 1, startingPattern: "training-day-v1" },
    2,
  );
  assert.deepEqual(next.state.patterns["phase-1"].days, edit.days);
  assert.equal(next.state.patterns["phase-2"].days[0].kind, "training");
  assert.equal(audit(snapshot(f.app, id, "owner1"), id).model.relativeDays.length, 2);
  for (const name of [
    "schedule_anchors",
    "execution_staging",
    "published_executions",
    "native_authority",
    "contributions",
  ])
    assert.equal(f.table("paideuo_v2_" + name).length, 0);
  f.table("paideuo_v2_relative_days")[1].set("day_kind", "rest");
  assert.throws(() => phased.read(hierarchyEvent(f, id, {})), { status: 409 });
});

test("phase track order persists independently of identity, remains compatible with older commands and is shared by MCP", () => {
  const f = setup(),
    id = phaseCreate(f).data.id;
  append(f, id, phaseCommand, 1);
  const a = "track-12345678-0000-4000-8000-000000000001",
    b = "track-12345678-0000-4000-8000-000000000002",
    c = "track-12345678-0000-4000-8000-000000000003";
  const key = "session-12345678-0000-4000-8000-000000000001";
  const command = {
    phaseKey: "phase-1",
    days: [
      {
        dayIndex: 1,
        kind: "training",
        protectedRest: false,
        workouts: [{ key, type: "workout", title: "Technique", notes: "" }],
      },
    ],
    tracks: [
      { key: a, name: "Climbing", workoutKeys: [key] },
      { key: b, name: "Strength", workoutKeys: [] },
    ],
  };
  const save = (cmd, n) => {
    const p = phased.previewPattern(hierarchyEvent(f, id, cmd)).data;
    return phased.confirmPattern(
      hierarchyEvent(f, id, {
        ...cmd,
        previewHash: p.previewHash,
        operationId: "phase-pattern:12345678-0000-4000-8000-00000000000" + n,
      }),
    ).data;
  };
  assert.equal(save(command, 1).patterns["phase-1"].trackOrder, undefined);
  const ids = f.table("paideuo_v2_tracks").map((t) => t.id);
  for (const trackOrder of [[a], [a, a], [a, c], [a, b, c], null])
    assert.throws(() => phased.previewPattern(hierarchyEvent(f, id, { ...command, trackOrder })), {
      status: 400,
    });
  const ordered = { ...command, trackOrder: [b, a] },
    mcp = require("./mcp-v2-program.cjs"),
    principal = { ownerId: "owner1" };
  const p = mcp.run({ app: f.app }, principal, "preview_program_phase_pattern", {
    programId: id,
    ...ordered,
  }).value;
  const req = {
    ...ordered,
    previewHash: p.previewHash,
    operationId: "phase-pattern:12345678-0000-4000-8000-000000000002",
  };
  f.app.failTable = "paideuo_v2_revisions";
  assert.throws(() => phased.confirmPattern(hierarchyEvent(f, id, req)), /injected save failure/);
  f.app.failTable = "";
  assert.equal(
    phased.read(hierarchyEvent(f, id, {})).data.patterns["phase-1"].trackOrder,
    undefined,
  );
  const result = mcp.run({ app: f.app }, principal, "confirm_program_phase_pattern", {
    programId: id,
    ...req,
  }).value;
  assert.deepEqual(result.patterns["phase-1"].trackOrder, [b, a]);
  assert.deepEqual(
    f.table("paideuo_v2_tracks").map((t) => t.id),
    ids,
  );
  assert.equal(f.table("paideuo_v2_relative_days")[0].get("prescriptions")[0].binding.trackKey, a);
  assert.equal(phased.confirmPattern(hierarchyEvent(f, id, req)).data.replayed, true);
  assert.deepEqual(
    save(
      { ...command, tracks: [...command.tracks, { key: c, name: "Mobility", workoutKeys: [] }] },
      3,
    ).patterns["phase-1"].trackOrder,
    [b, a, c],
  );
  assert.deepEqual(
    save(
      { ...command, tracks: [command.tracks[0], { key: c, name: "Mobility", workoutKeys: [] }] },
      4,
    ).patterns["phase-1"].trackOrder,
    [a, c],
  );
  assert.deepEqual(phased.read(hierarchyEvent(f, id, {})).data.patterns["phase-1"].trackOrder, [
    a,
    c,
  ]);
  assert.equal(audit(snapshot(f.app, id, "owner1"), id).model.tracks.length, 2);
});

test("phase session details are draft-only, audited, editable and shared with MCP", () => {
  const f = setup(),
    id = phaseCreate(f).data.id;
  append(f, id, phaseCommand, 1);
  const key = "session-12345678-0000-4000-8000-000000000001",
    track = "track-12345678-0000-4000-8000-000000000001";
  const component = {
    key: "component-12345678-0000-4000-8000-000000000001",
    title: "Warm-up",
    durationMinutes: 15,
  };
  const w = {
    key,
    type: "workout",
    title: "Technique",
    notes: "",
    priority: "optional",
    durationMinutes: 60,
    components: [component],
  };
  const cmd = {
    phaseKey: "phase-1",
    days: [{ dayIndex: 1, kind: "training", protectedRest: false, workouts: [w] }],
    tracks: [{ key: track, name: "Climbing", workoutKeys: [key] }],
  };
  const mcp = require("./mcp-v2-program.cjs"),
    principal = { ownerId: "owner1" };
  const withWorkout = (workout) => ({ ...cmd, days: [{ ...cmd.days[0], workouts: [workout] }] });
  for (const invalid of [
    { ...w, priority: "high" },
    { ...w, durationMinutes: 0 },
    { ...w, durationMaxMinutes: 30 },
    { ...w, plannedIntensity: "invalid" },
    { ...w, plannedRpeMin: 8, plannedRpeMax: 5 },
    { ...w, requiredMeasurements: ["rpe", "rpe"] },
    { ...w, components: [component, component] },
    { ...w, components: [{ ...component, title: " " }] },
    { ...w, components: [{ ...component, durationMinutes: 0 }] },
  ])
    assert.throws(() => phased.previewPattern(hierarchyEvent(f, id, withWorkout(invalid))), {
      status: 400,
    });
  const preview = mcp.run({ app: f.app }, principal, "preview_program_phase_pattern", {
    programId: id,
    ...cmd,
  }).value;
  const req = {
    ...cmd,
    previewHash: preview.previewHash,
    operationId: "phase-pattern:12345678-0000-4000-8000-000000000001",
  };
  const saved = mcp.run({ app: f.app }, principal, "confirm_program_phase_pattern", {
    programId: id,
    ...req,
  }).value;
  assert.deepEqual(saved.patterns["phase-1"].days, cmd.days);
  assert.deepEqual(phased.read(hierarchyEvent(f, id, {})).data.patterns["phase-1"].days, cmd.days);
  assert.equal(phased.confirmPattern(hierarchyEvent(f, id, req)).data.replayed, true);
  const row = f.table("paideuo_v2_relative_days")[0];
  assert.deepEqual(row.get("prescriptions")[0].components, [component]);
  for (const table of [
    "execution_staging",
    "published_executions",
    "native_authority",
    "contributions",
  ])
    assert.equal(f.table("paideuo_v2_" + table).length, 0);
  row.set("prescriptions", [{ ...row.get("prescriptions")[0], durationMinutes: 90 }]);
  assert.throws(() => phased.read(hierarchyEvent(f, id, {})), { status: 409 });
});

test("calendar review expands saved independent phase patterns, respects repeat inclusion and blocks publication safely", () => {
  const f = setup(),
    id = phaseCreate(f).data.id;
  append(f, id, { ...phaseCommand, microcycleDays: 3, repeatCount: 2 }, 1);
  const track = "track-12345678-0000-4000-8000-000000000001",
    key = "session-12345678-0000-4000-8000-000000000001";
  const unassigned = "session-12345678-0000-4000-8000-000000000002";
  const cmd = {
    phaseKey: "phase-1",
    days: [
      {
        dayIndex: 1,
        kind: "training",
        protectedRest: false,
        workouts: [
          {
            key,
            type: "workout",
            title: "Technique",
            notes: "",
            durationMinutes: 60,
            priority: "optional",
          },
          { key: unassigned, type: "workout", title: "Unassigned", notes: "" },
        ],
      },
      { dayIndex: 2, kind: "rest", protectedRest: true, workouts: [] },
    ],
    tracks: [
      {
        key: track,
        name: "Climbing",
        workoutKeys: [key],
        repeatAssignments: [{ workoutKey: key, ordinals: [2] }],
      },
    ],
  };
  const p = phased.previewPattern(hierarchyEvent(f, id, cmd)).data;
  phased.confirmPattern(
    hierarchyEvent(f, id, {
      ...cmd,
      previewHash: p.previewHash,
      operationId: "phase-pattern:12345678-0000-4000-8000-000000000001",
    }),
  );
  append(f, id, { ...phaseCommand, name: "Peak", microcycleDays: 2, repeatCount: 1 }, 2);
  const review = (n) => phased.previewSchedule(hierarchyEvent(f, id, { cycleIndex: n })).data;
  const one = review(1),
    two = review(2),
    three = review(3);
  assert.deepEqual(two.counts, {
    microcycles: 3,
    assignments: 1,
    days: 8,
    unassigned: 2,
    protectedRestDays: 2,
  });
  assert.deepEqual(
    one.cycle.days[0].sessions.map((s) => s.key),
    [unassigned],
  );
  assert.deepEqual(two.cycle.days[0].sessions[0], {
    key,
    title: "Technique",
    track: "Climbing",
    priority: "optional",
    durationMinutes: 60,
  });
  assert.equal(two.cycle.days[1].protectedRest, true);
  assert.equal(two.cycle.days[2].kind, "unplanned");
  assert.equal(three.cycle.phaseName, "Peak");
  assert.equal(three.cycle.startLocalDate, three.cycle.days[0].date);
  assert.equal(two.publicationReady, false);
  assert.equal(two.published, false);
  assert.ok(two.blockers.some((b) => b.code === "missing_components"));
  assert.ok(two.blockers.some((b) => b.code === "unassigned_sessions"));
  assert.throws(() => review(4), { status: 400 });
  const mcp = require("./mcp-v2-program.cjs"),
    principal = { ownerId: "owner1" };
  assert.deepEqual(
    mcp.run({ app: f.app }, principal, "preview_program_phase_schedule", {
      programId: id,
      cycleIndex: 2,
    }).value,
    two,
  );
  assert.throws(
    () =>
      mcp.run({ app: f.app }, { ownerId: "other" }, "preview_program_phase_schedule", {
        programId: id,
        cycleIndex: 2,
      }),
    /Program not found/,
  );
  for (const table of [
    "schedule_anchors",
    "execution_staging",
    "execution_reservations",
    "published_executions",
    "native_authority",
    "contributions",
  ])
    assert.equal(f.table("paideuo_v2_" + table).length, 0);
  const edit = {
    ...cmd,
    days: cmd.days.map((d) =>
      d.dayIndex === 1
        ? {
            ...d,
            workouts: d.workouts.map((w) => (w.key === key ? { ...w, durationMinutes: 90 } : w)),
          }
        : d,
    ),
  };
  const next = phased.previewPattern(hierarchyEvent(f, id, edit)).data;
  phased.confirmPattern(
    hierarchyEvent(f, id, {
      ...edit,
      previewHash: next.previewHash,
      operationId: "phase-pattern:12345678-0000-4000-8000-000000000002",
    }),
  );
  assert.notEqual(review(2).previewHash, two.previewHash);
  assert.equal(review(2).cycle.days[0].sessions[0].durationMinutes, 90);
  f.table("paideuo_v2_relative_days")[0].set("prescriptions", []);
  assert.throws(() => review(1), { status: 409 });
});

test("phase publication atomically seals authored fixed-day workouts, supports MCP replay and preserves authority boundaries", () => {
  const f = setup(),
    id = phaseCreate(f).data.id;
  append(f, id, { ...phaseCommand, microcycleDays: 3, repeatCount: 2 }, 1);
  const track = "track-12345678-0000-4000-8000-000000000001",
    key = "session-12345678-0000-4000-8000-000000000001";
  const other = "session-12345678-0000-4000-8000-000000000002";
  const component = {
    key: "component-12345678-0000-4000-8000-000000000001",
    title: "Warm-up",
    durationMinutes: 15,
  };
  const cmd = {
    phaseKey: "phase-1",
    days: [
      {
        dayIndex: 1,
        kind: "training",
        protectedRest: false,
        workouts: [
          {
            key,
            type: "workout",
            title: "Technique",
            trainingPeriod: "midday",
            notes: "Practice",
            durationMinutes: 60,
            priority: "optional",
            components: [component],
          },
          {
            key: other,
            type: "workout",
            title: "Strength",
            notes: "",
            priority: "required",
            components: [{ ...component, key: "component-12345678-0000-4000-8000-000000000002" }],
          },
        ],
      },
      { dayIndex: 2, kind: "rest", protectedRest: true, workouts: [] },
    ],
    tracks: [
      {
        key: track,
        name: "Climbing",
        workoutKeys: [key, other],
        repeatAssignments: [{ workoutKey: key, ordinals: [2] }],
      },
    ],
  };
  const p = phased.previewPattern(hierarchyEvent(f, id, cmd)).data;
  phased.confirmPattern(
    hierarchyEvent(f, id, {
      ...cmd,
      previewHash: p.previewHash,
      operationId: "phase-pattern:12345678-0000-4000-8000-000000000001",
    }),
  );
  const review = phased.previewSchedule(hierarchyEvent(f, id, { cycleIndex: 2 })).data;
  assert.deepEqual(review.blockers, []);
  assert.equal(review.publicationReady, true);
  assert.equal(review.counts.assignments, 3);
  const pub = require("./program-model-v2-phase-publication.cjs");
  const req = {
    expectedPreviewHash: review.publicationPreviewHash,
    operationId: "phase-publish:12345678-0000-4000-8000-000000000001",
  };
  const tables = [
    "schedule_anchors",
    "execution_staging",
    "execution_reservations",
    "published_executions",
    "native_authority",
    "execution_results",
  ];
  for (const table of tables) assert.equal(f.table("paideuo_v2_" + table).length, 0);
  assert.throws(
    () => pub.confirm(hierarchyEvent(f, id, { ...req, expectedPreviewHash: "0".repeat(64) })),
    { status: 409 },
  );
  assert.throws(() => pub.confirm(hierarchyEvent(f, id, req, "owner2")), NotFoundError);
  f.app.failTable = "paideuo_v2_published_executions";
  assert.throws(() => pub.confirm(hierarchyEvent(f, id, req)), /injected save failure/);
  for (const table of tables) assert.equal(f.table("paideuo_v2_" + table).length, 0, table);
  f.app.failTable = "";
  const mcp = require("./mcp-v2-program.cjs"),
    principal = { ownerId: "owner1" };
  const result = mcp.run({ app: f.app }, principal, "confirm_program_phase_publication", {
    programId: id,
    ...req,
  }).value;
  assert.equal(result.publishedCount, 3);
  assert.equal(result.executionEnabled, false);
  assert.equal(result.replayed, false);
  const ids = f.table("paideuo_v2_published_executions").map((r) => r.id);
  assert.equal(ids.length, 3);
  assert.equal(pub.confirm(hierarchyEvent(f, id, req)).data.replayed, true);
  assert.deepEqual(
    f.table("paideuo_v2_published_executions").map((r) => r.id),
    ids,
  );
  assert.equal(f.table("paideuo_v2_native_authority").length, 0);
  assert.equal(f.table("paideuo_v2_execution_results").length, 0);
  const matrix = require("./program-model-v2-published-workspace.cjs");
  const projected = matrix.read(hierarchyEvent(f, id, {})).data;
  assert.equal(projected.kind, "published_program_workspace");
  assert.deepEqual(
    projected.cycles.map((c) => c.assignments.length),
    [1, 2],
  );
  assert.equal(projected.cycles[0].days[1].protectedRest, true);
  assert.equal(projected.cycles[0].days.length, 3);
  // A verified successor can retain the source cycle while moving a sealed
  // assignment or introducing a new prescription identity; unverified plans cannot.
  const original = require("./program-model-v2-published-consumer.cjs").inventory(
    f.app,
    id,
    "owner1",
  );
  assert.ok(
    original.items
      .flatMap((item) => item.members)
      .some((member) => member.prescriptionSnapshot.trainingPeriod === "midday"),
  );
  const graph = require("./program-model-v2-hydrate.cjs").hydrateV2Graph(
    require("./program-model-v2.cjs").snapshot(f.app, id, "owner1"),
    id,
  );
  const moved = structuredClone(original);
  const item = moved.items.find(
    (i) => i.executionId === projected.cycles[0].assignments[0].executionId,
  );
  item.plannedLocalDate = projected.cycles[0].days[2].date;
  item.revision = 2;
  assert.throws(() => matrix.build(graph, projected.anchor, moved), { status: 409 });
  const revised = matrix.build(graph, projected.anchor, moved, 2);
  assert.equal(revised.cycles[0].assignments[0].date, item.plannedLocalDate);
  const synthetic = item.members[0];
  synthetic.contributionIdentity = "revision-contribution:replacement";
  synthetic.prescriptionVersion++;
  assert.equal(
    matrix.build(graph, projected.anchor, moved, 2).cycles[0].assignments[0].contributionIdentity,
    synthetic.contributionIdentity,
  );
  // A synthetic identity must derive from an unambiguous original source.
  synthetic.sourceRuleKey = "invalid";
  assert.throws(() => matrix.build(graph, projected.anchor, moved, 2), { status: 409 });
  const annual = require("./program-model-v2-annual-plan.cjs").project(
    projected,
    "Capacity",
    projected.cycles[1].startLocalDate,
    projected.cycles[1].endLocalDate,
  );
  assert.equal(annual.cycles.length, 1);
  assert.equal(annual.cycles[0].ordinal, 2);
  assert.equal(annual.cycles[0].dayCount, 3);
  assert.deepEqual(
    mcp.run({ app: f.app }, principal, "get_published_program_workspace", { programId: id }).value,
    projected,
  );
  assert.throws(() => matrix.read(hierarchyEvent(f, id, {}, "owner2")), NotFoundError);
  const lifecycle = require("./program-model-v2-lifecycle.cjs");
  const saved = f
    .table("paideuo_v2_published_executions")
    .map((row) => structuredClone(row.values));
  lifecycle.edit(f.app, id, "owner1", { name: "Renamed published program" });
  assert.equal(
    lifecycle.metadata(f.app, f.table("paideuo_programs")[0]).name,
    "Renamed published program",
  );
  assert.deepEqual(
    f.table("paideuo_v2_published_executions").map((row) => row.values),
    saved,
  );
  assert.throws(() => lifecycle.remove(f.app, id, "owner1"), { status: 409 });
  const instance = f
    .table("paideuo_v2_cycle_instances")
    .find((r) => r.getString("instance_key") === "phase-1-micro-1");
  instance.set("end_relative_day_exclusive", 99);
  assert.throws(() => matrix.read(hierarchyEvent(f, id, {})), { status: 409 });
  instance.set("end_relative_day_exclusive", 4);
  assert.throws(
    () =>
      pub.confirm(
        hierarchyEvent(f, id, {
          ...req,
          operationId: "phase-publish:12345678-0000-4000-8000-000000000002",
        }),
      ),
    { status: 409 },
  );
  assert.throws(() => phased.previewPattern(hierarchyEvent(f, id, cmd)), { status: 409 });
});

test("metadata edits and confirmed draft deletion never touch another owner or published evidence", () => {
  const f = setup(),
    id = phaseCreate(f).data.id;
  append(f, id, { ...phaseCommand, microcycleDays: 3, repeatCount: 2 }, 1);
  const lifecycle = require("./program-model-v2-lifecycle.cjs");
  assert.throws(() => lifecycle.edit(f.app, id, "owner2", { name: "Bad" }), NotFoundError);
  assert.throws(() => lifecycle.edit(f.app, id, "owner1", { status: "active" }), { status: 400 });
  lifecycle.edit(f.app, id, "owner1", { name: "New name", objective: "New objective" });
  assert.equal(lifecycle.metadata(f.app, f.table("paideuo_programs")[0]).name, "New name");
  assert.equal(phased.read(hierarchyEvent(f, id, {})).data.phases.length, 1);
  assert.throws(() => lifecycle.deleteDraft(hierarchyEvent(f, id, { confirm: false })), {
    status: 400,
  });
  assert.throws(
    () => lifecycle.deleteDraft(hierarchyEvent(f, id, { confirm: true }, "owner2")),
    NotFoundError,
  );
  const mcp = require("./mcp-v2-program.cjs");
  assert.equal(
    mcp.run({ app: f.app }, { ownerId: "owner1" }, "delete_unpublished_program", {
      programId: id,
      confirm: true,
    }).value.id,
    id,
  );
  for (const name of [
    "paideuo_programs",
    "paideuo_v2_cycles",
    "paideuo_v2_cycle_instances",
    "paideuo_v2_revisions",
  ])
    assert.equal(f.table(name).length, 0, name);
});

test("library-backed phase components validate ownership and loaded status, survive MCP save and publish exact targets", () => {
  const f = setup(),
    id = phaseCreate(f).data.id;
  append(f, id, { ...phaseCommand, microcycleDays: 3, repeatCount: 2 }, 1);
  const exercise = new Record(f.app.findCollectionByNameOrId("paideuo_exercises"), {
    owner: "owner1",
    name: "Deadlift",
    is_loaded: true,
  });
  f.app.save(exercise);
  const foreign = new Record(f.app.findCollectionByNameOrId("paideuo_exercises"), {
    owner: "owner2",
    name: "Foreign",
    is_loaded: true,
  });
  f.app.save(foreign);
  const component = {
    key: "component-12345678-0000-4000-8000-000000000001",
    title: "Deadlift",
    exerciseId: exercise.id,
    classification: "strength",
    instructions: "Controlled eccentric",
    durationMinutes: 20,
    optional: false,
    targets: {
      sets: 3,
      reps: "5",
      load: { value: 80, unit: "kg" },
      work_seconds: 30,
      rest_seconds: 120,
      requiredMeasurements: ["sets", "reps", "load", "rpe"],
    },
  };
  const key = "session-12345678-0000-4000-8000-000000000001",
    track = "track-12345678-0000-4000-8000-000000000001";
  const command = (c) => ({
    phaseKey: "phase-1",
    days: [
      {
        dayIndex: 1,
        kind: "training",
        protectedRest: false,
        workouts: [
          {
            key,
            type: "workout",
            title: "Strength",
            notes: "",
            sessionType: "strength",
            components: [c],
          },
        ],
      },
    ],
    tracks: [{ key: track, name: "Strength", workoutKeys: [key] }],
  });
  for (const bad of [
    { ...component, exerciseId: foreign.id },
    { ...component, targets: { sets: 0 } },
    { ...component, targets: { load: { value: -1, unit: "kg" } } },
    { ...component, targets: { requiredMeasurements: ["unknown"] } },
    { ...component, targets: { secret: true } },
  ])
    assert.throws(() => phased.previewPattern(hierarchyEvent(f, id, command(bad))), {
      status: 400,
    });
  const cmd = command(component),
    mcp = require("./mcp-v2-program.cjs"),
    principal = { ownerId: "owner1" };
  const preview = mcp.run({ app: f.app }, principal, "preview_program_phase_pattern", {
    programId: id,
    ...cmd,
  }).value;
  const req = {
    ...cmd,
    previewHash: preview.previewHash,
    operationId: "phase-pattern:12345678-0000-4000-8000-000000000001",
  };
  exercise.set("is_loaded", false);
  assert.throws(() => phased.confirmPattern(hierarchyEvent(f, id, req)), { status: 400 });
  exercise.set("is_loaded", true);
  const saved = mcp.run({ app: f.app }, principal, "confirm_program_phase_pattern", {
    programId: id,
    ...req,
  }).value;
  assert.deepEqual(saved.patterns["phase-1"].days, cmd.days);
  const review = () => phased.previewSchedule(hierarchyEvent(f, id, { cycleIndex: 1 })).data;
  const ready = review();
  assert.equal(ready.publicationReady, true);
  exercise.set("is_loaded", false);
  assert.ok(review().blockers.some((b) => b.code === "invalid_exercise_reference"));
  const pub = require("./program-model-v2-phase-publication.cjs"),
    publish = {
      expectedPreviewHash: ready.publicationPreviewHash,
      operationId: "phase-publish:12345678-0000-4000-8000-000000000001",
    };
  assert.throws(() => pub.confirm(hierarchyEvent(f, id, publish)), { status: 409 });
  exercise.set("is_loaded", true);
  const result = pub.confirm(hierarchyEvent(f, id, publish)).data;
  assert.equal(result.publishedCount, 2);
  const inventory = require("./program-model-v2-published-consumer.cjs").inventory(
    f.app,
    id,
    "owner1",
  );
  for (const item of inventory.items) {
    assert.equal(item.members[0].prescriptionSnapshot.sessionType, "strength");
    assert.deepEqual(item.members[0].prescriptionSnapshot.components[0], {
      key: component.key,
      name: component.title,
      exerciseId: exercise.id,
      classification: "strength",
      instructions: component.instructions,
      durationMin: 20,
      durationMax: 20,
      optional: false,
      targets: component.targets,
    });
  }
  const matrix = require("./program-model-v2-published-workspace.cjs");
  const workspace = matrix.read(hierarchyEvent(f, id, {})).data;
  assert.deepEqual(
    workspace.cycles.map((cycle) => cycle.assignments.length),
    [1, 1],
  );
  assert.deepEqual(
    workspace.cycles.flatMap((cycle) => cycle.assignments.map((a) => a.executionId)).sort(),
    inventory.items.map((item) => item.executionId).sort(),
  );
  exercise.set("name", "Renamed");
  exercise.set("is_loaded", false);
  assert.deepEqual(
    require("./program-model-v2-published-consumer.cjs").inventory(f.app, id, "owner1"),
    inventory,
  );
  assert.deepEqual(matrix.read(hierarchyEvent(f, id, {})).data, workspace);
});

test("complete climbing and aerobic phase prescriptions survive reviewed MCP authoring and sealed publication", () => {
  const f = setup(),
    id = phaseCreate(f).data.id;
  append(f, id, { ...phaseCommand, microcycleDays: 3, repeatCount: 2 }, 1);
  const climbing = {
    key: "component-12345678-0000-4000-8000-000000000011",
    title: "Board practice",
    routine: { id: "circuit-1", name: "Circuit", round: 1 },
    durationMinutes: 20,
    durationMaxMinutes: 30,
    classification: "movement",
    targets: {
      grade: { min: "V5", max: "V7" },
      angle_degrees: 45,
      intensity: { scale: "RPE", min: 7, max: 9 },
    },
  };
  const aerobic = {
    key: "component-12345678-0000-4000-8000-000000000012",
    title: "Bike intervals",
    routine: { id: "circuit-1", name: "Circuit", round: 2 },
    classification: "aerobic",
    samplingProtocol: { kind: "cycling_4x4", requiredCueMeasurements: ["watts"] },
    targets: {
      segments: [
        { type: "warmup", duration_seconds: 300 },
        { type: "work", duration_seconds: 240 },
        { type: "recovery", duration_seconds: 180 },
      ],
      requiredMeasurements: ["aerobicWatts"],
    },
  };
  const key = "session-12345678-0000-4000-8000-000000000011";
  const command = (c = aerobic) => ({
    phaseKey: "phase-1",
    days: [
      {
        dayIndex: 1,
        kind: "training",
        protectedRest: false,
        workouts: [
          {
            key,
            type: "workout",
            title: "Mixed training",
            notes: "",
            durationMinutes: 45,
            durationMaxMinutes: 75,
            plannedIntensity: "hard",
            plannedRpeMin: 6,
            plannedRpeMax: 8,
            requiredMeasurements: ["duration", "rpe"],
            components: [climbing, c],
          },
        ],
      },
    ],
    tracks: [
      { key: "track-12345678-0000-4000-8000-000000000011", name: "Training", workoutKeys: [key] },
    ],
  });
  for (const bad of [
    { ...aerobic, routine: { ...aerobic.routine, round: 3 } },
    { ...aerobic, routine: { ...aerobic.routine, name: "Other" } },
    { ...aerobic, classification: "strength" },
    { ...aerobic, samplingProtocol: { kind: "cycling_4x4", requiredCueMeasurements: ["talk"] } },
    { ...aerobic, samplingProtocol: { kind: "walking", intervalMinutes: 7 } },
    { ...aerobic, targets: { segments: [{ type: "work", duration_seconds: 0 }] } },
    { ...aerobic, targets: { repetitions: 0 } },
    { ...aerobic, targets: { repetitions: 5, work_seconds: 240 } },
    { ...aerobic, targets: { ...aerobic.targets, repetitions: 4 } },
    { ...aerobic, targets: { intensity: { scale: "RPE", min: 9, max: 7 } } },
    { ...aerobic, targets: { intensity: { scale: "RPE", max: 7 } } },
    { ...aerobic, targets: { intensity: { scale: "RPE", value: 5, max: 8 } } },
    { ...aerobic, targets: { angle_degrees: -1 } },
    { ...aerobic, targets: { grade: { min: "" } } },
  ])
    assert.throws(() => phased.previewPattern(hierarchyEvent(f, id, command(bad))), {
      status: 400,
    });
  assert.doesNotThrow(() =>
    phased.previewPattern(
      hierarchyEvent(
        f,
        id,
        command({
          ...aerobic,
          targets: { repetitions: 4, work_seconds: 240, rest_seconds: 180 },
        }),
      ),
    ),
  );
  const cmd = command(),
    mcp = require("./mcp-v2-program.cjs"),
    principal = { ownerId: "owner1" };
  const preview = mcp.run({ app: f.app }, principal, "preview_program_phase_pattern", {
    programId: id,
    ...cmd,
  }).value;
  const body = {
    ...cmd,
    previewHash: preview.previewHash,
    operationId: "phase-pattern:12345678-0000-4000-8000-000000000011",
  };
  const saved = mcp.run({ app: f.app }, principal, "confirm_program_phase_pattern", {
    programId: id,
    ...body,
  }).value;
  assert.deepEqual(saved.patterns["phase-1"].days, cmd.days);
  const review = phased.previewSchedule(hierarchyEvent(f, id, { cycleIndex: 1 })).data;
  assert.equal(review.publicationReady, true);
  const published = require("./program-model-v2-phase-publication.cjs").confirm(
    hierarchyEvent(f, id, {
      expectedPreviewHash: review.publicationPreviewHash,
      operationId: "phase-publish:12345678-0000-4000-8000-000000000011",
    }),
  ).data;
  assert.equal(published.publishedCount, 2);
  const inventory = require("./program-model-v2-published-consumer.cjs").inventory(
    f.app,
    id,
    "owner1",
  );
  for (const item of inventory.items) {
    const snapshot = item.members[0].prescriptionSnapshot;
    assert.equal(snapshot.plannedDurationMin, 45);
    assert.equal(snapshot.plannedDurationMax, 75);
    assert.equal(snapshot.plannedIntensity, "hard");
    assert.equal(snapshot.plannedRpeMin, 6);
    assert.equal(snapshot.plannedRpeMax, 8);
    assert.deepEqual(snapshot.requiredMeasurements, ["duration", "rpe"]);
    const components = snapshot.components;
    assert.deepEqual(
      components.map((c) => c.routine),
      [climbing.routine, aerobic.routine],
    );
    const projected = require("./program-model-v2-native-projection.cjs").project(item);
    assert.deepEqual(
      projected.prescription.components.map((c) => c.routine.round),
      [1, 2],
    );
    assert.equal(new Set(projected.prescription.components.map((c) => c.routine.id)).size, 1);
    assert.equal(components[0].durationMin, 20);
    assert.equal(components[0].durationMax, 30);
    assert.deepEqual(components[0].targets, climbing.targets);
    assert.deepEqual(components[1].targets, aerobic.targets);
    assert.deepEqual(components[1].samplingProtocol, aerobic.samplingProtocol);
  }
});

test("portable native phase ledger replays onto fresh target and rolls back on invalid evidence", () => {
  const f = setup(),
    id = phaseCreate(f).data.id;
  append(f, id, { ...phaseCommand, microcycleDays: 9, repeatCount: 2 }, 1);
  const key = "session-12345678-0000-4000-8000-000000000001";
  const cmd = {
    phaseKey: "phase-1",
    days: [
      {
        dayIndex: 1,
        kind: "training",
        protectedRest: false,
        workouts: [{ key, type: "workout", title: "Technique", notes: "" }],
      },
      { dayIndex: 9, kind: "rest", protectedRest: true, workouts: [] },
    ],
    tracks: [
      { key: "track-12345678-0000-4000-8000-000000000001", name: "Climbing", workoutKeys: [key] },
    ],
  };
  const p = phased.previewPattern(hierarchyEvent(f, id, cmd)).data;
  phased.confirmPattern(
    hierarchyEvent(f, id, {
      ...cmd,
      previewHash: p.previewHash,
      operationId: "phase-pattern:12345678-0000-4000-8000-000000000001",
    }),
  );
  append(f, id, { ...phaseCommand, name: "Peak", microcycleDays: 5, repeatCount: 1 }, 2);
  const { exportTransfer, importTransfer } = require("./program-model-v2-revision-transfer.cjs");
  const document = exportTransfer(hierarchyEvent(f, id, {})).data;
  assert.equal(document.phasePlan.edits.length, 3);
  assert.equal(document.anchor, null);
  const target = new Record(
    { name: "paideuo_programs" },
    { owner: "owner1", status: "draft", name: "Imported plan" },
  );
  f.app.save(target);
  const request = hierarchyEvent(f, target.id, { operationId: "phase-copy", document });
  f.app.failTable = "paideuo_v2_tracks";
  assert.throws(() => importTransfer(request), /injected save failure/);
  assert.equal(
    f.table("paideuo_v2_revisions").filter((r) => r.getString("program") === target.id).length,
    0,
  );
  assert.equal(
    f.table("paideuo_v2_cycles").filter((r) => r.getString("program") === target.id).length,
    0,
  );
  f.app.failTable = "";
  const result = importTransfer(request);
  assert.equal(result.status, 201);
  assert.equal(result.data.revisionCount, 4);
  assert.equal(result.data.executionEnabled, false);
  assert.equal(importTransfer(request).data.replayed, true);
  const { model, state } = phased.owned(f.app, target.id, "owner1");
  const review = require("./program-model-v2-revision-export.cjs").read(
    hierarchyEvent(f, target.id, {}),
  ).data;
  assert.equal(review.receipts.length, review.revisionCount - 1);
  assert.deepEqual(model, { ...document.initialModel, programKey: target.id });
  assert.equal(state.phases.length, 2);
  assert.equal(state.patterns["phase-1"].days[1].protectedRest, true);
  assert.equal(exportTransfer(hierarchyEvent(f, target.id, {})).data.phasePlan.edits.length, 3);
  assert.equal(f.table("paideuo_v2_published_executions").length, 0);
});

test("structural draft versions cycle boundaries, commits through native authority and preserves genesis", () => {
  const f = setup(),
    id = phaseCreate(f).data.id;
  append(f, id, { ...phaseCommand, microcycleDays: 3, repeatCount: 2 }, 1);
  const key = "session-12345678-0000-4000-8000-000000000001";
  const trackKey = "track-12345678-0000-4000-8000-000000000001";
  const command = {
    phaseKey: "phase-1",
    days: [
      {
        dayIndex: 1,
        kind: "training",
        protectedRest: false,
        workouts: [
          {
            key,
            type: "workout",
            title: "Technique",
            notes: "",
            components: [
              {
                key: "component-12345678-0000-4000-8000-000000000001",
                title: "Warm-up",
                durationMinutes: 15,
              },
            ],
          },
        ],
      },
      { dayIndex: 2, kind: "rest", protectedRest: true, workouts: [] },
    ],
    tracks: [{ key: trackKey, name: "Climbing", workoutKeys: [key] }],
  };
  const pattern = phased.previewPattern(hierarchyEvent(f, id, command)).data;
  phased.confirmPattern(
    hierarchyEvent(f, id, {
      ...command,
      operationId: "phase-pattern:12345678-0000-4000-8000-000000000001",
      previewHash: pattern.previewHash,
    }),
  );
  const review = phased.previewSchedule(hierarchyEvent(f, id, { cycleIndex: 1 })).data;
  require("./program-model-v2-phase-publication.cjs").confirm(
    hierarchyEvent(f, id, {
      expectedPreviewHash: review.publicationPreviewHash,
      operationId: "phase-publish:12345678-0000-4000-8000-000000000001",
    }),
  );
  const activation = require("./program-model-v2-native-activation.cjs");
  const triggerSql = new Map(
    [...activation.statements(), ...activation.selectionStatements()].map((sql) => [
      sql.split(" ")[2],
      sql,
    ]),
  );
  global.DynamicModel = class {
    constructor(fields) {
      Object.assign(this, fields);
    }
  };
  global.$security.randomStringWithAlphabet = () => String(++next).padStart(15, "0");
  global.arrayOf = () => [];
  f.app.db = () => ({
    newQuery: () => ({
      all: (rows) => rows.push(...Array.from(triggerSql, ([name, sql]) => ({ name, sql }))),
    }),
  });
  const activationPreview = activation.preview(hierarchyEvent(f, id, {})).data;
  activation.confirm(
    hierarchyEvent(f, id, {
      operationId: "activate-structure",
      expectedBasisHash: activationPreview.basisHash,
      expectedAuthorityVersion: 0,
    }),
  );
  const structural = require("./program-model-v2-structural-revision.cjs");
  const mcp = require("./mcp-v2-program.cjs"),
    principal = { ownerId: "owner1" };
  const base = mcp.run({ app: f.app }, principal, "get_program_structural_revision", {
    programId: id,
  }).value;
  const original = structuredClone(f.table("paideuo_v2_published_executions").map((r) => r.values));
  const model = structuredClone(base.model);
  // Keep the first microcycle and identity; give the second instance a new
  // independent four-day definition and a protected-rest day.
  model.cycles.find((c) => c.key === "phase-1").durationDays = 7;
  model.cycles.push({
    key: "unique-variant",
    kind: "micro",
    parentKey: "phase-1",
    durationDays: 4,
    position: 2,
  });
  const second = model.instances.find((i) => i.key === "phase-1-micro-2");
  second.cycleKey = "unique-variant";
  second.endRelativeDayExclusive = 8;
  model.instances.find((i) => i.key === "phase-1-1").endRelativeDayExclusive = 8;
  model.relativeDays.push({
    cycleKey: "unique-variant",
    dayIndex: 1,
    kind: "rest",
    protectedRest: true,
    prescriptions: [],
  });
  const variantTrack = "track-12345678-0000-4000-8000-000000000002";
  const variantSession = "session-12345678-0000-4000-8000-000000000002";
  model.relativeDays.push({
    cycleKey: "unique-variant",
    dayIndex: 2,
    kind: "training",
    protectedRest: false,
    prescriptions: [
      {
        key: variantSession,
        type: "workout",
        binding: { trackKey: variantTrack, ruleKey: variantSession },
      },
    ],
  });
  model.tracks.push({
    key: variantTrack,
    name: "Variant",
    scopeCycleKey: "unique-variant",
    temporalBasis: "cycle_relative",
    range: { mode: "inherit" },
    recurrence: { kind: "each_cycle_instance", dayIndices: [2] },
    prescriptionRules: [
      {
        key: variantSession,
        version: 1,
        when: { dayIndex: 2 },
        snapshot: { ...model.tracks[0].prescriptionRules[0].snapshot, title: "Variant workout" },
      },
    ],
  });
  const body = {
    operationId: "save-structure",
    expectedPublicationVersion: base.publicationVersion,
    expectedAuthorityBasis: base.authorityBasis,
    effectiveLocalDate: "2027-01-07",
    model,
  };
  const saved = mcp.run({ app: f.app }, principal, "save_program_structural_draft", {
    programId: id,
    ...body,
  }).value;
  assert.equal(structural.save(hierarchyEvent(f, id, body)).data.replayed, true);
  assert.throws(
    () => structural.save(hierarchyEvent(f, id, { ...body, effectiveLocalDate: "2027-01-06" })),
    { status: 409 },
  );
  assert.throws(
    () =>
      structural.preview(hierarchyEvent(f, id, { draftId: saved.draftId }, "owner2"), "2027-01-05"),
    NotFoundError,
  );
  const previewDraft = () =>
    structural.preview(hierarchyEvent(f, id, { draftId: saved.draftId }), "2027-01-05").data;
  const planned = previewDraft();
  const publication = f
    .table("paideuo_v2_published_executions")
    .find((r) => r.get("snapshot").plannedLocalDate === "2027-01-07");
  const download = new Record(f.app.findCollectionByNameOrId("paideuo_v2_download_authority"), {
    owner: "owner1",
    program: id,
    publication: publication.id,
    device_key: "android:one",
    execution_id: publication.getString("reservation"),
    publication_version: 1,
    snapshot_hash: publication.getString("snapshot_hash"),
    operation_id: "download:structure",
    event: "downloaded",
    sequence: 1,
    request_hash: $security.sha256(
      require("./program-model-v2-domain.cjs").serialize({
        operationId: "download:structure",
        deviceKey: "android:one",
        executionId: publication.getString("reservation"),
        publicationVersion: 1,
        snapshotHash: publication.getString("snapshot_hash"),
      }),
    ),
  });
  f.app.save(download);
  assert.ok(previewDraft().conflicts.some((c) => c.code === "downloaded_unreconciled"));
  f.app.delete(download);
  assert.deepEqual(planned.conflicts, []);
  assert.equal(planned.ready, true);
  assert.equal(planned.anchor.endLocalDate, "2027-01-10");
  const confirm = {
    draftId: saved.draftId,
    operationId: "commit-structure",
    previewId: planned.previewId,
    previewHash: planned.previewHash,
  };
  f.app.failTable = "paideuo_v2_publication_selections";
  assert.throws(
    () => structural.commit(hierarchyEvent(f, id, confirm), "2027-01-05"),
    /injected save failure/,
  );
  f.app.failTable = "";
  assert.deepEqual(
    f.table("paideuo_v2_published_executions").map((r) => r.values),
    original,
  );
  // The MCP registry delegates to precisely the same read/write service.
  const calendarPath = require.resolve("./calendar-sessions.js"),
    originalCalendar = require.cache[calendarPath];
  require.cache[calendarPath] = { exports: { calendarTodayIn: () => null } };
  let committed;
  try {
    // A valid saved draft must survive missing runtime tzdata. Neither preview
    // nor commit can use UTC to bypass the reviewed future boundary.
    const authorityTables = [
      "paideuo_v2_structural_revision_drafts",
      "paideuo_v2_publication_selections",
      "paideuo_v2_published_executions",
      "paideuo_v2_revisions",
    ];
    const stored = () => authorityTables.map((name) => f.table(name).map((r) => r.values));
    const savedWhileUnavailable = structural.save(
      hierarchyEvent(f, id, { ...body, operationId: "save-structure-without-tzdata" }),
    ).data;
    assert.equal(savedWhileUnavailable.replayed, false);
    assert.notEqual(savedWhileUnavailable.draftId, saved.draftId);
    const beforeUnavailable = structuredClone(stored());
    assert.equal(structural.save(hierarchyEvent(f, id, body)).data.replayed, true);
    for (const [name, args] of [
      ["preview_program_structural_revision", { programId: id, draftId: saved.draftId }],
      ["commit_program_structural_revision", { programId: id, ...confirm }],
    ]) {
      assert.throws(() => mcp.run({ app: f.app }, principal, name, args), {
        status: 503,
        message: /timezone is unavailable on the server/,
      });
    }
    assert.deepEqual(stored(), beforeUnavailable);
    require.cache[calendarPath] = { exports: { calendarTodayIn: () => "2027-01-05" } };
    const mcpPreview = mcp.run({ app: f.app }, principal, "preview_program_structural_revision", {
      programId: id,
      draftId: saved.draftId,
    }).value;
    assert.deepEqual(mcpPreview, planned);
    committed = mcp.run({ app: f.app }, principal, "commit_program_structural_revision", {
      programId: id,
      ...confirm,
    }).value;
  } finally {
    if (originalCalendar) require.cache[calendarPath] = originalCalendar;
    else delete require.cache[calendarPath];
  }
  assert.equal(committed.publicationVersion, 2);
  assert.equal(structural.commit(hierarchyEvent(f, id, confirm), "2027-01-05").data.replayed, true);
  assert.deepEqual(
    f
      .table("paideuo_v2_published_executions")
      .slice(0, original.length)
      .map((r) => r.values),
    original,
  );
  assert.equal(f.table("paideuo_v2_published_executions").length, original.length + 1);
  const workspace = require("./program-model-v2-published-workspace.cjs").read(
    hierarchyEvent(f, id, {}),
  ).data;
  assert.equal(workspace.anchor.endLocalDate, "2027-01-10");
  assert.deepEqual(
    workspace.cycles.map((c) => [c.key, c.days.length, c.assignments.length]),
    [
      ["phase-1-micro-1", 3, 1],
      ["phase-1-micro-2", 4, 1],
    ],
  );
  assert.equal(workspace.cycles[1].days[0].protectedRest, true);
  const current = structural.get(hierarchyEvent(f, id, {})).data;
  assert.equal(current.publicationVersion, 2);
  assert.equal(current.model.cycles.find((c) => c.key === "phase-1").revision, 2);
  assert.equal(
    current.model.instances.find((i) => i.key === "phase-1-micro-2").definitionRevision,
    1,
  );
  assert.equal(
    require("./program-model-v2-anchor.cjs").read(hierarchyEvent(f, id, {})).data.endLocalDate,
    "2027-01-10",
  );
  const receipt = f
    .table("paideuo_v2_revisions")
    .find((r) => r.getString("operation_id") === confirm.operationId);
  const state = receipt.get("after_state");
  receipt.set("after_state", {
    ...state,
    structure: {
      ...state.structure,
      anchor: { ...state.structure.anchor, endLocalDate: "2027-01-11" },
    },
  });
  assert.throws(() => structural.get(hierarchyEvent(f, id, {})), { status: 409 });
  receipt.set("after_state", state);
  assert.throws(
    () => structural.preview(hierarchyEvent(f, id, { draftId: saved.draftId }), "2027-01-05"),
    { status: 409 },
  );
});

test("unpublished canonical structural drafts preserve intentions, allow variable cycles, and publish through the same authority", () => {
  const f = setup(),
    id = phaseCreate(f).data.id;
  const structural = require("./program-model-v2-structural-revision.cjs");
  const mcp = require("./mcp-v2-program.cjs"),
    principal = { ownerId: "owner1" };
  const call = (tool, args) =>
    mcp.run({ app: f.app }, principal, tool, { programId: id, ...args }).value;
  const get = () => call("get_program_structural_revision", {});
  const save = (model, op, start = "2027-02-01") => {
    const b = get();
    return call("save_program_structural_draft", {
      model,
      operationId: op,
      expectedPublicationVersion: 0,
      expectedAuthorityBasis: b.authorityBasis,
      effectiveLocalDate: start,
    });
  };
  const review = (d) => call("preview_program_structural_revision", { draftId: d.draftId });
  const confirmation = (d, op) => {
    const p = review(d);
    return {
      draftId: d.draftId,
      operationId: op,
      previewHash: p.previewHash,
      previewId: p.previewId,
    };
  };
  const initial = get();
  assert.equal(initial.publicationVersion, 0);
  assert.equal(initial.anchor.endLocalDate, null);
  append(f, id, { ...phaseCommand, microcycleDays: 3, repeatCount: 2 }, 1);
  const key = "session-12345678-0000-4000-8000-000000000001";
  const pattern = {
    phaseKey: "phase-1",
    days: [
      {
        dayIndex: 1,
        kind: "training",
        protectedRest: false,
        workouts: [
          { key, type: "workout", title: "Unassigned technique", notes: "Preserve this note" },
        ],
      },
    ],
    tracks: [],
  };
  const p = phased.previewPattern(hierarchyEvent(f, id, pattern)).data;
  phased.confirmPattern(
    hierarchyEvent(f, id, {
      ...pattern,
      previewHash: p.previewHash,
      operationId: "phase-pattern:12345678-0000-4000-8000-000000000001",
    }),
  );
  const before = get();
  assert.equal(
    before.model.relativeDays.find((d) => d.dayIndex === 1).prescriptions[0].prescription.notes,
    "Preserve this note",
  );
  const model = structuredClone(before.model);
  model.cycles.find((c) => c.key === "phase-1").durationDays = 7;
  model.cycles.push({
    key: "variant",
    kind: "micro",
    parentKey: "phase-1",
    durationDays: 4,
    position: 2,
  });
  const repeat = model.instances.find((i) => i.key === "phase-1-micro-2");
  repeat.cycleKey = "variant";
  repeat.endRelativeDayExclusive = 8;
  model.instances.find((i) => i.key === "phase-1-1").endRelativeDayExclusive = 8;
  model.relativeDays.push({
    cycleKey: "variant",
    dayIndex: 1,
    kind: "rest",
    protectedRest: true,
    prescriptions: [],
  });
  const draft = save(model, "unpublished-save"),
    stale = save(model, "unpublished-stale");
  const preview = review(draft);
  assert.equal(preview.commitEnabled, true);
  assert.equal(preview.proposedPublicationVersion, 0);
  assert.ok(preview.publicationBlockers.some((b) => b.code === "unassigned_sessions"));
  assert.ok(preview.publicationBlockers.some((b) => b.code === "missing_components"));
  const confirm = confirmation(draft, "unpublished-commit");
  f.app.failTable = "paideuo_v2_revisions";
  assert.throws(() => structural.commit(hierarchyEvent(f, id, confirm)), /injected save failure/);
  f.app.failTable = "";
  const result = call("commit_program_structural_revision", confirm);
  assert.equal(result.draftRevision, 1);
  assert.equal(result.publicationVersion, 0);
  assert.equal(structural.commit(hierarchyEvent(f, id, confirm)).data.replayed, true);
  assert.throws(() => review(stale), { status: 409 });
  assert.throws(() => phased.previewPattern(hierarchyEvent(f, id, pattern)), { status: 409 });
  assert.equal(f.table("paideuo_v2_cycles").length, 2);
  for (const table of [
    "schedule_anchors",
    "execution_staging",
    "execution_reservations",
    "published_executions",
    "native_authority",
  ])
    assert.equal(f.table("paideuo_v2_" + table).length, 0, table);
  const graph = get().model;
  const intent = graph.relativeDays.find((d) => d.cycleKey === "phase-1-micro").prescriptions[0];
  const snapshot = intent.prescription;
  snapshot.components = [
    {
      key: "warm",
      name: "Warm-up",
      instructions: "",
      durationMin: 15,
      durationMax: 15,
      classification: "other",
    },
  ];
  delete intent.prescription;
  intent.binding = { trackKey: "technique", ruleKey: key };
  graph.tracks.push({
    key: "technique",
    name: "Technique",
    scopeCycleKey: "phase-1-micro",
    temporalBasis: "cycle_relative",
    range: { mode: "inherit" },
    recurrence: { kind: "each_cycle_instance", dayIndices: [1] },
    prescriptionRules: [{ key, version: 1, when: { dayIndex: 1 }, snapshot }],
  });
  const ready = save(graph, "ready-save");
  call("commit_program_structural_revision", confirmation(ready, "ready-commit"));
  const committedGraph = get().model;
  const committedState = get();
  const audit = require("./program-model-v2-revision-export.cjs").read(
    hierarchyEvent(f, id, {}),
  ).data;
  assert.deepEqual(audit.model, committedGraph);
  assert.equal(audit.stateHash, committedState.authorityBasis);
  const reuse = require("./program-model-v2-session-reuse.cjs");
  const canonical = require("./program-model-v2-draft-authoring.cjs").selection(
    f.app,
    id,
    "owner1",
  );
  const template = reuse.templateFromCanonical(f.app, "owner1", canonical, {
    cycleKey: "phase-1-micro",
    sessionKey: key,
    stateHash: committedState.authorityBasis,
    name: "Technique template",
  });
  assert.equal(template.name, "Technique template");
  assert.equal(template.description, "Preserve this note");
  assert.equal(template.components[0].name, "Warm-up");
  assert.throws(
    () =>
      reuse.templateFromCanonical(f.app, "owner1", canonical, {
        cycleKey: "phase-1-micro",
        sessionKey: key,
        stateHash: "0".repeat(64),
        name: "Stale",
      }),
    { status: 409 },
  );
  const schedule = call("preview_program_phase_schedule", { cycleIndex: 2 });
  assert.equal(schedule.cycle.days.length, 4);
  assert.equal(schedule.cycle.days[0].protectedRest, true);
  assert.equal(schedule.publicationReady, true, JSON.stringify(schedule.blockers));
  const pub = call("confirm_program_phase_publication", {
    expectedPreviewHash: schedule.publicationPreviewHash,
    operationId: "phase-publish:12345678-0000-4000-8000-000000000001",
  });
  assert.equal(pub.publishedCount, 1);
  assert.equal(structural.commit(hierarchyEvent(f, id, confirm)).data.replayed, true);
  const workspace = require("./program-model-v2-published-workspace.cjs").read(
    hierarchyEvent(f, id, {}),
  ).data;
  assert.deepEqual(
    workspace.cycles.map((c) => c.days.length),
    [3, 4],
  );
  assert.equal(workspace.anchor.startLocalDate, "2027-02-01");
  assert.equal(workspace.anchor.endLocalDate, "2027-02-07");
  assert.equal(f.table("paideuo_v2_native_authority").length, 0);
  assert.throws(() => get(), { status: 409 });
  const activation = require("./program-model-v2-native-activation.cjs");
  const triggerSql = new Map(
    [...activation.statements(), ...activation.selectionStatements()].map((sql) => [
      sql.split(" ")[2],
      sql,
    ]),
  );
  global.DynamicModel = class {
    constructor(fields) {
      Object.assign(this, fields);
    }
  };
  global.$security.randomStringWithAlphabet = () => String(++next).padStart(15, "0");
  global.arrayOf = () => [];
  f.app.db = () => ({
    newQuery: () => ({
      all: (rows) => rows.push(...Array.from(triggerSql, ([name, sql]) => ({ name, sql }))),
    }),
  });
  const activated = activation.preview(hierarchyEvent(f, id, {})).data;
  activation.confirm(
    hierarchyEvent(f, id, {
      operationId: "initial-canonical-selection",
      expectedBasisHash: activated.basisHash,
      expectedAuthorityVersion: 0,
    }),
  );
  assert.equal(get().publicationVersion, 1);
  assert.deepEqual(get().model, committedGraph);
  const receipt = f
    .table("paideuo_v2_revisions")
    .find((r) => r.getString("operation_id") === "ready-commit");
  receipt.get("after_state").result.authorityBasis = "0".repeat(64);
  assert.throws(() => get(), { status: 409 });
});

test("single-cycle native drafts can enter canonical structural authoring and be deleted before publication", () => {
  const f = setup(),
    id = f.call().data.id;
  const structural = require("./program-model-v2-structural-revision.cjs");
  const read = () => structural.get(hierarchyEvent(f, id, {})).data;
  const base = read();
  assert.equal(base.publicationVersion, 0);
  assert.equal(base.model.instances.length, 2);
  const model = structuredClone(base.model);
  model.relativeDays.push({
    cycleKey: model.cycles[0].key,
    dayIndex: 1,
    kind: "rest",
    protectedRest: true,
    prescriptions: [],
  });
  const saved = structural.save(
    hierarchyEvent(f, id, {
      operationId: "single-save",
      expectedPublicationVersion: 0,
      expectedAuthorityBasis: base.authorityBasis,
      effectiveLocalDate: "2027-01-05",
      model,
    }),
  ).data;
  const preview = structural.preview(hierarchyEvent(f, id, { draftId: saved.draftId })).data;
  structural.commit(
    hierarchyEvent(f, id, {
      draftId: saved.draftId,
      operationId: "single-commit",
      previewId: preview.previewId,
      previewHash: preview.previewHash,
    }),
  );
  assert.equal(read().anchor.startLocalDate, "2027-01-05");
  assert.equal(
    require("./program-model-v2-anchor.cjs").read(hierarchyEvent(f, id, {})).data.startLocalDate,
    "2027-01-05",
  );
  require("./program-model-v2-lifecycle.cjs").remove(f.app, id, "owner1");
  assert.equal(f.table("paideuo_v2_structural_revision_drafts").length, 0);
  assert.equal(f.table("paideuo_programs").length, 0);
});

test("athlete planning versions pin shared sessions, protect owner boundaries, and gate publication on placement", () => {
  const f = setup(),
    programId = phaseCreate(f).data.id;
  const mcp = require("./mcp-v2-program.cjs"),
    library = require("./program-model-v2-planning-library.cjs");
  const principal = { ownerId: "owner1" };
  const invoke = (name, args, owner = principal) =>
    mcp.run({ app: f.app }, owner, name, args).value;
  const write = (kind, key, expectedVersion, payload, operationId = key + ":" + expectedVersion) =>
    invoke("save_athlete_planning_entity", { kind, key, expectedVersion, payload, operationId });
  const reference = ({ key, version, contentHash }) => ({ key, version, contentHash });
  const read = () => invoke("get_athlete_planning_workspace", {});
  const empty = read();
  assert.deepEqual(empty.sessionPrescription, []);
  const goal = write("trainingGoal", "send-v8", 0, {
    title: "Send V8",
    category: "climbing",
    targetDate: "2027-12-31",
    target: { kind: "milestone", description: "One V8 send" },
    status: "active",
    evidenceReferences: [],
  });
  const definition = new Record(f.app.findCollectionByNameOrId("paideuo_performance_definitions"), {
    owner: "owner1",
    source: "athlete",
    fields: [{ key: "addedLoad", type: "number", unit: "kg" }],
  });
  f.app.save(definition);
  const evidence = new Record(f.app.findCollectionByNameOrId("paideuo_performance_records"), {
    owner: "owner1",
    definition_id: definition.id,
  });
  f.app.save(evidence);
  const metricGoal = {
    title: "Add load",
    category: "strength",
    targetDate: null,
    status: "active",
    metricDefinitionId: definition.id,
    target: {
      kind: "numeric",
      comparison: "at_least",
      value: 25,
      unit: "kg",
      fieldKey: "addedLoad",
    },
    evidenceReferences: [evidence.id],
  };
  assert.equal(
    write("trainingGoal", "metric", 0, metricGoal).payload.metricDefinitionId,
    definition.id,
  );
  assert.throws(
    () =>
      write("trainingGoal", "wrong-unit", 0, {
        ...metricGoal,
        target: { ...metricGoal.target, unit: "lb" },
      }),
    { status: 400 },
  );
  const season = write("seasonPlanEntry", "winter-camp", 0, {
    title: "Camp",
    kind: "camp",
    startLocalDate: "2027-02-01",
    endLocalDate: "2027-02-05",
    status: "tentative",
    programId,
    goalReferences: [reference(goal)],
  });
  assert.equal(season.payload.status, "tentative");
  assert.equal(f.table("paideuo_v2_published_executions").length, 0);
  const recovery = write("recoveryProtocol", "rest", 0, {
    title: "Rest",
    purpose: "Recovery",
    status: "active",
    activities: [{ title: "Gentle walk", durationMinutes: 20 }],
    assessments: ["Readiness"],
  });
  append(f, programId, { ...phaseCommand, microcycleDays: 3, repeatCount: 2 }, 1);
  const program = (name, args = {}) => invoke(name, { programId, ...args });
  const base = program("get_program_structural_revision");
  const model = structuredClone(base.model);
  const cycleKey = model.cycles.find((c) => c.kind === "micro").key;
  const phaseKey = model.cycles.find((c) => c.kind === "meso").key;
  const prescription = {
    title: "Board session",
    sessionType: "climbing",
    description: "",
    notes: "",
    plannedDurationMin: 30,
    plannedDurationMax: 45,
    plannedIntensity: null,
    optional: false,
    components: [
      {
        key: "board",
        name: "Board",
        instructions: "",
        durationMin: 30,
        durationMax: 45,
        classification: "movement",
        targets: {
          climbing: {
            problemCount: 5,
            maxAttemptsPerProblem: 4,
            maxTotalAttempts: 15,
            restSeconds: 180,
            selectionCriteria: "Hard problems",
            stoppingConditions: ["Technique deterioration"],
          },
        },
      },
    ],
  };
  const payload = { title: prescription.title, status: "active", prescription };
  const first = write("sessionPrescription", "board-session", 0, payload);
  assert.equal(write("sessionPrescription", "board-session", 0, payload).replayed, true);
  const secondPayload = {
    ...payload,
    prescription: { ...prescription, notes: "Different emphasis" },
  };
  const second = write("sessionPrescription", "board-session", 1, secondPayload);
  assert.equal(second.version, 2);
  assert.throws(() => write("sessionPrescription", "board-session", 1, secondPayload, "stale"), {
    status: 409,
  });
  assert.throws(() => write("sessionPrescription", "board-session", 0, secondPayload), {
    status: 409,
  });
  assert.equal(read().sessionPrescription[0].versions.length, 2);
  assert.deepEqual(invoke("get_athlete_planning_workspace", {}, { ownerId: "owner2" }), empty);
  assert.throws(
    () =>
      invoke(
        "save_athlete_planning_entity",
        {
          kind: "seasonPlanEntry",
          key: "bad",
          operationId: "foreign-goal",
          expectedVersion: 0,
          payload: { ...season.payload, programId: undefined, goalReferences: [reference(goal)] },
        },
        { ownerId: "owner2" },
      ),
    { status: 400 },
  );
  assert.deepEqual(library.get(hierarchyEvent(f, programId, {})).data, read());
  const malformed = structuredClone(payload);
  malformed.prescription.components[0].targets.climbing.maxTotalAttempts = 2;
  assert.throws(() => write("sessionPrescription", "malformed", 0, malformed), { status: 400 });
  model.relativeDays = [
    {
      cycleKey,
      dayIndex: 1,
      kind: "training",
      protectedRest: false,
      prescriptions: ["a", "b"].map((key) => ({
        key,
        type: "workout",
        binding: { trackKey: key, ruleKey: key },
      })),
    },
    { cycleKey, dayIndex: 2, kind: "rest", protectedRest: true, prescriptions: [] },
  ];
  model.tracks = ["a", "b"].map((key) => ({
    key,
    name: key,
    scopeCycleKey: cycleKey,
    temporalBasis: "cycle_relative",
    range: { mode: "inherit" },
    recurrence: { kind: "each_cycle_instance", dayIndices: [1] },
    prescriptionRules: [
      { key, version: 1, when: { dayIndex: 1 }, snapshot: structuredClone(prescription) },
    ],
  }));
  model.planning = {
    trainingTracks: [{ key: "climbing", name: "Climbing" }],
    trackPhaseBindings: [{ trainingTrackKey: "climbing", phaseKey, trackKeys: ["a", "b"] }],
    goalBindings: [{ goal: reference(goal), cycleKey: phaseKey }],
    dayPolicies: [
      {
        cycleKey,
        dayIndex: 1,
        flexibility: "movable",
        maxDurationMinutes: 100,
        windows: [
          {
            key: "am",
            startLocalTime: "07:00",
            endLocalTime: "10:00",
            location: "Gym",
            equipment: ["Board"],
          },
        ],
      },
      {
        cycleKey,
        dayIndex: 2,
        flexibility: "fixed",
        windows: [],
        recoveryProtocol: reference(recovery),
      },
    ],
    placements: ["a", "b"].map((assignmentKey, i) => ({
      cycleKey,
      dayIndex: 1,
      assignmentKey,
      windowKey: "am",
      startLocalTime: i ? "07:30" : "07:00",
      order: i + 1,
      durationMinutes: 45,
      flexibility: "fixed",
      location: "Gym",
      equipment: ["Board"],
      minSpacingMinutes: 5,
    })),
    prescriptionLinks: ["a", "b"].map((trackKey) => ({
      trackKey,
      ruleKey: trackKey,
      prescription: reference(first),
    })),
  };
  const save = (model, operationId) => {
    const b = program("get_program_structural_revision");
    return program("save_program_structural_draft", {
      model,
      operationId,
      expectedPublicationVersion: 0,
      expectedAuthorityBasis: b.authorityBasis,
      effectiveLocalDate: "2027-02-01",
    });
  };
  const commit = (draft, operationId) => {
    const p = program("preview_program_structural_revision", { draftId: draft.draftId });
    program("commit_program_structural_revision", {
      draftId: draft.draftId,
      operationId,
      previewId: p.previewId,
      previewHash: p.previewHash,
    });
    return p;
  };
  const forged = structuredClone(model);
  forged.planning.prescriptionLinks[0].prescription = reference(second);
  assert.throws(() => save(forged, "forged"), /snapshot differs/);
  const badPlacement = save(model, "planning-invalid-placement");
  const preview = commit(badPlacement, "planning-commit-invalid");
  assert.ok(preview.publicationBlockers.some((b) => b.code === "session_spacing"));
  assert.equal(
    program("preview_program_phase_schedule", { cycleIndex: 1 }).publicationReady,
    false,
  );
  const fixed = program("get_program_structural_revision").model;
  fixed.planning.placements[1].startLocalTime = "08:00";
  // Update exactly one assignment, preserving the other pin.
  fixed.planning.prescriptionLinks[1].prescription = reference(second);
  fixed.tracks[1].prescriptionRules[0].snapshot = secondPayload.prescription;
  assert.throws(() => save(fixed, "missing-version-increment"), /new rule version/);
  fixed.tracks[1].prescriptionRules[0].version = 2;
  const ready = commit(save(fixed, "planning-valid-placement"), "planning-commit-valid");
  assert.deepEqual(ready.publicationBlockers, []);
  const schedule = program("preview_program_phase_schedule", { cycleIndex: 1 });
  assert.equal(schedule.cycle.days[0].sessions[0].prescriptionReference.version, 1);
  assert.equal(schedule.cycle.days[0].sessions[1].prescriptionReference.version, 2);
  assert.equal(schedule.cycle.days[1].dayPolicy.recoveryProtocol.key, "rest");
  // New library revisions neither change the selected draft basis nor rewrite seals.
  const archive = write("sessionPrescription", "board-session", 2, {
    ...secondPayload,
    status: "archived",
  });
  assert.equal(archive.version, 3);
  const updated = program("preview_program_phase_schedule", { cycleIndex: 1 });
  assert.equal(updated.publicationPreviewHash, schedule.publicationPreviewHash);
  const publication = program("confirm_program_phase_publication", {
    expectedPreviewHash: updated.publicationPreviewHash,
    operationId: "phase-publish:12345678-0000-4000-8000-000000000009",
  });
  assert.equal(publication.publishedCount, 4);
  const workspace = program("get_published_program_workspace");
  assert.equal(
    workspace.cycles[0].assignments.find((a) => a.sourceAssignmentKey === "a").sourcePrescription
      .version,
    1,
  );
  assert.equal(
    workspace.cycles[0].assignments.find((a) => a.sourceAssignmentKey === "b").sourcePrescription
      .version,
    2,
  );
  assert.equal(workspace.cycles[0].assignments[0].trainingTrackKey, "climbing");
  assert.equal(workspace.cycles[0].assignments[0].sourcePlacement.durationMinutes, 45);
  assert.equal(workspace.cycles[0].days[1].dayPolicy.recoveryProtocol.key, "rest");
  assert.equal(f.table("paideuo_v2_session_prescriptions").length, 3);
  // Once selected, a shared pattern edit cannot change its earlier instance.
  const activation = require("./program-model-v2-native-activation.cjs");
  const triggerSql = new Map(
    [...activation.statements(), ...activation.selectionStatements()].map((sql) => [
      sql.split(" ")[2],
      sql,
    ]),
  );
  global.DynamicModel = class {
    constructor(fields) {
      Object.assign(this, fields);
    }
  };
  global.$security.randomStringWithAlphabet = () => String(++next).padStart(15, "0");
  global.arrayOf = () => [];
  f.app.db = () => ({
    newQuery: () => ({
      all: (rows) => rows.push(...Array.from(triggerSql, ([name, sql]) => ({ name, sql }))),
    }),
  });
  const activated = activation.preview(hierarchyEvent(f, programId, {})).data;
  activation.confirm(
    hierarchyEvent(f, programId, {
      operationId: "planning-selection",
      expectedBasisHash: activated.basisHash,
      expectedAuthorityVersion: 0,
    }),
  );
  const selected = program("get_program_structural_revision");
  const affected = structuredClone(selected.model);
  affected.planning.placements[0].startLocalTime = "07:10";
  const draft = program("save_program_structural_draft", {
    model: affected,
    operationId: "change-shared-placement",
    expectedPublicationVersion: selected.publicationVersion,
    expectedAuthorityBasis: selected.authorityBasis,
    effectiveLocalDate: "2027-02-04",
  });
  assert.throws(
    () =>
      require("./program-model-v2-structural-revision.cjs").preview(
        hierarchyEvent(f, programId, { draftId: draft.draftId }),
        "2027-02-01",
      ),
    /historical microcycle/,
  );
});

test("P2 review evidence, recommendation, goal history and confirmed structural decision are versioned and atomic", () => {
  const f = setup(),
    id = phaseCreate(f).data.id;
  append(f, id, { ...phaseCommand, microcycleDays: 3, repeatCount: 2 }, 1);
  const key = "session-12345678-0000-4000-8000-000000000001";
  const trackKey = "track-12345678-0000-4000-8000-000000000001";
  const command = {
    phaseKey: "phase-1",
    days: [
      {
        dayIndex: 1,
        kind: "training",
        protectedRest: false,
        workouts: [
          {
            key,
            type: "workout",
            title: "Technique",
            notes: "",
            components: [
              {
                key: "component-12345678-0000-4000-8000-000000000001",
                title: "Warm-up",
                durationMinutes: 15,
              },
            ],
          },
        ],
      },
      { dayIndex: 2, kind: "rest", protectedRest: true, workouts: [] },
    ],
    tracks: [{ key: trackKey, name: "Climbing", workoutKeys: [key] }],
  };
  const pattern = phased.previewPattern(hierarchyEvent(f, id, command)).data;
  phased.confirmPattern(
    hierarchyEvent(f, id, {
      ...command,
      operationId: "phase-pattern:12345678-0000-4000-8000-000000000001",
      previewHash: pattern.previewHash,
    }),
  );
  const review = phased.previewSchedule(hierarchyEvent(f, id, { cycleIndex: 1 })).data;
  require("./program-model-v2-phase-publication.cjs").confirm(
    hierarchyEvent(f, id, {
      expectedPreviewHash: review.publicationPreviewHash,
      operationId: "phase-publish:12345678-0000-4000-8000-000000000001",
    }),
  );
  const activation = require("./program-model-v2-native-activation.cjs");
  const triggerSql = new Map(
    [...activation.statements(), ...activation.selectionStatements()].map((sql) => [
      sql.split(" ")[2],
      sql,
    ]),
  );
  global.DynamicModel = class {
    constructor(fields) {
      Object.assign(this, fields);
    }
  };
  global.$security.randomStringWithAlphabet = () => String(++next).padStart(15, "0");
  global.arrayOf = () => [];
  f.app.db = () => ({
    newQuery: () => ({
      all: (rows) => rows.push(...Array.from(triggerSql, ([name, sql]) => ({ name, sql }))),
    }),
  });
  const activationPreview = activation.preview(hierarchyEvent(f, id, {})).data;
  activation.confirm(
    hierarchyEvent(f, id, {
      operationId: "activate-structure",
      expectedBasisHash: activationPreview.basisHash,
      expectedAuthorityVersion: 0,
    }),
  );
  const structural = require("./program-model-v2-structural-revision.cjs");
  const mcp = require("./mcp-v2-program.cjs"),
    principal = { ownerId: "owner1" };
  const base = mcp.run({ app: f.app }, principal, "get_program_structural_revision", {
    programId: id,
  }).value;
  const model = structuredClone(base.model);
  // Keep the first microcycle and identity; give the second instance a new
  // independent four-day definition and a protected-rest day.
  model.cycles.find((c) => c.key === "phase-1").durationDays = 7;
  model.cycles.push({
    key: "unique-variant",
    kind: "micro",
    parentKey: "phase-1",
    durationDays: 4,
    position: 2,
  });
  const second = model.instances.find((i) => i.key === "phase-1-micro-2");
  second.cycleKey = "unique-variant";
  second.endRelativeDayExclusive = 8;
  model.instances.find((i) => i.key === "phase-1-1").endRelativeDayExclusive = 8;
  model.relativeDays.push({
    cycleKey: "unique-variant",
    dayIndex: 1,
    kind: "rest",
    protectedRest: true,
    prescriptions: [],
  });
  const variantTrack = "track-12345678-0000-4000-8000-000000000002";
  const variantSession = "session-12345678-0000-4000-8000-000000000002";
  model.relativeDays.push({
    cycleKey: "unique-variant",
    dayIndex: 2,
    kind: "training",
    protectedRest: false,
    prescriptions: [
      {
        key: variantSession,
        type: "workout",
        binding: { trackKey: variantTrack, ruleKey: variantSession },
      },
    ],
  });
  model.tracks.push({
    key: variantTrack,
    name: "Variant",
    scopeCycleKey: "unique-variant",
    temporalBasis: "cycle_relative",
    range: { mode: "inherit" },
    recurrence: { kind: "each_cycle_instance", dayIndices: [2] },
    prescriptionRules: [
      {
        key: variantSession,
        version: 1,
        when: { dayIndex: 2 },
        snapshot: { ...model.tracks[0].prescriptionRules[0].snapshot, title: "Variant workout" },
      },
    ],
  });
  const body = {
    operationId: "save-structure",
    expectedPublicationVersion: base.publicationVersion,
    expectedAuthorityBasis: base.authorityBasis,
    effectiveLocalDate: "2027-01-07",
    model,
  };
  const saved = mcp.run({ app: f.app }, principal, "save_program_structural_draft", {
    programId: id,
    ...body,
  }).value;
  assert.equal(structural.save(hierarchyEvent(f, id, body)).data.replayed, true);
  assert.throws(
    () => structural.save(hierarchyEvent(f, id, { ...body, effectiveLocalDate: "2027-01-06" })),
    { status: 409 },
  );
  assert.throws(
    () =>
      structural.preview(hierarchyEvent(f, id, { draftId: saved.draftId }, "owner2"), "2027-01-05"),
    NotFoundError,
  );

  const calendarPath = require.resolve("./calendar-sessions.js"),
    originalCalendar = require.cache[calendarPath];
  let lifecycleToday = "2027-01-05";
  require.cache[calendarPath] = { exports: { calendarTodayIn: () => lifecycleToday } };
  const Module = require("node:module"),
    fs = require("node:fs"),
    path = require("node:path");
  const loaded = [];
  const load = (filename) => {
    if (require.cache[filename]) return require.cache[filename].exports;
    const source = new Module(filename, module);
    source.filename = filename;
    source.paths = Module._nodeModulePaths(__dirname);
    source.require = (id) =>
      id.endsWith(".js") && id.startsWith(__dirname) ? load(id) : require(id);
    require.cache[filename] = source;
    loaded.push(filename);
    source._compile(fs.readFileSync(filename, "utf8"), filename);
    return source.exports;
  };
  try {
    for (const filename of ["metrics.js", "daily-check-ins.js"])
      load(path.join(__dirname, filename));
    const call = (tool, args) => mcp.run({ app: f.app }, principal, tool, args).value;
    const reference = ({ key, version, contentHash }) => ({ key, version, contentHash });
    const field = { key: "addedLoad", type: "number", unit: "kg" };
    const def = new Record(f.app.findCollectionByNameOrId("paideuo_performance_definitions"), {
      owner: "owner1",
      source: "athlete",
      version: 1,
      fields: [field],
    });
    f.app.save(def);
    const metric = new Record(f.app.findCollectionByNameOrId("paideuo_performance_records"), {
      owner: "owner1",
      definition_id: def.id,
      definition_version: 1,
      definition_snapshot: { id: def.id, version: 1, fields: [field] },
      recorded_at: "2027-01-04T12:00:00Z",
      local_date: "2027-01-04",
      values: { addedLoad: 25 },
      revision: 1,
    });
    f.app.save(metric);
    const saveEntity = (kind, key, payload) =>
      call("save_athlete_planning_entity", {
        kind,
        key,
        expectedVersion: 0,
        operationId: key,
        payload,
      });
    const rule = saveEntity("progressionRule", "rule-load", {
      title: "Increase load",
      programId: id,
      status: "active",
      metric: { kind: "performance", metricDefinitionId: def.id, fieldKey: field.key, unit: "kg" },
      criterion: { comparison: "at_least", threshold: 20, aggregation: "all", minimumSamples: 1 },
      recommendation: {
        scope: "program",
        action: "increase",
        description: "Consider a revised block.",
      },
    });
    const goal = saveEntity("trainingGoal", "goal-load", {
      title: "Added load",
      category: "strength",
      targetDate: "2027-01-06",
      target: {
        kind: "numeric",
        comparison: "at_least",
        value: 20,
        unit: "kg",
        fieldKey: field.key,
      },
      metricDefinitionId: def.id,
      status: "active",
      evidenceReferences: [metric.id],
    });
    const goalPreview = call("preview_goal_assessment", { goal: reference(goal) });
    assert.equal(goalPreview.status, "met");
    assert.equal(goalPreview.metByDeadline, true);
    const goalBody = {
      goal: reference(goal),
      expectedVersion: 0,
      expectedEvidenceHash: goalPreview.evidenceHash,
      operationId: "assess-goal",
      interpretation: "Threshold reached.",
    };
    const firstGoal = call("save_goal_assessment", goalBody);
    assert.equal(call("save_goal_assessment", goalBody).replayed, true);
    const service = require("./program-model-v2-period-reviews.cjs");
    const list = call("list_training_period_reviews", { programId: id });
    assert.deepEqual(
      new Set(list.periods.map((p) => p.selector.kind)),
      new Set(["program", "calendarWeek", "microcycle", "mesocycle"]),
    );
    const period = { kind: "microcycle", cycleInstanceKey: "phase-1-micro-1" };
    const read = () => call("preview_training_period_review", { programId: id, period });
    const preview = read();
    assert.deepEqual(preview, service.preview(hierarchyEvent(f, id, { period })).data);
    assert.equal(preview.evidence.progression[0].status, "eligible");
    assert.equal(preview.evidence.publicationVersion, 1);
    assert.throws(
      () => service.preview(hierarchyEvent(f, id, { period }, "owner2")),
      NotFoundError,
    );
    const body = {
      period,
      expectedVersion: 0,
      expectedEvidenceHash: preview.evidenceHash,
      operationId: "save-review",
      notes: {
        worked: "Technique",
        didNotWork: "",
        recoveryObservations: "",
        adjustments: "Consider a variant.",
      },
    };
    const savedReview = call("save_training_period_review", { programId: id, ...body });
    assert.equal(service.save(hierarchyEvent(f, id, body)).data.replayed, true);
    assert.throws(
      () => service.save(hierarchyEvent(f, id, { ...body, operationId: "stale-review" })),
      { status: 409 },
    );
    const propose = {
      programId: id,
      key: "decision-load",
      expectedVersion: 0,
      operationId: "propose-review",
      review: reference(savedReview),
      interpretation: "Threshold reached.",
      progressionRule: reference(rule),
      proposal: { kind: "structural", draftId: saved.draftId },
    };
    const decision = call("propose_review_decision", propose);
    assert.equal(decision.payload.status, "proposed");
    assert.equal(structural.get(hierarchyEvent(f, id, {})).data.publicationVersion, 1);
    const apply = {
      programId: id,
      key: decision.key,
      expectedVersion: 1,
      operationId: "approve-review",
      decision: reference(decision),
      confirm: true,
    };
    f.app.failTable = "paideuo_v2_review_decisions";
    assert.throws(() => call("apply_review_decision", apply), /injected save failure/);
    f.app.failTable = "";
    assert.equal(structural.get(hierarchyEvent(f, id, {})).data.publicationVersion, 1);
    const applied = call("apply_review_decision", apply);
    assert.equal(applied.payload.status, "applied");
    assert.equal(applied.payload.resultingRevision.publicationVersion, 2);
    assert.ok(applied.payload.resultingRevision.revisionReceiptId);
    assert.equal(call("apply_review_decision", apply).replayed, true);
    assert.equal(structural.get(hierarchyEvent(f, id, {})).data.publicationVersion, 2);
    assert.deepEqual(
      service.list(hierarchyEvent(f, id, {})).data.reviews[0].latest.payload,
      savedReview.payload,
    );
    metric.set("values", { addedLoad: 15 });
    metric.set("revision", 2);
    assert.throws(
      () =>
        call("save_goal_assessment", {
          ...goalBody,
          expectedVersion: 1,
          operationId: "stale-goal",
        }),
      { status: 409 },
    );
    const nextGoal = call("preview_goal_assessment", { goal: reference(goal) });
    assert.equal(nextGoal.status, "not_met");
    call("save_goal_assessment", {
      ...goalBody,
      expectedVersion: 1,
      operationId: "correct-goal",
      expectedEvidenceHash: nextGoal.evidenceHash,
    });
    const history = call("list_goal_assessments", {}).assessments[0].versions;
    assert.equal(history.length, 2);
    assert.deepEqual(history[0].payload, firstGoal.payload);
    assert.equal(history[1].payload.latest.revision, 2);
    // Completion is an owner-scoped lifecycle operation, never a publication
    // or workout-history rewrite. A future session blocks the transition.
    const lifecycle = require("./program-model-v2-lifecycle.cjs");
    const future = call("preview_program_completion", { programId: id });
    assert.equal(future.canComplete, false);
    assert.ok(future.future > 0);
    const input = {
      confirm: true,
      expectedAuthorityVersion: future.authorityVersion,
      expectedBasisHash: future.basisHash,
    };
    assert.throws(() => call("complete_native_program", { programId: id, ...input }), {
      status: 409,
    });
    lifecycleToday = "2027-02-01";
    const previewCompletion = call("preview_program_completion", { programId: id });
    assert.deepEqual(
      previewCompletion,
      lifecycle.previewCompletion(hierarchyEvent(f, id, {})).data,
    );
    assert.equal(previewCompletion.canComplete, true);
    assert.ok(previewCompletion.outstanding > 0);
    assert.throws(
      () => lifecycle.previewCompletion(hierarchyEvent(f, id, {}, "owner2")),
      NotFoundError,
    );
    assert.throws(
      () => lifecycle.completeNative(hierarchyEvent(f, id, { ...input, confirm: false })),
      { status: 400 },
    );
    assert.throws(
      () =>
        lifecycle.completeNative(
          hierarchyEvent(f, id, { ...input, expectedBasisHash: "b".repeat(64) }),
        ),
      { status: 409 },
    );
    const before = structuredClone(structural.get(hierarchyEvent(f, id, {})).data);
    const evidenceBefore = structuredClone(service.list(hierarchyEvent(f, id, {})).data);
    const runtime = require("./program-model-v2-runtime.cjs");
    const runtimeBefore = runtime.get(hierarchyEvent(f, id, {})).data;
    assert.deepEqual(call("complete_native_program", { programId: id, ...input }), {
      id,
      status: "completed",
    });
    assert.deepEqual(lifecycle.completeNative(hierarchyEvent(f, id, input)).data, {
      id,
      status: "completed",
    });
    const closedProgram = f.table("paideuo_programs").find((p) => p.id === id);
    assert.equal(closedProgram.getString("status"), "draft");
    assert.equal(lifecycle.status(f.app, closedProgram), "completed");
    assert.equal(f.table("paideuo_v2_program_completions").length, 1);
    assert.deepEqual(structural.get(hierarchyEvent(f, id, {})).data, before);
    assert.deepEqual(service.list(hierarchyEvent(f, id, {})).data, evidenceBefore);
    assert.deepEqual(runtime.get(hierarchyEvent(f, id, {})).data, runtimeBefore);
    assert.throws(
      () =>
        structural.save(
          hierarchyEvent(f, id, {
            operationId: "closed-structure",
            model: before.model,
            effectiveLocalDate: before.anchor.startLocalDate,
            expectedPublicationVersion: before.publicationVersion,
            expectedAuthorityBasis: before.authorityBasis,
          }),
        ),
      { status: 409 },
    );
  } finally {
    for (const filename of loaded) delete require.cache[filename];
    if (originalCalendar) require.cache[calendarPath] = originalCalendar;
    else delete require.cache[calendarPath];
  }
});

test("whole program reuse creates and verifies an independent rebased canonical draft", () => {
  const f = setup(),
    id = f.call().data.id;
  const reuse = require("./program-model-v2-program-reuse.cjs");
  const structural = require("./program-model-v2-structural-revision.cjs");
  const before = structural.get(hierarchyEvent(f, id, {})).data;
  const preview = reuse.preview(hierarchyEvent(f, id, {})).data;
  const body = {
    name: "Next Capacity",
    objective: "Repeat",
    startLocalDate: "2027-05-10",
    timezone: "America/Chicago",
    operationId: "00000000-0000-4000-8000-000000000123",
    expectedBasisHash: preview.basisHash,
  };
  assert.throws(() => reuse.preview(hierarchyEvent(f, id, {}, "owner2")), NotFoundError);
  assert.throws(
    () => reuse.reuse(hierarchyEvent(f, id, { ...body, expectedBasisHash: "a".repeat(64) })),
    { status: 409 },
  );
  assert.equal(f.table("paideuo_programs").length, 1);
  f.app.failTable = "paideuo_v2_structural_revision_drafts";
  assert.throws(() => reuse.reuse(hierarchyEvent(f, id, body)), /injected save failure/);
  assert.equal(f.table("paideuo_programs").length, 1);
  f.app.failTable = null;
  const copied = reuse.reuse(hierarchyEvent(f, id, body));
  assert.equal(copied.status, 201);
  assert.notEqual(copied.data.id, id);
  const after = structural.get(hierarchyEvent(f, copied.data.id, {})).data;
  assert.equal(after.publicationVersion, 0);
  assert.equal(after.anchor.startLocalDate, "2027-05-10");
  assert.equal(after.anchor.endLocalDate, "2027-05-27");
  assert.equal(after.anchor.timezone, "America/Chicago");
  assert.equal(after.model.programKey, copied.data.id);
  assert.equal(after.model.instances.length, before.model.instances.length);
  assert.deepEqual(structural.get(hierarchyEvent(f, id, {})).data, before);
  assert.equal(reuse.reuse(hierarchyEvent(f, id, body)).data.replayed, true);
  assert.throws(() => reuse.reuse(hierarchyEvent(f, id, { ...body, name: "Different" })), {
    status: 409,
  });
  assert.equal(f.table("paideuo_v2_publication_selections").length, 0);
  assert.equal(f.table("paideuo_v2_execution_results").length, 0);
});

test("terminal successor preserves seals, blocks downloaded authority and supports empty selection, reuse and MCP parity", () => {
  const f = setup(),
    id = phaseCreate(f).data.id;
  append(f, id, { ...phaseCommand, microcycleDays: 3, repeatCount: 2 }, 1);
  const key = "session-12345678-0000-4000-8000-000000000001";
  const command = {
    phaseKey: "phase-1",
    days: [
      {
        dayIndex: 1,
        kind: "training",
        protectedRest: false,
        workouts: [
          {
            key,
            type: "workout",
            title: "Technique",
            notes: "",
            components: [
              {
                key: "component-12345678-0000-4000-8000-000000000001",
                title: "Warm-up",
                durationMinutes: 15,
              },
            ],
          },
        ],
      },
      { dayIndex: 2, kind: "rest", protectedRest: true, workouts: [] },
    ],
    tracks: [
      { key: "track-12345678-0000-4000-8000-000000000001", name: "Climbing", workoutKeys: [key] },
    ],
  };
  const pattern = phased.previewPattern(hierarchyEvent(f, id, command)).data;
  phased.confirmPattern(
    hierarchyEvent(f, id, {
      ...command,
      previewHash: pattern.previewHash,
      operationId: "phase-pattern:12345678-0000-4000-8000-000000000001",
    }),
  );
  const review = phased.previewSchedule(hierarchyEvent(f, id, { cycleIndex: 1 })).data;
  require("./program-model-v2-phase-publication.cjs").confirm(
    hierarchyEvent(f, id, {
      expectedPreviewHash: review.publicationPreviewHash,
      operationId: "phase-publish:12345678-0000-4000-8000-000000000001",
    }),
  );
  const activation = require("./program-model-v2-native-activation.cjs");
  const triggerSql = new Map(
    [...activation.statements(), ...activation.selectionStatements()].map((sql) => [
      sql.split(" ")[2],
      sql,
    ]),
  );
  global.DynamicModel = class {
    constructor(fields) {
      Object.assign(this, fields);
    }
  };
  global.$security.randomStringWithAlphabet = () => String(++next).padStart(15, "0");
  global.arrayOf = () => [];
  f.app.db = () => ({
    newQuery: () => ({
      all: (rows) => rows.push(...Array.from(triggerSql, ([name, sql]) => ({ name, sql }))),
    }),
  });
  const activationPreview = activation.preview(hierarchyEvent(f, id, {})).data;
  activation.confirm(
    hierarchyEvent(f, id, {
      operationId: "activate-termination",
      expectedBasisHash: activationPreview.basisHash,
      expectedAuthorityVersion: 0,
    }),
  );
  const native = require("./program-model-v2-native-read.cjs"),
    lifecycle = require("./program-model-v2-lifecycle.cjs");
  const original = native.read(f.app, id, "owner1");
  // Training context reuses the audited publication from the calendar instead
  // of re-reading seals, receipts and result evidence to obtain cycle labels.
  const trainingContext = require("./program-model-v2-training-context.cjs");
  const contextReads = [];
  let contextFenceQueries = 0;
  const originalDb = f.app.db;
  f.app.db = () => {
    const db = originalDb();
    return {
      newQuery: (...args) => {
        contextFenceQueries++;
        return db.newQuery(...args);
      },
    };
  };
  const findRecords = f.app.findRecordsByFilter;
  f.app.findRecordsByFilter = (table, ...args) => {
    contextReads.push(table);
    return findRecords(table, ...args);
  };
  const contextDate = original.plan.items[0].plannedLocalDate;
  const context = trainingContext.read({
    app: f.app,
    auth: { id: "owner1" },
    request: { url: { query: () => ({ get: () => contextDate }) } },
    json: (status, data) => ({ status, data }),
  });
  f.app.findRecordsByFilter = findRecords;
  f.app.db = originalDb;
  assert.equal(context.status, 200);
  assert.equal(contextFenceQueries, 1, "training context must verify the native selection once");
  assert.deepEqual(
    context.data.workouts.map((w) => [w.sessionId, w.day, w.dayCount, w.tracks]),
    [["v2-runtime:" + original.plan.items[0].executionId, 1, 3, ["Climbing"]]],
  );
  assert.ok(context.data.restDays.some((day) => day.protectedRest));
  assert.equal(
    contextReads.filter((table) => table === "paideuo_v2_execution_results").length,
    1,
    "training context must not repeat the selection and completion evidence queries",
  );

  // The compact read uses the verified calendar selection, including a
  // rest-only window, and does not re-read full native authority or results.
  const overviewService = require("./schedule-overview.cjs");
  const nativeCalendar = require("./program-model-v2-native-calendar.cjs");
  const restDate = context.data.restDays.find((day) => day.protectedRest).date;
  const params = { owner: "owner1", start: restDate, end: restDate };
  let overviewFenceQueries = 0;
  f.app.db = () => ({
    newQuery: (...args) => {
      overviewFenceQueries++;
      return originalDb().newQuery(...args);
    },
  });
  const evidenceReads = [];
  f.app.findRecordsByFilter = (table, ...args) => {
    evidenceReads.push(table);
    return findRecords(table, ...args);
  };
  try {
    f.app.runInTransaction((db) => {
      const inspected = nativeCalendar.inspect(db, params);
      const compact = overviewService.context(
        db,
        params,
        { native: inspected, sessions: inspected.sessions },
        [],
      );
      assert.deepEqual(compact.sessions, []);
      assert.equal(compact.cycles.length, 1);
      assert.equal(compact.cycles[0].days.length, 1);
      assert.equal(compact.cycles[0].days[0].date, restDate);
      assert.equal(compact.cycles[0].days[0].protectedRest, true);
      assert.equal(compact.restDays[0].date, restDate);
      assert.equal(compact.unactivated, false);
    });
    assert.equal(overviewFenceQueries, 1);
    assert.equal(
      evidenceReads.filter((table) => table === "paideuo_v2_execution_results").length,
      1,
    );
    const annual = require("./program-model-v2-annual-plan.cjs");
    // Recover cycle geometry from the same verified selection even on a
    // rest-only date. No re-read of the fence or completion evidence.
    overviewFenceQueries = 0;
    evidenceReads.length = 0;
    f.app.runInTransaction((db) => {
      const report = annual.read(db, "owner1", restDate, restDate, [], { includeSessions: false });
      assert.equal(report.programs.length, 1);
      assert.equal(report.programs[0].cycles.length, 1);
      assert.deepEqual(report.sessions, []);
    });
    assert.equal(overviewFenceQueries, 1);
    assert.equal(
      evidenceReads.filter((table) => table === "paideuo_v2_execution_results").length,
      1,
    );
    overviewFenceQueries = 0;
    evidenceReads.length = 0;
    f.app.runInTransaction((db) => {
      const directory = nativeCalendar.inspect(db, { owner: "owner1", includeSessions: false });
      assert.deepEqual([...directory.represented.keys()], [id]);
      assert.deepEqual(directory.sessions, []);
    });
    assert.equal(overviewFenceQueries, 1);
    assert.equal(
      evidenceReads.filter((table) => table === "paideuo_v2_execution_results").length,
      1,
    );
  } finally {
    f.app.db = originalDb;
    f.app.findRecordsByFilter = findRecords;
  }

  const before = structuredClone(f.table("paideuo_v2_published_executions").map((r) => r.values));
  const service = require("./program-model-v2-program-termination.cjs");
  const mcp = require("./mcp-v2-program.cjs"),
    principal = { ownerId: "owner1" };
  const source = mcp.run({ app: f.app }, principal, "preview_program_reuse", {
    programId: id,
  }).value;
  assert.equal(source.publicationVersion, 1);
  const copy = mcp.run({ app: f.app }, principal, "reuse_native_program", {
    programId: id,
    expectedBasisHash: source.basisHash,
    name: "Technique repeat",
    objective: "Repeat",
    startLocalDate: "2027-06-01",
    timezone: source.timezone,
    operationId: "00000000-0000-4000-8000-000000000123",
  }).value;
  const graph = require("./program-model-v2-structural-revision.cjs").get(
    hierarchyEvent(f, copy.id, {}),
  ).data;
  assert.equal(graph.model.tracks[0].prescriptionRules[0].snapshot.title, "Technique");
  assert.equal(
    graph.model.relativeDays.some((d) => d.protectedRest),
    true,
  );
  assert.equal(graph.anchor.startLocalDate, "2027-06-01");
  assert.equal(graph.publicationVersion, 0);
  const today = "2026-12-01";
  const preview = service.preview(hierarchyEvent(f, id, {}), today).data;
  assert.equal(preview.canceledCount, 2);
  assert.equal(preview.retainedCount, 0);
  assert.equal(preview.ready, true);
  const retainedPreview = service.preview(
    hierarchyEvent(f, id, {}),
    original.plan.items[0].plannedLocalDate,
  ).data;
  assert.equal(retainedPreview.retainedCount, 1);
  assert.equal(retainedPreview.canceledCount, 1);
  assert.throws(() => service.preview(hierarchyEvent(f, id, {}, "owner2"), today), NotFoundError);
  const request = {
    confirm: true,
    previewHash: preview.previewHash,
    operationId: "00000000-0000-4000-8000-000000000456",
  };
  const download = require("./program-model-v2-download-authority.cjs");
  const binding = {
    deviceKey: "phone",
    executionId: original.plan.items[0].executionId,
    publicationVersion: 1,
    snapshotHash: original.plan.seals.find(
      (s) => s.executionId === original.plan.items[0].executionId,
    ).snapshotHash,
  };
  download.download(hierarchyEvent(f, id, { ...binding, operationId: "download" }));
  const blocked = service.preview(hierarchyEvent(f, id, {}), today).data;
  assert.equal(blocked.ready, false);
  assert.equal(blocked.conflicts[0].code, "downloaded_unreconciled");
  assert.throws(() => service.terminate(hierarchyEvent(f, id, request), today), { status: 409 });
  download.release(
    hierarchyEvent(f, id, { ...binding, operationId: "release", downloadSequence: 1 }),
  );
  const fresh = service.preview(hierarchyEvent(f, id, {}), today).data;
  assert.equal(fresh.ready, true);
  assert.throws(() => service.terminate(hierarchyEvent(f, id, request), today), { status: 409 });
  const confirmed = { ...request, previewHash: fresh.previewHash };
  f.app.failTable = "paideuo_v2_program_completions";
  assert.throws(
    () => service.terminate(hierarchyEvent(f, id, confirmed), today),
    /injected save failure/,
  );
  assert.equal(native.read(f.app, id, "owner1").authorityVersion, 1);
  f.app.failTable = null;
  const ended = service.terminate(hierarchyEvent(f, id, confirmed), today).data;
  assert.equal(ended.lifecycleStatus, "completed");
  assert.equal(ended.publicationVersion, 2);
  assert.equal(service.terminate(hierarchyEvent(f, id, confirmed), today).data.replayed, true);
  assert.equal(f.table("paideuo_v2_program_completions").length, 1);
  assert.equal(
    lifecycle.status(
      f.app,
      f.table("paideuo_programs").find((p) => p.id === id),
    ),
    "completed",
  );
  assert.deepEqual(native.read(f.app, id, "owner1").plan.items, []);
  const withdrawal = f
    .table("paideuo_v2_revisions")
    .find((r) => r.getString("operation_id") === "end-program:" + confirmed.operationId);
  assert.deepEqual(
    new Set(withdrawal.get("affected_ids")),
    new Set(original.basis.executions.map((e) => e.publicationId)),
  );

  assert.deepEqual(
    f.table("paideuo_v2_published_executions").map((r) => r.values),
    before,
  );
  assert.throws(
    () => download.download(hierarchyEvent(f, id, { ...binding, operationId: "after-end" })),
    { status: 409 },
  );
  assert.equal(
    lifecycle.previewCompletion(hierarchyEvent(f, id, {}), today).data.canComplete,
    false,
  );
  assert.equal(
    mcp.run({ app: f.app }, principal, "preview_program_reuse", { programId: id }).value
      .publicationVersion,
    2,
  );
  assert.equal(
    mcp.run({ app: f.app }, principal, "terminate_native_program", { programId: id, ...confirmed })
      .value.replayed,
    true,
  );
});

test("canonical draft interchange round-trips committed variable cycles, exact pins and private references", () => {
  const f = setup();
  const id = phaseCreate(f).data.id;
  append(f, id, { ...phaseCommand, microcycleDays: 3, repeatCount: 2 }, 1);
  append(f, id, { ...phaseCommand, name: "Peak", microcycleDays: 5, repeatCount: 1 }, 2);
  const structural = require("./program-model-v2-structural-revision.cjs");
  const transfer = require("./program-model-v2-canonical-transfer.cjs");
  const library = require("./program-model-v2-planning-library.cjs");
  const mcp = require("./mcp-v2-program.cjs");
  const event = (body, owner = "owner1", programId = id) =>
    hierarchyEvent(f, programId, body, owner);
  const invoke = (name, args, ownerId = "owner1") =>
    mcp.run(event({}, ownerId), { ownerId }, name, args);
  const exercise = (owner) => {
    const row = new Record(f.app.findCollectionByNameOrId("paideuo_exercises"), {
      owner,
      is_loaded: true,
    });
    f.app.save(row);
    return row.id;
  };
  const sourceExercise = exercise("owner1"),
    targetExercise = exercise("owner2");
  const prescription = {
    title: "Pulls",
    sessionType: "strength",
    trainingPeriod: "midday",
    description: "",
    notes: "",
    plannedDurationMin: 20,
    plannedDurationMax: 30,
    plannedIntensity: null,
    components: [
      {
        key: "pull",
        name: "Pull",
        instructions: "",
        durationMin: 20,
        exerciseId: sourceExercise,
        classification: "strength",
        targets: { sets: 3, reps: "5", load: { value: 5, unit: "kg" } },
      },
    ],
  };
  const { trainingPeriod: _period, ...pin } = prescription;
  const write = (owner, kind, key, payload, expectedVersion = 0) => {
    const { version, contentHash } = library.save(
      event(
        {
          kind,
          key,
          payload,
          expectedVersion,
          operationId: "save-" + key + "-" + expectedVersion,
        },
        owner,
      ),
    ).data;
    return { key, version, contentHash };
  };
  const goal = {
    title: "Capacity",
    category: "strength",
    targetDate: null,
    target: { kind: "milestone", description: "Build capacity" },
    status: "planned",
    evidenceReferences: [],
  };
  const protocol = {
    title: "Rest",
    status: "active",
    purpose: "Recovery",
    activities: [{ title: "Walk" }],
    assessments: [],
  };
  const srcPin = write("owner1", "sessionPrescription", "source-pin", {
    title: pin.title,
    status: "active",
    prescription: pin,
  });
  write(
    "owner1",
    "sessionPrescription",
    "source-pin",
    { title: pin.title, status: "active", prescription: { ...pin, notes: "New version" } },
    1,
  );
  const srcGoal = write("owner1", "trainingGoal", "source-goal", goal);
  const srcRecovery = write("owner1", "recoveryProtocol", "source-recovery", protocol);
  const targetPinPayload = {
    title: pin.title,
    status: "active",
    prescription: { ...pin, components: [{ ...pin.components[0], exerciseId: targetExercise }] },
  };
  const incorrectPin = write("owner2", "sessionPrescription", "target-pin", {
    ...targetPinPayload,
    prescription: { ...targetPinPayload.prescription, notes: "Wrong" },
  });
  const targetPin = write("owner2", "sessionPrescription", "target-pin", targetPinPayload, 1);
  const targetGoal = write("owner2", "trainingGoal", "target-goal", goal);
  const targetRecovery = write("owner2", "recoveryProtocol", "target-recovery", protocol);
  const base = structural.get(event({})).data,
    model = structuredClone(base.model);
  const cycle = model.cycles.find((c) => c.kind === "micro");
  const cycleKey = cycle.key,
    phaseKey = cycle.parentKey;
  model.relativeDays = [
    {
      cycleKey,
      dayIndex: 1,
      kind: "training",
      protectedRest: false,
      prescriptions: [
        { key: "a", type: "workout", binding: { trackKey: "strength", ruleKey: "pulls" } },
        { key: "b", type: "workout", prescription: structuredClone(prescription) },
      ],
    },
    { cycleKey, dayIndex: 2, kind: "rest", protectedRest: true, prescriptions: [] },
  ];
  model.tracks = [
    {
      key: "strength",
      scopeCycleKey: cycleKey,
      name: "Strength",
      temporalBasis: "cycle_relative",
      range: { mode: "inherit" },
      recurrence: { kind: "each_cycle_instance", dayIndices: [1] },
      prescriptionRules: [
        { key: "pulls", version: 2, when: { dayIndex: 1, ordinals: [1] }, snapshot: prescription },
      ],
    },
  ];
  model.planning = {
    trainingTracks: [
      { key: "strength-global", name: "Strength", color: "teal", defaultPriority: "required" },
    ],
    trackPhaseBindings: [
      { trainingTrackKey: "strength-global", phaseKey, trackKeys: ["strength"] },
    ],
    goalBindings: [{ goal: srcGoal, cycleKey: phaseKey }],
    dayPolicies: [
      {
        cycleKey,
        dayIndex: 1,
        flexibility: "fixed",
        windows: [{ key: "morning", startLocalTime: "07:00", endLocalTime: "09:00" }],
      },
      { cycleKey, dayIndex: 2, flexibility: "fixed", windows: [], recoveryProtocol: srcRecovery },
    ],
    placements: [
      {
        cycleKey,
        dayIndex: 1,
        assignmentKey: "a",
        windowKey: "morning",
        startLocalTime: "07:00",
        order: 1,
        durationMinutes: 30,
        flexibility: "fixed",
      },
    ],
    prescriptionLinks: [
      { trackKey: "strength", ruleKey: "pulls", prescription: srcPin },
      { cycleKey, dayIndex: 1, assignmentKey: "b", prescription: srcPin },
    ],
  };
  // Explicit ordinal selector is part of the assignment, not an occurrence edit.
  model.relativeDays[0].prescriptions[0].binding.activeOrdinals = [1];
  const saved = structural.save(
    event({
      operationId: "canonical-transfer-source",
      expectedPublicationVersion: 0,
      expectedAuthorityBasis: base.authorityBasis,
      effectiveLocalDate: "2027-03-01",
      model,
    }),
  ).data;
  const review = structural.preview(event({ draftId: saved.draftId })).data;
  structural.commit(
    event({
      draftId: saved.draftId,
      operationId: "canonical-transfer-source-commit",
      previewId: review.previewId,
      previewHash: review.previewHash,
    }),
  );
  const committed = structural.get(event({})).data;
  const notCommitted = structuredClone(committed.model);
  notCommitted.planning.trainingTracks[0].name = "Uncommitted";
  structural.save(
    event({
      operationId: "uncommitted-transfer-source",
      expectedPublicationVersion: 0,
      expectedAuthorityBasis: committed.authorityBasis,
      effectiveLocalDate: committed.anchor.startLocalDate,
      model: notCommitted,
    }),
  );
  const document = transfer.exportTransfer(event({})).data;
  assert.deepEqual(invoke("export_v2_canonical_draft", { programId: id }).value, document);
  assert.throws(() => transfer.exportTransfer(event({}, "owner2")), NotFoundError);
  assert.equal(document.anchor.endLocalDate, "2027-03-11");
  assert.deepEqual(document.model, committed.model);
  assert.deepEqual(document.references, {
    exercises: [sourceExercise],
    sessionPrescriptions: [srcPin],
    trainingGoals: [srcGoal],
    recoveryProtocols: [srcRecovery],
  });
  assert.equal(document.model.planning.trainingTracks[0].name, "Strength");
  const mappings = {
    exercises: [{ source: sourceExercise, target: targetExercise }],
    sessionPrescriptions: [{ source: srcPin, target: targetPin }],
    trainingGoals: [{ source: srcGoal, target: targetGoal }],
    recoveryProtocols: [{ source: srcRecovery, target: targetRecovery }],
  };
  const body = {
    name: "Imported capacity",
    operationId: "00000000-0000-4000-8000-000000000131",
    document,
    mappings,
  };
  const importAs = (body, owner = "owner2") => transfer.importTransfer(event(body, owner));
  const tampered = structuredClone(body);
  tampered.document.model.planning.trainingTracks[0].name = "Changed";
  assert.throws(() => importAs(tampered), /hash differs/);
  const missing = structuredClone(body);
  missing.mappings.exercises = [];
  assert.throws(() => importAs(missing), /exactly one mapping/);
  const foreign = structuredClone(body);
  foreign.mappings.exercises[0].target = sourceExercise;
  assert.throws(() => importAs(foreign), { status: 400 });
  const wrongPin = structuredClone(body);
  wrongPin.mappings.sessionPrescriptions[0].target = incorrectPin;
  assert.throws(() => importAs(wrongPin), /snapshot differs/);
  const unsupported = structuredClone(body);
  unsupported.document.model.relativeDays[1].recoveryAssignment = { kind: "one_off" };
  const { transferHash: _hash, ...unsigned } = unsupported.document;
  unsupported.document.transferHash = $security.sha256(
    require("./program-model-v2-domain.cjs").serialize(unsigned),
  );
  assert.throws(() => importAs(unsupported), /unsupported content/);
  assert.equal(f.table("paideuo_programs").length, 1);
  f.app.failTable = "paideuo_v2_structural_revision_drafts";
  assert.throws(() => importAs(body), /injected save failure/);
  f.app.failTable = null;
  assert.equal(f.table("paideuo_programs").length, 1);
  const imported = invoke("import_v2_canonical_draft", body, "owner2");
  assert.equal(imported.status, 201);
  const newId = imported.value.programId;
  assert.notEqual(newId, id);
  const target = structural.get(event({}, "owner2", newId)).data;
  assert.equal(target.publicationVersion, 0);
  assert.equal(target.model.programKey, newId);
  assert.deepEqual(
    target.model.instances.map(({ key, startRelativeDay, endRelativeDayExclusive }) => ({
      key,
      startRelativeDay,
      endRelativeDayExclusive,
    })),
    committed.model.instances.map(({ key, startRelativeDay, endRelativeDayExclusive }) => ({
      key,
      startRelativeDay,
      endRelativeDayExclusive,
    })),
  );
  assert.deepEqual(
    target.model.tracks[0].prescriptionRules[0].snapshot.components,
    targetPinPayload.prescription.components,
  );
  assert.equal(target.model.tracks[0].prescriptionRules[0].version, 2);
  assert.deepEqual(
    target.model.planning.prescriptionLinks.map((l) => l.prescription),
    [targetPin, targetPin],
  );
  assert.deepEqual(target.model.planning.goalBindings[0].goal, targetGoal);
  assert.deepEqual(target.model.planning.dayPolicies[1].recoveryProtocol, targetRecovery);
  const reexported = transfer.exportTransfer(event({}, "owner2", newId)).data;
  assert.deepEqual(reexported.references, {
    exercises: [targetExercise],
    sessionPrescriptions: [targetPin],
    trainingGoals: [targetGoal],
    recoveryProtocols: [targetRecovery],
  });
  assert.deepEqual(reexported.anchor, document.anchor);
  assert.deepEqual(importAs(body), {
    status: 200,
    data: {
      programId: newId,
      transferHash: document.transferHash,
      publicationVersion: 0,
      replayed: true,
    },
  });
  assert.throws(() => importAs({ ...body, name: "Changed" }), { status: 409 });
  assert.throws(
    () =>
      phased.create(
        event(
          {
            name: body.name,
            objective: document.metadata.objective,
            startLocalDate: document.anchor.startLocalDate,
            timezone: document.anchor.timezone,
            operationId: body.operationId,
          },
          "owner2",
        ),
      ),
    { status: 409 },
  );
  for (const table of [
    "paideuo_v2_publication_selections",
    "paideuo_v2_native_authority",
    "paideuo_v2_execution_results",
    "paideuo_v2_published_executions",
  ])
    assert.equal(f.table(table).length, 0);
  assert.deepEqual(transfer.exportTransfer(event({})).data, document);
});

test("canonical transfer supports an empty details-only draft without granting runtime authority", () => {
  const f = setup(),
    id = phaseCreate(f).data.id;
  const transfer = require("./program-model-v2-canonical-transfer.cjs");
  const structural = require("./program-model-v2-structural-revision.cjs");
  const document = transfer.exportTransfer(hierarchyEvent(f, id, {})).data;
  assert.equal(document.anchor.endLocalDate, null);
  const imported = transfer.importTransfer(
    hierarchyEvent(f, "", {
      name: "Empty copy",
      operationId: "00000000-0000-4000-8000-000000000132",
      document,
      mappings: {
        exercises: [],
        sessionPrescriptions: [],
        trainingGoals: [],
        recoveryProtocols: [],
      },
    }),
  );
  assert.equal(imported.status, 201);
  const target = structural.get(hierarchyEvent(f, imported.data.programId, {})).data;
  assert.equal(target.publicationVersion, 0);
  assert.deepEqual(target.model.cycles, []);
  assert.equal(target.anchor.endLocalDate, null);
});
