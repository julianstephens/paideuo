/* oxlint-disable import/no-commonjs */
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  readdirSync,
} = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const test = require("node:test");

const root = resolve(__dirname, "../../..");
const migrations = join(root, "services/backend/pb_migrations");
const planner = join(root, "scripts/pocketbase-deployment-plan.py");
const expected = readdirSync(migrations)
  .filter((name) => /^\d{10}_.*\.js$/.test(name) && Number(name.slice(0, 10)) > 1760000074)
  .sort();

const fixture = (t) => {
  const home = mkdtempSync(join(tmpdir(), "paideuo-release-plan-"));
  const path = join(home, "data.db");
  const db = new DatabaseSync(path);
  let closed = false;
  const close = () => {
    if (!closed) db.close();
    closed = true;
  };
  t.after(() => {
    chmodSync(home, 0o700);
    close();
    rmSync(home, { recursive: true, force: true });
  });
  db.exec(
    "CREATE TABLE _collections (name TEXT PRIMARY KEY, fields TEXT); CREATE TABLE _migrations (file TEXT PRIMARY KEY)",
  );
  const collection = (name, fields = []) => {
    db.exec('CREATE TABLE "' + name + '" (id TEXT PRIMARY KEY)');
    db.prepare("INSERT INTO _collections VALUES (?, ?)").run(name, JSON.stringify(fields));
  };
  const journal = (name) => db.prepare("INSERT INTO _migrations VALUES (?)").run(name);
  const plan = (directory = migrations, ...options) =>
    spawnSync("python3", [planner, path, directory, ...options], { encoding: "utf8" });
  const activated = () => {
    collection("paideuo_v2_cutover_authority");
    collection("paideuo_v2_revisions", [{ name: "kind", values: ["draft"] }]);
    db.exec(
      "INSERT INTO paideuo_v2_cutover_authority VALUES ('preserved'); CREATE TRIGGER pmv2_fence_test BEFORE UPDATE ON paideuo_v2_cutover_authority BEGIN SELECT 1; END;",
    );
  };
  return { home, path, db, close, collection, journal, plan, activated };
};

test("legacy collection imports remain eligible without a V2 cutover marker", (t) => {
  const f = fixture(t);
  f.collection("paideuo_programs");
  const result = f.plan();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "legacy");
});

test("restored V2 DB with no legacy journal catches up every post-cutover migration", (t) => {
  const f = fixture(t);
  f.activated();
  f.journal("9999999998_pmv2_retire_observations.js");
  const result = f.plan();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split("\n"), ["native", ...expected]);
  assert.ok(expected.includes("1760000075_v2_native_authority.js"));
  assert.ok(expected.includes("1760000076_v2_publication_selection_ledger.js"));
  assert.equal(f.db.prepare("SELECT id FROM paideuo_v2_cutover_authority").get().id, "preserved");
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM _migrations").get().n, 1);
});

test("already applied independent display metadata is excluded from catch-up", (t) => {
  const f = fixture(t);
  f.activated();
  f.collection("paideuo_program_display_metadata");
  f.journal("1760000099_program_display_metadata.js");
  const result = f.plan();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split("\n"), [
    "native",
    ...expected.filter((name) => name !== "1760000099_program_display_metadata.js"),
  ]);
});

test("an imported native authority table without its migration journal fails safely", (t) => {
  const f = fixture(t);
  f.activated();
  f.collection("paideuo_v2_native_authority");
  const result = f.plan();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Migration journal\/schema disagree: 1760000075/);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM _migrations").get().n, 0);
});

test("future forward migrations require no workflow configuration update", (t) => {
  const f = fixture(t);
  f.activated();
  for (const name of expected) writeFileSync(join(f.home, name), "");
  const nextId = Math.max(...expected.map((name) => Number(name.split("_")[0]))) + 1;
  const future = `${nextId}_future_change.js`;
  writeFileSync(join(f.home, future), "");
  writeFileSync(join(f.home, "1760000001_prefix_collections.js"), "");
  const result = f.plan(f.home);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split("\n"), ["native", ...expected, future]);
});

test("stopped checkpointed WAL DB is readable on a read-only mount without creating sidecars", (t) => {
  const f = fixture(t);
  f.db.exec("PRAGMA journal_mode=WAL");
  f.activated();
  const live = f.plan();
  assert.equal(live.status, 0, live.stderr);
  f.close();
  assert.equal(existsSync(f.path + "-wal"), false);
  assert.equal(existsSync(f.path + "-shm"), false);
  const before = readFileSync(f.path);
  chmodSync(f.path, 0o444);
  chmodSync(f.home, 0o555);
  const stopped = f.plan(migrations, "--stopped");
  assert.equal(stopped.status, 0, stopped.stderr);
  assert.equal(stopped.stdout, live.stdout);
  assert.deepEqual(readFileSync(f.path), before);
  assert.equal(existsSync(f.path + "-wal"), false);
  assert.equal(existsSync(f.path + "-shm"), false);
});

test("stopped inspection includes committed WAL frames left by an interrupted process", (t) => {
  const f = fixture(t);
  f.activated();
  f.close();
  // Leave a committed migration record and its collection only in WAL. Exit
  // without closing SQLite so it cannot checkpoint the frames into data.db.
  const writer = spawnSync(
    "python3",
    [
      "-c",
      `
import os, sqlite3, sys
db=sqlite3.connect(sys.argv[1])
db.execute("PRAGMA journal_mode=WAL")
db.execute("PRAGMA wal_autocheckpoint=0")
db.execute("CREATE TABLE paideuo_program_display_metadata (id TEXT PRIMARY KEY)")
db.execute("INSERT INTO _collections VALUES ('paideuo_program_display_metadata', '[]')")
db.execute("INSERT INTO _migrations VALUES ('1760000099_program_display_metadata.js')")
db.commit()
os._exit(0)
`,
      f.path,
    ],
    { encoding: "utf8" },
  );
  assert.equal(writer.status, 0, writer.stderr);
  assert.equal(existsSync(f.path + "-wal"), true);
  const files = [f.path, f.path + "-wal", f.path + "-shm"].filter(existsSync);
  const before = files.map((file) => readFileSync(file));
  for (const file of files) chmodSync(file, 0o444);
  chmodSync(f.home, 0o555);
  const result = f.plan(migrations, "--stopped");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split("\n"), [
    "native",
    ...expected.filter((name) => name !== "1760000099_program_display_metadata.js"),
  ]);
  assert.deepEqual(
    files.map((file) => readFileSync(file)),
    before,
  );
});

test("migration diagnostics expose known failures without leaking record values", (t) => {
  const f = fixture(t);
  const log = join(f.home, "migrate.log");
  const report = (message) => {
    writeFileSync(
      log,
      "SQL INSERT INTO data VALUES ('private-data')\n2026/12/24 03:55:36 failed to apply migration 1760000102_gpp_native_record_conversion.js: " +
        message +
        "\n",
    );
    const result = spawnSync(
      "bash",
      [join(root, "scripts/pocketbase-migration-diagnostic.sh"), log],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /private-data/);
    return result.stdout;
  };
  assert.match(
    report("ReferenceError: BadRequestError is not defined at fail (private-data)"),
    /Unavailable migration runtime binding: BadRequestError/,
  );
  assert.match(
    report("Error: Native conversion blocked: source timezone mismatch private-data"),
    /Conversion validation: source timezone mismatch/,
  );
  assert.match(
    report("Error: Choose a valid named IANA timezone. private-data"),
    /Authoring validation: Choose a valid named IANA timezone/,
  );
  assert.match(report("Error: SQL failure private-data"), /Unclassified migration error/);
});

test("structural draft schema cannot appear without its full migration journal and write fences", (t) => {
  const f = fixture(t);
  f.activated();
  f.collection("paideuo_v2_structural_revision_drafts");
  assert.match(f.plan().stderr, /Migration journal\/schema disagree: 1760000103/);
  f.journal("1760000103_v2_structural_revision_drafts.js");
  assert.match(f.plan().stderr, /Migration journal\/schema disagree: 1760000103/);
  f.db.exec(
    "CREATE INDEX idx_v2_structural_draft_operation ON paideuo_v2_structural_revision_drafts(id)",
  );
  for (const action of ["UPDATE", "DELETE"])
    f.db.exec(
      "CREATE TRIGGER pmv2_structural_draft_" +
        action.toLowerCase() +
        " BEFORE " +
        action +
        " ON paideuo_v2_structural_revision_drafts BEGIN SELECT 1; END",
    );
  const result = f.plan();
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!result.stdout.includes("1760000103_v2_structural_revision_drafts.js"));
  assert.equal(f.db.prepare("SELECT id FROM paideuo_v2_cutover_authority").get().id, "preserved");
});

test("planning library migration rejects partial schema and recognizes exact applied schema", (t) => {
  const f = fixture(t);
  f.activated();
  const migration = "1760000104_v2_athlete_planning.js";
  f.collection("paideuo_v2_session_prescriptions");
  assert.match(f.plan().stderr, /Migration journal\/schema disagree: 1760000104/);
  f.journal(migration);
  assert.match(f.plan().stderr, /Migration journal\/schema disagree: 1760000104/);
  for (const kind of [
    "session_prescriptions",
    "training_goals",
    "season_plan_entries",
    "recovery_protocols",
  ]) {
    const name = "paideuo_v2_" + kind;
    if (kind !== "session_prescriptions") f.collection(name);
    for (const field of ["version", "operation"])
      f.db.exec("CREATE INDEX idx_v2_" + kind + "_" + field + " ON " + name + "(id)");
    for (const action of ["UPDATE", "DELETE"])
      f.db.exec(
        "CREATE TRIGGER pmv2_" +
          kind +
          "_" +
          action.toLowerCase() +
          " BEFORE " +
          action +
          " ON " +
          name +
          " BEGIN SELECT 1; END",
      );
  }
  const result = f.plan();
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!result.stdout.includes(migration));
});

test("review loop migration rejects partial schema and recognizes exact applied schema", (t) => {
  const f = fixture(t);
  f.activated();
  const migration = "1760000105_v2_review_loop.js";
  f.collection("paideuo_v2_progression_rules");
  assert.match(f.plan().stderr, /Migration journal\/schema disagree: 1760000105/);
  f.journal(migration);
  assert.match(f.plan().stderr, /Migration journal\/schema disagree: 1760000105/);
  for (const kind of [
    "progression_rules",
    "training_period_reviews",
    "review_decisions",
    "goal_assessments",
  ]) {
    const name = "paideuo_v2_" + kind;
    if (kind !== "progression_rules") f.collection(name);
    for (const field of ["version", "operation"])
      f.db.exec("CREATE INDEX idx_v2_" + kind + "_" + field + " ON " + name + "(id)");
    for (const action of ["UPDATE", "DELETE"])
      f.db.exec(
        "CREATE TRIGGER pmv2_" +
          kind +
          "_" +
          action.toLowerCase() +
          " BEFORE " +
          action +
          " ON " +
          name +
          " BEGIN SELECT 1; END",
      );
  }
  const result = f.plan();
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!result.stdout.includes(migration));
});

test("legacy retirement migration requires the full set of fences", (t) => {
  const f = fixture(t);
  f.activated();
  const migration = "1760000106_v2_legacy_retirement_boundary.js";
  const { programPaths } = require("./program-model-v2-legacy-retirement.cjs");
  const tables = Object.keys(programPaths);
  const fence = (table, action) =>
    f.db.exec(
      "CREATE TRIGGER pmv2_retire_" +
        table +
        "_" +
        action +
        " BEFORE " +
        action.toUpperCase() +
        " ON " +
        table +
        " BEGIN SELECT 1; END",
    );
  fence("paideuo_v2_cutover_authority", "insert");
  assert.match(f.plan().stderr, /Migration journal\/schema disagree: 1760000106/);
  f.journal(migration);
  assert.match(f.plan().stderr, /Migration journal\/schema disagree: 1760000106/);
  for (const table of tables) {
    if (table !== "paideuo_v2_cutover_authority") f.collection(table);
    for (const action of ["insert", "update", "delete"])
      if (table !== "paideuo_v2_cutover_authority" || action !== "insert") fence(table, action);
  }
  const result = f.plan();
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!result.stdout.includes(migration));
});

test("library image migration requires the private ledger and indexes", (t) => {
  const f = fixture(t);
  f.activated();
  const migration = "1760000201_library_images.js";
  f.collection("paideuo_library_images");
  assert.match(f.plan().stderr, /Migration journal\/schema disagree: 1760000201/);
  f.journal(migration);
  assert.match(f.plan().stderr, /Migration journal\/schema disagree: 1760000201/);
  for (const index of [
    "idx_library_image_active",
    "idx_library_image_owner",
    "idx_library_image_cleanup",
  ])
    f.db.exec("CREATE INDEX " + index + " ON paideuo_library_images(id)");
  const result = f.plan();
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!result.stdout.includes(migration));
});

test("recovery evidence migration requires durable private ledger indexes and immutability guards", (t) => {
  const f = fixture(t);
  f.activated();
  const migration = "1760000203_v2_recovery_logs.js";
  f.collection("paideuo_v2_recovery_logs");
  assert.match(f.plan().stderr, /Migration journal\/schema disagree: 1760000203/);
  f.journal(migration);
  assert.match(f.plan().stderr, /Migration journal\/schema disagree: 1760000203/);
  for (const index of [
    "idx_v2_recovery_log_version",
    "idx_v2_recovery_log_operation",
    "idx_v2_recovery_log_date",
  ])
    f.db.exec("CREATE INDEX " + index + " ON paideuo_v2_recovery_logs(id)");
  for (const action of ["update", "delete"])
    f.db.exec(
      "CREATE TRIGGER pmv2_recovery_log_" +
        action +
        " BEFORE " +
        action +
        " ON paideuo_v2_recovery_logs BEGIN SELECT 1; END",
    );
  const result = f.plan();
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!result.stdout.includes(migration));
});
