const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, rmSync, writeFileSync, readdirSync } = require("node:fs");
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

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "paideuo-release-plan-"));
  const path = join(home, "data.db");
  const db = new DatabaseSync(path);
  t.after(() => {
    db.close();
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
  const plan = (directory = migrations) =>
    spawnSync("python3", [planner, path, directory], { encoding: "utf8" });
  const activated = () => {
    collection("paideuo_v2_cutover_authority");
    collection("paideuo_v2_revisions", [{ name: "kind", values: ["draft"] }]);
    db.exec(
      "INSERT INTO paideuo_v2_cutover_authority VALUES ('preserved'); CREATE TRIGGER pmv2_fence_test BEFORE UPDATE ON paideuo_v2_cutover_authority BEGIN SELECT 1; END;",
    );
  };
  return { home, db, collection, journal, plan, activated };
}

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
  writeFileSync(join(f.home, "1760000101_future_change.js"), "");
  writeFileSync(join(f.home, "1760000001_prefix_collections.js"), "");
  const result = f.plan(f.home);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split("\n"), [
    "native",
    ...expected,
    "1760000101_future_change.js",
  ]);
});
