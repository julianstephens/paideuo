/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");
const retirement = require("./program-model-v2-legacy-retirement.cjs");
const { edges, guard } = require("./program-model-v2-v1-guard.cjs");
const migration = readFileSync(
  join(__dirname, "../pb_migrations/1760000106_v2_legacy_retirement_boundary.js"),
  "utf8",
);
const tables = Object.keys(retirement.programPaths);
const fixture = () => {
  const db = new DatabaseSync(":memory:");
  for (const [name, refs] of Object.entries(edges))
    db.exec(
      "CREATE TABLE " +
        name +
        " (id TEXT PRIMARY KEY, owner TEXT, value TEXT" +
        refs.map(([key]) => ", " + key + " TEXT").join("") +
        ")",
    );
  for (const name of tables.filter((t) => !Object.hasOwn(edges, t)))
    db.exec("CREATE TABLE " + name + " (id TEXT PRIMARY KEY, program TEXT, value TEXT)");
  db.exec(
    "CREATE TABLE paideuo_v2_native_authority (program TEXT); " +
      "CREATE TABLE paideuo_v2_schedule_anchors (program TEXT, operation_id TEXT); " +
      "CREATE TABLE paideuo_v2_revisions (program TEXT, operation_id TEXT, after_state TEXT);",
  );
  let up, down;
  vm.runInNewContext(migration, {
    migrate: (a, b) => {
      up = a;
      down = b;
    },
  });
  const app = { db: () => ({ newQuery: (sql) => ({ execute: () => db.exec(sql) }) }) };
  up(app);
  return { db, down: () => down(app) };
};
test("retirement migration fences all 14 legacy families without changing legacy/standalone data", () => {
  const { db, down } = fixture();
  try {
    const createGraph = (p) => {
      db.exec(
        "INSERT INTO paideuo_programs (id) VALUES ('" +
          p +
          "');" +
          "INSERT INTO paideuo_blocks (id,program) VALUES ('" +
          p +
          "b','" +
          p +
          "');" +
          "INSERT INTO paideuo_program_weeks (id,block) VALUES ('" +
          p +
          "w','" +
          p +
          "b');" +
          "INSERT INTO paideuo_session_slots (id,block) VALUES ('" +
          p +
          "s','" +
          p +
          "b');" +
          "INSERT INTO paideuo_session_prescriptions (id,program_week,slot) VALUES ('" +
          p +
          "p','" +
          p +
          "w','" +
          p +
          "s');" +
          "INSERT INTO paideuo_training_components (id,prescription) VALUES ('" +
          p +
          "c','" +
          p +
          "p');" +
          "INSERT INTO paideuo_program_schedules (id,program) VALUES ('" +
          p +
          "a','" +
          p +
          "');" +
          "INSERT INTO paideuo_schedule_revision_receipts (id,schedule) VALUES ('" +
          p +
          "r','" +
          p +
          "a');" +
          "INSERT INTO paideuo_scheduled_sessions (id,schedule) VALUES ('" +
          p +
          "t','" +
          p +
          "a');" +
          "INSERT INTO paideuo_session_completions (id,session) VALUES ('" +
          p +
          "d','" +
          p +
          "t');" +
          "INSERT INTO paideuo_workout_component_results (id,session) VALUES ('" +
          p +
          "e','" +
          p +
          "t');",
      );
      for (const table of tables.filter((t) => !Object.hasOwn(edges, t)))
        db.prepare("INSERT INTO " + table + " (id,program) VALUES (?,?)").run(p + table, p);
    };
    // Existing data may predate the migration; do not discard it.
    createGraph("legacy");
    createGraph("residual");
    db.exec("INSERT INTO paideuo_v2_schedule_anchors VALUES ('residual','native-create:op');");
    for (const table of tables) {
      assert.throws(
        () =>
          db.prepare("UPDATE " + table + " SET value = 'changed' WHERE id LIKE 'residual%'").run(),
        /Legacy program writes are retired/,
      );
      assert.throws(
        () => db.prepare("DELETE FROM " + table + " WHERE id LIKE 'residual%'").run(),
        /Legacy program writes are retired/,
      );
      assert.equal(
        db.prepare("SELECT count(*) AS n FROM " + table + " WHERE id LIKE 'residual%'").get().n,
        1,
      );
      db.prepare("UPDATE " + table + " SET value = 'allowed' WHERE id LIKE 'legacy%'").run();
    }
    // OLD and NEW relations are checked, including reparenting and the
    // prescription's second path when program_week is absent.
    assert.throws(
      () => db.exec("UPDATE paideuo_blocks SET program='residual' WHERE id='legacyb'"),
      /retired/,
    );
    assert.throws(
      () => db.exec("UPDATE paideuo_blocks SET program='legacy' WHERE id='residualb'"),
      /retired/,
    );
    assert.throws(
      () =>
        db.exec(
          "INSERT INTO paideuo_session_prescriptions (id,slot) VALUES ('slot-only','residuals')",
        ),
      /retired/,
    );
    assert.throws(
      () =>
        db.exec(
          "INSERT INTO paideuo_session_prescriptions (id,program_week) VALUES ('week-only','residualw')",
        ),
      /retired/,
    );
    for (const [program, marker] of [
      ["phased", "INSERT INTO paideuo_v2_revisions VALUES ('phased','phase-details:op','{}')"],
      [
        "canonical",
        "INSERT INTO paideuo_v2_revisions VALUES ('canonical','other','{\"kind\":\"native_canonical_draft\"}')",
      ],
      ["publication", "INSERT INTO paideuo_v2_native_authority VALUES ('publication')"],
    ]) {
      db.prepare("INSERT INTO paideuo_programs(id) VALUES (?)").run(program);
      db.exec(marker);
      assert.throws(
        () =>
          db.prepare("INSERT INTO paideuo_blocks (id,program) VALUES (?,?)").run(program, program),
        /retired/,
      );
      for (const table of tables.filter((t) => !Object.hasOwn(edges, t)))
        assert.throws(
          () =>
            db.prepare("INSERT INTO " + table + " (id,program) VALUES (?,?)").run(program, program),
          /retired/,
        );
    }
    db.exec(
      "INSERT INTO paideuo_scheduled_sessions(id,owner,schedule) VALUES ('one-off','owner','');" +
        "INSERT INTO paideuo_session_completions(id,session) VALUES ('one-off-d','one-off');" +
        "INSERT INTO paideuo_workout_component_results(id,session) VALUES ('one-off-e','one-off');" +
        "UPDATE paideuo_session_completions SET value='allowed' WHERE id='one-off-d'",
    );
    assert.equal(
      db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name LIKE 'pmv2_retire_%'").get().n,
      42,
    );
    down();
    assert.equal(
      db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name LIKE 'pmv2_retire_%'").get().n,
      0,
    );
    assert.equal(
      db.prepare("SELECT count(*) AS n FROM paideuo_scheduled_sessions WHERE id='one-off'").get().n,
      1,
    );
    db.exec("UPDATE paideuo_blocks SET value='restored' WHERE id='residualb'");
  } finally {
    db.close();
  }
});

test("legacy model guard and retirement readback distinguish native from compatibility and standalone", () => {
  global.ApiError = class extends Error {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  };
  const r = (id, data) => ({ id, getString: (key) => data[key] ?? "" });
  const native = r("native", { owner: "owner" }),
    legacy = r("legacy", { owner: "owner" });
  const anchor = r("anchor", { operation_id: "native-create:1" });
  const block = r("legacy-block", { program: "legacy" });
  const tables = new Map([
    ["paideuo_programs", [native, legacy]],
    ["paideuo_v2_schedule_anchors", [anchor]],
    ["paideuo_v2_revisions", []],
    ["paideuo_blocks", [block]],
    ["paideuo_scheduled_sessions", [r("standalone", { owner: "owner" })]],
  ]);
  const app = {
    hasTable: (t) => tables.has(t),
    findCollectionByNameOrId: () => {
      throw Error("no cutover");
    },
    findRecordById: (t, id) => tables.get(t).find((row) => row.id === id),
    findRecordsByFilter: (t, filter, _sort, _limit, _offset, params) => {
      if (params.id) return (tables.get(t) ?? []).filter((row) => row.id === params.id);
      if (t === "paideuo_v2_schedule_anchors")
        return params.programId === native.id ? [anchor] : [];
      if (t === "paideuo_blocks") return params.programId === legacy.id ? [block] : [];
      if (t === "paideuo_scheduled_sessions")
        return filter.includes('schedule = ""') ? tables.get(t) : [];
      return tables.get(t) ?? [];
    },
    runInTransaction: (fn) => fn(app),
  };
  assert.throws(() => guard(app, "paideuo_blocks", r("new", { program: native.id })), {
    status: 409,
  });
  assert.throws(() => guard(app, "paideuo_blocks", block, r("new", { program: native.id })), {
    status: 409,
  });
  assert.doesNotThrow(() => guard(app, "paideuo_blocks", block));
  const inventory = retirement.read({ app, auth: { id: "owner" }, json: (_status, data) => data });
  assert.equal(inventory.programs[0].disposition, "retired_for_program");
  assert.equal(inventory.programs[1].disposition, "compatibility_required");
  assert.equal(inventory.programs[1].legacyRows.paideuo_blocks, 1);
  assert.equal(inventory.standalone.paideuo_scheduled_sessions, 1);
  assert.equal(inventory.physicalRemovalReady, false);
  assert.deepEqual(inventory.blockers, [
    "legacy_program_consumers",
    "standalone_workout_history",
    "client_and_schema_dependency_verification",
  ]);
});

test("legacy cascade hooks tolerate already-deleted parents without bypassing surviving native paths", () => {
  global.ApiError = class extends Error {
    constructor(status, message) { super(message); this.status = status; }
  };
  const row = (id, data) => ({ id, getString: (key) => data[key] ?? "" });
  const anchor = row("anchor", { operation_id: "native-create:op" });
  const nativeBlock = row("native-block", { program: "native" });
  const nativeSlot = row("native-slot", { block: nativeBlock.id });
  const cutover = row("marker", { program: "unrelated-migrated" });
  const byTable = new Map([
    ["paideuo_blocks", [nativeBlock]],
    ["paideuo_session_slots", [nativeSlot]],
    ["paideuo_v2_cutover_authority", [cutover]],
    ["paideuo_v2_schedule_anchors", [anchor]],
    ["paideuo_v2_revisions", []],
  ]);
  const db = {
    hasTable: (table) => byTable.has(table),
    findCollectionByNameOrId: (table) => ({ name: table }),
    findRecordById: () => { throw new Error("record not found during cascade"); },
    findRecordsByFilter: (table, _filter, _sort, _limit, _offset, params = {}) => {
      if (table === "paideuo_v2_schedule_anchors")
        return params.programId === "native" ? [anchor] : [];
      if (table === "paideuo_v2_cutover_authority")
        return !params.programId || params.programId === "unrelated-migrated" ? [cutover] : [];
      const records = byTable.get(table) ?? [];
      return params.id ? records.filter((r) => r.id === params.id) : records;
    },
  };
  // The V1 session is already gone when its dependent completion/result hook runs.
  for (const table of ["paideuo_session_completions", "paideuo_workout_component_results"])
    assert.doesNotThrow(() => guard(db, table, row("dependent", { session: "deleted-session" })));
  assert.doesNotThrow(() => guard(db, "paideuo_schedule_revision_receipts", row("receipt", { schedule: "deleted-schedule" })));
  // A missing week does not hide a surviving path to a native program through the slot.
  assert.throws(() => guard(db, "paideuo_session_prescriptions", row("p", {
    program_week: "deleted-week", slot: nativeSlot.id,
  })), { status: 409 });
  // Checking the old relationship still prevents reparenting away from native.
  assert.throws(() => guard(db, "paideuo_session_prescriptions", row("p", { slot: "legacy-slot" }),
    row("p", { slot: nativeSlot.id })), { status: 409 });
  assert.throws(() => guard(db, "paideuo_blocks", row("b", { program: "unrelated-migrated" })), { status: 409 });
  // Query failures other than an absent row must surface rather than fail open.
  const query = db.findRecordsByFilter;
  db.findRecordsByFilter = (table, ...args) => {
    if (table === "paideuo_scheduled_sessions") throw Error("database unavailable");
    return query(table, ...args);
  };
  assert.throws(() => guard(db, "paideuo_session_completions", row("dependent", { session: "missing" })), /database unavailable/);
});
