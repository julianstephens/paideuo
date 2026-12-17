import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { inspectV2MigrationSnapshot, parseArgs } from "./pmv2-inventory.mjs";

const target = "hy3s0l4xzxla4u4";
const fixture = (callback) => {
  const dir = mkdtempSync(join(tmpdir(), "pmv2-gpp-inventory-"));
  const database = join(dir, "snapshot.db");
  const db = new DatabaseSync(database);
  try {
    db.exec(`
      CREATE TABLE paideuo_programs (id TEXT PRIMARY KEY, name TEXT);
      CREATE TABLE paideuo_program_schedules (
        id TEXT PRIMARY KEY, program TEXT, start_date TEXT);
      CREATE TABLE paideuo_scheduled_sessions (
        id TEXT PRIMARY KEY, schedule TEXT, source_prescription_id TEXT,
        status TEXT, prescription_snapshot TEXT, original_date TEXT,
        scheduled_date TEXT);
      CREATE TABLE paideuo_nutrition_consumed (
        id TEXT PRIMARY KEY, owner TEXT, data TEXT);
      CREATE TABLE paideuo_v2_revisions (
        id TEXT PRIMARY KEY, program TEXT, kind TEXT);
    `);
    const program = db.prepare("INSERT INTO paideuo_programs VALUES (?,?)");
    program.run(target, "Winter GPP");
    program.run("aaaaaaaaaaaaaaa", "Another program");
    db.prepare("INSERT INTO paideuo_program_schedules VALUES (?,?,?)")
      .run("schedule1", target, "2026-11-30");
    db.prepare("INSERT INTO paideuo_scheduled_sessions VALUES (?,?,?,?,?,?,?)")
      .run("session1", "schedule1", "a", "completed",
        '{"title":"Climb"}', "2026-11-30", "2026-12-02");
    db.prepare("INSERT INTO paideuo_scheduled_sessions VALUES (?,?,?,?,?,?,?)")
      .run("session2", "schedule1", "b", "planned",
        '{"title":"Strength"}', "2026-12-02", "2026-12-02");
    db.prepare("INSERT INTO paideuo_nutrition_consumed VALUES (?,?,?)")
      .run("food1", "athlete", '{"programId":"hy3s0l4xzxla4u4"}');
    callback({ db, database });
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
};

test("inventory hashes all tables while scoping dated sessions to the real program relation", () => {
  fixture(({ db, database }) => {
    const first = inspectV2MigrationSnapshot(database, target);
    const second = inspectV2MigrationSnapshot(database, target);
    assert.deepEqual(first, second);
    assert.equal(first.databaseTables.paideuo_programs.count, 2);
    assert.equal(first.directlyProgramLinkedTables.paideuo_program_schedules.count, 1);
    assert.deepEqual(first.gppScheduledSessions.statuses, {
      completed: 1, planned: 1,
    });
    assert.equal(first.gppScheduledSessions.count, 2);
    assert.equal(first.databaseTables.paideuo_nutrition_consumed.count, 1);
    assert.equal(first.structuralAnomalies.orphanedScheduleSessions, 0);
    assert.equal(first.structuralAnomalies.duplicateScheduleSources, 0);
    assert.equal(first.parityVerified, false);
    assert.equal(first.productionCutoverAllowed, false);
    assert.ok(first.excludedEvidence.includes("android_offline_queues_not_inspected"));
    assert.ok(!JSON.stringify(first).includes("Winter GPP"));
    assert.ok(!JSON.stringify(first).includes("Climb"));
    assert.match(first.manifestHash, /^[a-f0-9]{64}$/);
    db.prepare("UPDATE paideuo_scheduled_sessions SET status = ? WHERE id = ?")
      .run("skipped", "session2");
    const updated = inspectV2MigrationSnapshot(database, target);
    assert.notEqual(first.manifestHash, updated.manifestHash);
    assert.notEqual(first.gppScheduledSessions.contentHash,
      updated.gppScheduledSessions.contentHash);
    assert.equal(first.gppScheduledSessions.identityHash,
      updated.gppScheduledSessions.identityHash);
  });
});

test("inventory flags orphaned sessions without inventing their program attribution", () => {
  fixture(({ db, database }) => {
    db.prepare("INSERT INTO paideuo_scheduled_sessions VALUES (?,?,?,?,?,?,?)")
      .run("orphan", "missing", "c", "completed",
        '{"title":"Orphan"}', "2026-12-01", "2026-12-02");
    const result = inspectV2MigrationSnapshot(database, target);
    assert.equal(result.structuralAnomalies.orphanedScheduleSessions, 1);
    assert.equal(result.gppScheduledSessions.count, 2);
    assert.equal(result.databaseTables.paideuo_scheduled_sessions.count, 3);
    assert.equal(result.productionCutoverAllowed, false);
  });
});

test("inventory never creates missing files or accepts guessed program identities", () => {
  fixture(({ database }) => {
    assert.throws(() =>
      inspectV2MigrationSnapshot(database, "nope"), /15-character/);
    assert.throws(() =>
      inspectV2MigrationSnapshot(database + "-missing", target));
    assert.throws(() =>
      inspectV2MigrationSnapshot(database, "bbbbbbbbbbbbbbb"), /not found/);
  });
  assert.deepEqual(parseArgs([
    "--snapshot", "/tmp/db-copy.db", "--program", target,
  ]), { snapshot: "/tmp/db-copy.db", programId: target });
  assert.throws(() => parseArgs(["--snapshot", "only"]), /Both/);
});
