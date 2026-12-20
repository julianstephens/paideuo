/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
global.__hooks = __dirname;
global.$security = { sha256: (value) => createHash("sha256").update(value).digest("hex") };
global.BadRequestError = class extends Error { constructor(message) { super(message); this.status = 400; } };
global.ApiError = class extends Error { constructor(status, message) { super(message); this.status = status; } };
global.NotFoundError = class extends Error {};
let next = 0;
global.Record = class {
  constructor(collection, values) {
    this.collection = collection.name;
    this.values = { ...values };
    this.id = String(++next).padStart(15, "0");
  }
  get(key) { return this.values[key]; }
  getString(key) {
    const value = this.get(key);
    return value == null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
  }
  getInt(key) { return Number(this.get(key) ?? 0); }
  set(key, value) { this.values[key] = value; }
};
const { create, isNativeCreated } = require("./program-model-v2-native-create.cjs");
const input = {
  name: "Winter Capacity", objective: "Build capacity",
  startLocalDate: "2027-01-01", timezone: "America/New_York",
  microcycleDays: 9, repeatCount: 2, operationId: "00000000-0000-4000-8000-000000000001",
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
    findRecordsByFilter: (name, _filter, _sort, _limit, _offset, params) => table(name).filter((row) =>
      (!params.owner || row.getString("owner") === params.owner) &&
      (!params.programId || (name === "paideuo_programs" ? row.id : row.getString("program")) === params.programId) &&
      (!params.operationId || row.getString("operation_id") === params.operationId)),
    save(row) {
      if (row.collection === app.failTable) throw Error("injected save failure");
      if (!table(row.collection).includes(row)) table(row.collection).push(row);
    },
    runInTransaction(fn) {
      const backup = new Map([...tables].map(([name, rows]) => [name, [...rows]]));
      try { fn(app); } catch (error) {
        tables.clear();
        for (const [name, rows] of backup) tables.set(name, rows);
        throw error;
      }
    },
  };
  const call = (body = input, owner = "owner1") => create({
    app, auth: { id: owner }, requestInfo: () => ({ body }),
    json: (status, data) => ({ status, data }),
  });
  return { app, table, call };
};
test("native creation atomically creates only a real repeated microcycle and authoritative horizon", () => {
  const f = setup(), created = f.call();
  assert.equal(created.status, 201);
  const id = created.data.id;
  assert.equal(created.data.anchor.startLocalDate, "2027-01-01");
  assert.equal(created.data.anchor.endLocalDate, "2027-01-18");
  assert.equal(created.data.anchor.revision, 1);
  assert.equal(f.table("paideuo_programs")[0].getString("status"), "draft");
  assert.equal(f.table("paideuo_v2_cycles")[0].getInt("duration_days"), 9);
  assert.deepEqual(f.table("paideuo_v2_cycle_instances").map(row => [
    row.getInt("start_relative_day"), row.getInt("end_relative_day_exclusive"),
  ]), [[1, 10], [10, 19]]);
  for (const name of ["paideuo_v2_tracks", "paideuo_v2_relative_days", "paideuo_v2_contributions",
    "paideuo_program_schedules", "paideuo_scheduled_sessions", "paideuo_v2_published_executions",
    "paideuo_v2_native_authority", "paideuo_v2_execution_results"])
    assert.equal(f.table(name).length, 0, name);
  assert.equal(isNativeCreated(f.app, id, "owner1"), true);
  assert.equal(isNativeCreated(f.app, id, "owner2"), false);
});
test("identical retry returns original ID, changed request conflicts, and owners are independent", () => {
  const f = setup(), first = f.call();
  const replay = f.call();
  assert.equal(replay.status, 200);
  assert.equal(replay.data.id, first.data.id);
  assert.equal(replay.data.replayed, true);
  assert.equal(f.table("paideuo_programs").length, 1);
  assert.throws(() => f.call({ ...input, objective: "different" }), { status: 409 });
  assert.throws(() => f.call({ ...input, name: " winter capacity ", operationId: "00000000-0000-4000-8000-000000000002" }), { status: 400 });
  assert.notEqual(f.call(input, "owner2").data.id, first.data.id);
  assert.equal(f.table("paideuo_programs").length, 2);
});
test("invalid civil dates, timezone, horizon, metadata or operation identity leave no records", () => {
  const f = setup();
  for (const patch of [
    { name: " " }, { startLocalDate: "2027-02-29" }, { timezone: "Invalid/Timezone" },
    { timezone: "Local" }, { microcycleDays: 0 }, { repeatCount: 520, microcycleDays: 365 },
    { operationId: "bad" }, { owner: "owner2" }, { startLocalDate: "9999-12-31" },
  ]) assert.throws(() => f.call({ ...input, ...patch }), { status: 400 });
  assert.equal(f.table("paideuo_programs").length, 0);
});
test("anchor write or source write failure rolls back the entire native program", () => {
  for (const name of ["paideuo_v2_cycle_instances", "paideuo_v2_schedule_anchors"]) {
    const f = setup();
    f.app.failTable = name;
    assert.throws(() => f.call(), /injected save failure/);
    for (const table of ["paideuo_programs", "paideuo_v2_cycles", "paideuo_v2_cycle_instances", "paideuo_v2_revisions", "paideuo_v2_schedule_anchors"])
      assert.equal(f.table(table).length, 0);
    f.app.failTable = "";
    assert.equal(f.call().status, 201);
  }
});
test("native creation never treats a malformed or changed receipt as a fresh request", () => {
  const f = setup(), first = f.call();
  f.table("paideuo_v2_revisions")[0].set("request_hash", "corrupt");
  assert.throws(() => f.call(), { status: 409 });
  assert.equal(f.table("paideuo_programs").length, 1);
  assert.equal(isNativeCreated(f.app, first.data.id, "owner1"), true);
});

test("V1-only schema repair remains writable but partial V2 schemas fail closed", () => {
  const f = setup();
  f.app.hasTable = () => false;
  f.app.findRecordsByFilter = () => { throw Error("missing table must not be queried"); };
  assert.equal(isNativeCreated(f.app, "legacy", "owner1"), false);
  f.app.hasTable = (name) => name === "paideuo_v2_revisions";
  assert.throws(() => isNativeCreated(f.app, "legacy", "owner1"), { status: 409 });
  f.app.hasTable = (name) => name === "paideuo_v2_schedule_anchors";
  assert.throws(() => isNativeCreated(f.app, "legacy", "owner1"), { status: 409 });
  f.app.hasTable = () => true;
  assert.throws(() => isNativeCreated(f.app, "legacy", "owner1"), /missing table/);
});
