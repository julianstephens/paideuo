import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

const program = "hy3s0l4xzxla4u4";
const cli = new URL("./pmv2-migrate-in-place.mjs", import.meta.url);
const run = (dir, ...args) =>
  spawnSync(
    process.execPath,
    [
      fileURLToPath(cli),
      "--data-dir",
      dir,
      "--program",
      program,
      "--confirm-stopped-and-synced",
      ...args,
    ],
    { encoding: "utf8" },
  );

function fixture(t, activated = false) {
  const root = mkdtempSync(join(tmpdir(), "pmv2-sidecar-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, "data");
  mkdirSync(data);
  const path = join(data, "data.db");
  {
    using db = new DatabaseSync(path);
    db.exec(
      "PRAGMA journal_mode=WAL; CREATE TABLE _migrations (file TEXT); CREATE TABLE _collections (name TEXT);",
    );
    if (activated) {
      db.exec("CREATE TABLE paideuo_v2_cutover_authority (program TEXT);");
      db.prepare("INSERT INTO paideuo_v2_cutover_authority VALUES (?)").run(program);
    }
  }
  assert.deepEqual(readdirSync(data), ["data.db"]);
  return { root, data, path, before: readFileSync(path) };
}

test("dry-run authority refusal does not create SQLite sidecars or alter live database", (t) => {
  const { data, path, before } = fixture(t, true);
  const result = run(data);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /V2 authority already exists/);
  assert.deepEqual(readdirSync(data), ["data.db"]);
  assert.deepEqual(readFileSync(path), before);
});

test("dry-run downstream validation failure leaves a standalone source for subsequent attempts", (t) => {
  const { data, path, before } = fixture(t);
  for (let n = 0; n < 2; n++) {
    const result = run(data);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /derive and validate migration plan/);
    assert.deepEqual(readdirSync(data), ["data.db"]);
    assert.deepEqual(readFileSync(path), before);
  }
});

test("apply validation failure retains an untouched standalone rollback copy", (t) => {
  const { root, data, path, before } = fixture(t);
  const backup = join(root, "backup");
  const result = run(data, "--apply", "--backup-dir", backup);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /derive and validate migration plan/);
  assert.deepEqual(readdirSync(backup), ["data.db"]);
  assert.deepEqual(readFileSync(join(backup, "data.db")), before);
  assert.deepEqual(readFileSync(path), before);
});

test("real sidecars still fail closed before taking a backup", (t) => {
  const { root, data, path, before } = fixture(t);
  writeFileSync(path + "-wal", "uncheckpointed");
  const result = run(data, "--apply", "--backup-dir", join(root, "backup"));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /SQLite sidecar present/);
  assert.deepEqual(readFileSync(path), before);
  assert.equal(readFileSync(path + "-wal", "utf8"), "uncheckpointed");
  assert.deepEqual(readdirSync(root), ["data"]);
});
