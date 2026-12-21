import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import fence from "../services/backend/pb_hooks/program-model-v2-v1-guard.cjs";
import { installAuthority, parseArgs } from "./pmv2-production-cutover.mjs";
import {
  retirementInventory,
  retirementMigration,
  retiredCollections,
  retainedFingerprint,
} from "./pmv2-retire-observations.mjs";

const id = (n) => String(n).padStart(15, "0");
const fixture = () => {
  const db = new DatabaseSync(":memory:");
  for (const [table, edges] of Object.entries(fence.edges)) {
    const fields = edges.map(([field]) => field + " TEXT");
    if (table === "paideuo_programs") fields.push("owner TEXT");
    db.exec(
      "CREATE TABLE " +
        table +
        " (id TEXT PRIMARY KEY" +
        (fields.length ? ", " + fields.join(",") : "") +
        ", notes TEXT)",
    );
  }
  db.exec(
    "CREATE TABLE paideuo_v2_cutover_authority (id TEXT PRIMARY KEY, owner TEXT, program TEXT UNIQUE, publication_fingerprint TEXT, semantic_hash TEXT, published_count INTEGER, legacy_count INTEGER, activated_at TEXT)",
  );
  for (const table of [
    "published_executions",
    "legacy_history",
    "legacy_execution_identities",
    "execution_results",
    "revisions",
  ])
    db.exec(
      "CREATE TABLE paideuo_v2_" +
        table +
        " (program TEXT, owner TEXT, kind TEXT, after_state TEXT)",
    );
  db.prepare("INSERT INTO paideuo_programs (id,owner) VALUES (?,?),(?,?)").run(
    id(1),
    id(3),
    id(2),
    id(3),
  );
  db.prepare("INSERT INTO paideuo_program_schedules (id,program) VALUES (?,?),(?,?)").run(
    id(4),
    id(1),
    id(5),
    id(2),
  );
  db.prepare("INSERT INTO paideuo_scheduled_sessions (id,schedule) VALUES (?,?),(?,?),(?,'')").run(
    id(6),
    id(4),
    id(7),
    id(5),
    id(8),
  );
  for (const table of [
    "published_executions",
    "legacy_history",
    "legacy_execution_identities",
    "legacy_execution_identities",
  ])
    db.prepare("INSERT INTO paideuo_v2_" + table + " (program,owner) VALUES (?,?)").run(
      id(1),
      id(3),
    );
  db.prepare("INSERT INTO paideuo_v2_revisions VALUES (?,?,?,?)").run(
    id(1),
    id(3),
    "publish",
    JSON.stringify({
      migrationPublication: {},
      publicationResult: { publicationFingerprint: "a".repeat(64) },
    }),
  );
  return db;
};
const evidence = {
  programId: id(1),
  owner: id(3),
  semanticHash: "b".repeat(64),
  publicationFingerprint: "a".repeat(64),
  publishedCount: 1,
  legacyCount: 1,
};
test("cutover is atomic, immutable and fences legacy writes including cross-program reassignment", () => {
  using db = fixture();
  assert.throws(
    () => installAuthority(db, { ...evidence, publishedCount: 2 }),
    /inventory changed/,
  );
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='trigger'").get().n,
    0,
  );
  installAuthority(db, evidence);
  assert.equal(
    db.prepare("SELECT published_count FROM paideuo_v2_cutover_authority").get().published_count,
    1,
  );
  const blocked = /V1 workout writes are disabled/;
  for (const sql of [
    "UPDATE paideuo_programs SET notes='changed' WHERE id='" + id(1) + "'",
    "DELETE FROM paideuo_program_schedules WHERE id='" + id(4) + "'",
    "UPDATE paideuo_scheduled_sessions SET schedule='" + id(5) + "' WHERE id='" + id(6) + "'",
    "UPDATE paideuo_scheduled_sessions SET schedule='" + id(4) + "' WHERE id='" + id(7) + "'",
    "INSERT INTO paideuo_session_completions (id,session) VALUES ('new','" + id(6) + "')",
    "INSERT INTO paideuo_health_connect_recordings (id,session) VALUES ('new','" + id(6) + "')",
    "INSERT INTO paideuo_blocks (id,program) VALUES ('new','" + id(1) + "')",
  ])
    assert.throws(() => db.exec(sql), blocked);
  assert.throws(
    () => db.exec("DELETE FROM paideuo_v2_cutover_authority"),
    /Restore pre-cutover backup/,
  );
  assert.throws(() => installAuthority(db, evidence), /existing authority/);
  db.exec(
    "UPDATE paideuo_scheduled_sessions SET notes='ok' WHERE id IN ('" +
      id(7) +
      "','" +
      id(8) +
      "')",
  );
  db.exec("INSERT INTO paideuo_session_completions (id,session) VALUES ('other','" + id(8) + "')");
  assert.equal(db.prepare("SELECT count(*) AS n FROM paideuo_session_completions").get().n, 1);
  assert.equal(
    db.prepare("SELECT schedule FROM paideuo_scheduled_sessions WHERE id=?").get(id(6)).schedule,
    id(4),
  );
});
test("activation requires explicit acknowledgement and all paths", () => {
  const args = [
    "--snapshot",
    "s",
    "--candidate",
    "c",
    "--program",
    id(1),
    "--source-attachments",
    "ss",
    "--candidate-attachments",
    "cs",
    "--output-dir",
    "out",
  ];
  assert.throws(() => parseArgs(args), /confirm-stopped-and-synced/);
  assert.equal(parseArgs([...args, "--confirm-stopped-and-synced"]).programId, id(1));
});

test("observation retirement allowlists only empty unreferenced collections", () => {
  using db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE _collections (id TEXT, name TEXT, fields TEXT)");
  const add = (name, fields = []) => {
    db.prepare("INSERT INTO _collections VALUES (?,?,?)").run(name, name, JSON.stringify(fields));
    db.exec("CREATE TABLE " + name + " (id TEXT)");
  };
  add("paideuo_v2_execution_results");
  for (const name of retiredCollections) add(name);
  assert.deepEqual(retirementInventory(db), {
    removed: [...retiredCollections].sort(),
    retained: ["paideuo_v2_execution_results"],
  });
  const before = retainedFingerprint(db, ["paideuo_v2_execution_results"]);
  db.exec("INSERT INTO paideuo_v2_execution_results VALUES ('actual')");
  assert.notEqual(retainedFingerprint(db, ["paideuo_v2_execution_results"]), before);
  db.exec("DELETE FROM paideuo_v2_execution_results");
  assert.equal(retainedFingerprint(db, ["paideuo_v2_execution_results"]), before);
  const name = retiredCollections[0];
  db.exec("INSERT INTO " + name + " VALUES ('evidence')");
  assert.throws(() => retirementInventory(db), /contains records/);
  db.exec("DELETE FROM " + name);
  db.prepare("UPDATE _collections SET fields=? WHERE name='paideuo_v2_execution_results'").run(
    JSON.stringify([{ type: "relation", collectionId: name }]),
  );
  assert.throws(() => retirementInventory(db), /referenced by a retained collection/);
  assert.throws(
    () => retirementMigration(["paideuo_v2_execution_results"]),
    /Invalid retirement allowlist/,
  );
});
