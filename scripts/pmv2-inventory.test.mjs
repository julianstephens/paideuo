import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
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
    db.prepare("INSERT INTO paideuo_program_schedules VALUES (?,?,?)").run(
      "schedule1",
      target,
      "2026-11-30",
    );
    db.prepare("INSERT INTO paideuo_scheduled_sessions VALUES (?,?,?,?,?,?,?)").run(
      "session1",
      "schedule1",
      "a",
      "completed",
      '{"title":"Climb"}',
      "2026-11-30",
      "2026-12-02",
    );
    db.prepare("INSERT INTO paideuo_scheduled_sessions VALUES (?,?,?,?,?,?,?)").run(
      "session2",
      "schedule1",
      "b",
      "planned",
      '{"title":"Strength"}',
      "2026-12-02",
      "2026-12-02",
    );
    db.prepare("INSERT INTO paideuo_nutrition_consumed VALUES (?,?,?)").run(
      "food1",
      "athlete",
      '{"programId":"hy3s0l4xzxla4u4"}',
    );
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
      completed: 1,
      planned: 1,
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
    db.prepare("UPDATE paideuo_scheduled_sessions SET status = ? WHERE id = ?").run(
      "skipped",
      "session2",
    );
    const updated = inspectV2MigrationSnapshot(database, target);
    assert.notEqual(first.manifestHash, updated.manifestHash);
    assert.notEqual(
      first.gppScheduledSessions.contentHash,
      updated.gppScheduledSessions.contentHash,
    );
    assert.equal(
      first.gppScheduledSessions.identityHash,
      updated.gppScheduledSessions.identityHash,
    );
  });
});

test("inventory flags orphaned sessions without inventing their program attribution", () => {
  fixture(({ db, database }) => {
    db.prepare("INSERT INTO paideuo_scheduled_sessions VALUES (?,?,?,?,?,?,?)").run(
      "orphan",
      "missing",
      "c",
      "completed",
      '{"title":"Orphan"}',
      "2026-12-01",
      "2026-12-02",
    );
    const result = inspectV2MigrationSnapshot(database, target);
    assert.equal(result.structuralAnomalies.orphanedScheduleSessions, 1);
    assert.equal(result.gppScheduledSessions.count, 2);
    assert.equal(result.databaseTables.paideuo_scheduled_sessions.count, 3);
    assert.equal(result.productionCutoverAllowed, false);
  });
});

test("inventory never creates missing files or accepts guessed program identities", () => {
  fixture(({ database }) => {
    assert.throws(() => inspectV2MigrationSnapshot(database, "nope"), /15-character/);
    assert.throws(() => inspectV2MigrationSnapshot(database + "-missing", target));
    assert.throws(() => inspectV2MigrationSnapshot(database, "bbbbbbbbbbbbbbb"), /not found/);
  });
  assert.deepEqual(parseArgs(["--snapshot", "/tmp/db-copy.db", "--program", target]), {
    snapshot: "/tmp/db-copy.db",
    programId: target,
  });
  assert.throws(() => parseArgs(["--snapshot", "only"]), /Both/);
});

test("indirect session evidence and nutrition links are attributed without flattening unrelated data", () => {
  fixture(({ db, database }) => {
    db.exec(`
      CREATE TABLE paideuo_google_health_recordings (
        id TEXT PRIMARY KEY, owner TEXT, session TEXT, recording TEXT);
      CREATE TABLE paideuo_nutrition_planned (
        id TEXT PRIMARY KEY, owner TEXT, data TEXT);
      CREATE TABLE paideuo_nutrition_plans (
        id TEXT PRIMARY KEY, owner TEXT, program TEXT, data TEXT);
      CREATE TABLE paideuo_nutrition_targets (
        id TEXT PRIMARY KEY, owner TEXT, plan TEXT, data TEXT);
    `);
    const addRecording = db.prepare(
      "INSERT INTO paideuo_google_health_recordings VALUES (?,?,?,?)",
    );
    addRecording.run("record1", "owner", "session1", '{"samples":[1,2]}');
    addRecording.run("record2", "owner", "missing", '{"samples":[3]}');
    const food = db.prepare("INSERT INTO paideuo_nutrition_planned VALUES (?,?,?)");
    food.run("planned1", "owner", JSON.stringify({ programId: target, meal: "dinner" }));
    food.run("planned2", "owner", JSON.stringify({ programId: "aaaaaaaaaaaaaaa" }));
    food.run("planned3", "owner", JSON.stringify({ meal: "breakfast" }));
    food.run("planned4", "owner", "{not-json");
    db.prepare("INSERT INTO paideuo_nutrition_consumed VALUES (?,?,?)").run(
      "food2",
      "owner",
      JSON.stringify({ programId: "aaaaaaaaaaaaaaa" }),
    );
    db.prepare("INSERT INTO paideuo_nutrition_plans VALUES (?,?,?,?)").run(
      "plan1",
      "owner",
      target,
      "{}",
    );
    const addTarget = db.prepare("INSERT INTO paideuo_nutrition_targets VALUES (?,?,?,?)");
    addTarget.run("target1", "owner", "plan1", "{}");
    addTarget.run("target-orphan", "owner", "missing", "{}");
    const result = inspectV2MigrationSnapshot(database, target);
    assert.equal(result.gppSessionLinkedTables.paideuo_google_health_recordings.count, 1);
    assert.equal(result.orphanedSessionReferences.paideuo_google_health_recordings, 1);
    assert.equal(result.nutritionProgramAttribution.paideuo_nutrition_consumed.linked.count, 1);
    assert.equal(
      result.nutritionProgramAttribution.paideuo_nutrition_consumed.otherPrograms.count,
      1,
    );
    const planned = result.nutritionProgramAttribution.paideuo_nutrition_planned;
    assert.equal(planned.linked.count, 1);
    assert.equal(planned.otherPrograms.count, 1);
    assert.equal(planned.unlinked.count, 1);
    assert.equal(planned.malformedOrInvalid.count, 1);
    assert.equal(result.nutritionPlanTargets.gppPlans.count, 1);
    assert.equal(result.nutritionPlanTargets.gppTargets.count, 1);
    assert.equal(result.nutritionPlanTargets.orphanedTargets.count, 1);
    assert.equal(result.parityVerified, false);
    assert.equal(result.productionCutoverAllowed, false);
    assert.ok(!JSON.stringify(result).includes("dinner"));
    const original = result.manifestHash;
    db.prepare("UPDATE paideuo_google_health_recordings SET recording = ? WHERE id = ?").run(
      '{"samples":[1,2,3]}',
      "record1",
    );
    assert.notEqual(inspectV2MigrationSnapshot(database, target).manifestHash, original);
  });
});

test("nutrition attribution fails closed when the expected JSON column is missing", () => {
  fixture(({ db, database }) => {
    db.exec("CREATE TABLE paideuo_nutrition_planned (id TEXT PRIMARY KEY)");
    db.prepare("INSERT INTO paideuo_nutrition_planned VALUES (?)").run("planned1");
    assert.throws(() => inspectV2MigrationSnapshot(database, target), /missing fields/);
  });
});

test("schema-declared attachment fields match copied storage without emitting private names", () => {
  fixture(({ db, database }) => {
    const dir = mkdtempSync(join(tmpdir(), "pmv2-file-references-"));
    try {
      db.exec(`
        CREATE TABLE _collections (id TEXT PRIMARY KEY, name TEXT, fields TEXT);
        CREATE TABLE paideuo_attachment_test (id TEXT PRIMARY KEY, recording TEXT);
      `);
      const collectionId = "aaaaaaaaaaaaaaa",
        recordId = "bbbbbbbbbbbbbbb";
      db.prepare("INSERT INTO _collections VALUES (?,?,?)").run(
        collectionId,
        "paideuo_attachment_test",
        JSON.stringify([{ name: "recording", type: "file" }]),
      );
      db.prepare("INSERT INTO paideuo_attachment_test VALUES (?,?)").run(
        recordId,
        JSON.stringify(["private-heart-rate.csv"]),
      );
      const storage = join(dir, collectionId, recordId);
      mkdirSync(storage, { recursive: true });
      writeFileSync(join(storage, "private-heart-rate.csv"), "samples");
      const first = inspectV2MigrationSnapshot(database, target, dir);
      assert.deepEqual(first.attachmentCopy.fileReferences, {
        declared: 1,
        matched: 1,
        missing: 0,
        unreferencedFiles: 0,
        unresolvedSchemaCount: 0,
      });
      assert.equal(first.attachmentCopy.attachmentFileFieldsReconciled, true);
      assert.ok(!JSON.stringify(first).includes("private-heart-rate.csv"));
      writeFileSync(join(storage, "unexpected.bin"), "orphan");
      const surplus = inspectV2MigrationSnapshot(database, target, dir);
      assert.equal(surplus.attachmentCopy.fileReferences.unreferencedFiles, 1);
      assert.equal(surplus.attachmentCopy.attachmentFileFieldsReconciled, false);
      db.prepare("UPDATE paideuo_attachment_test SET recording=? WHERE id=?").run(
        JSON.stringify(["missing.pdf"]),
        recordId,
      );
      const missing = inspectV2MigrationSnapshot(database, target, dir);
      assert.equal(missing.attachmentCopy.fileReferences.missing, 1);
      assert.equal(missing.productionCutoverAllowed, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("malformed file references fail closed, and absent schema is not claimed verified", () => {
  fixture(({ db, database }) => {
    const dir = mkdtempSync(join(tmpdir(), "pmv2-no-schema-"));
    try {
      const unknown = inspectV2MigrationSnapshot(database, target, dir);
      assert.equal(unknown.attachmentCopy.attachmentFileFieldsReconciled, false);
      assert.equal(unknown.attachmentCopy.fileReferences, null);
      db.exec(`
        CREATE TABLE _collections (id TEXT PRIMARY KEY,name TEXT,fields TEXT);
        CREATE TABLE paideuo_attachment_test (id TEXT PRIMARY KEY,recording TEXT);
      `);
      db.prepare("INSERT INTO _collections VALUES (?,?,?)").run(
        "aaaaaaaaaaaaaaa",
        "paideuo_attachment_test",
        JSON.stringify([{ name: "recording", type: "file" }]),
      );
      db.prepare("INSERT INTO paideuo_attachment_test VALUES (?,?)").run(
        "bbbbbbbbbbbbbbb",
        JSON.stringify(["../escape"]),
      );
      assert.throws(() => inspectV2MigrationSnapshot(database, target, dir), /Malformed or unsafe/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
