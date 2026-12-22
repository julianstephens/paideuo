// Cleanup is deliberately executed only on the verified stopped output, not
// on either source or as a generally applicable schema migration.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import storage from "../services/backend/pb_hooks/program-model-v2-observation-storage.cjs";

export const retiredCollections = [...storage.deviceCollections, storage.rehearsalCollection];
const migrationName = "9999999998_pmv2_retire_observations.js";
const assert = (ok, message) => {
  if (!ok) throw Error(message);
};

const collections = (db) =>
  db.prepare("SELECT id,name,fields FROM _collections ORDER BY name").all();
export const retirementInventory = (db) => {
  const all = collections(db);
  const retired = all.filter((c) => retiredCollections.includes(c.name));
  const ids = new Set(retired.map((c) => c.id));
  for (const row of retired) {
    // Names come exclusively from the static allowlist.
    assert(
      db.prepare("SELECT count(*) AS n FROM " + row.name).get().n === 0,
      "Observation collection contains records; retain the backup and reconcile before cutover: " +
        row.name,
    );
  }
  for (const row of all.filter((c) => !ids.has(c.id))) {
    const fields = JSON.parse(row.fields);
    assert(Array.isArray(fields), "Unrecognized PocketBase collection field inventory.");
    assert(
      !fields.some((f) => f.type === "relation" && ids.has(f.collectionId)),
      "Retired observation storage is referenced by a retained collection.",
    );
  }
  return {
    removed: retired.map((c) => c.name),
    retained: all.filter((c) => !ids.has(c.id)).map((c) => c.name),
  };
};

export const retirementMigration = (names) => {
  assert(
    names.every((name) => retiredCollections.includes(name)),
    "Invalid retirement allowlist.",
  );
  return (
    "migrate((app)=>{const names=" +
    JSON.stringify(names) +
    ";" +
    "const records=names.map(name=>app.findCollectionByNameOrId(name));" +
    "for(const c of records)if(app.findRecordsByFilter(c.name,'','',1,0).length)throw Error('Observation storage is not empty.');" +
    "for(const c of records)app.delete(c);" +
    "},()=>{throw Error('Restore the stopped pre-cutover backup instead.');});\n"
  );
};

// Independently attest that cleanup has not rewritten any retained Paideuo
// records or their field definitions. Do not emit private rows or hashes.
export const retainedFingerprint = (db, names) => {
  const wanted = new Set(names);
  const hash = createHash("sha256");
  for (const { name, fields } of collections(db)) {
    if (!wanted.has(name) || !name.startsWith("paideuo_")) continue;
    hash.update(JSON.stringify([name, fields]));
    const query = db.prepare('SELECT * FROM "' + name.replaceAll('"', '""') + '" ORDER BY id');
    query.setReadBigInts(true);
    for (const row of query.iterate())
      hash.update(
        JSON.stringify(row, (_key, value) =>
          typeof value === "bigint" ? { integer: value.toString() } : value,
        ),
      );
  }
  return hash.digest("hex");
};

export const retireObservations = (outputDir, temp) => {
  const path = join(outputDir, "data.db");
  let before, retainedHash;
  {
    using db = new DatabaseSync(path, { readOnly: true });
    before = retirementInventory(db);
    retainedHash = retainedFingerprint(db, before.retained);
  }
  if (!before.removed.length) return [];
  const migrations = join(temp, "retirement-migrations"),
    hooks = join(temp, "retirement-hooks");
  mkdirSync(migrations);
  mkdirSync(hooks);
  writeFileSync(join(migrations, migrationName), retirementMigration(before.removed), {
    flag: "wx",
    mode: 0o600,
  });
  const run = spawnSync(
    "pocketbase",
    [
      "migrate",
      "up",
      "--dir=" + outputDir,
      "--migrationsDir=" + migrations,
      "--hooksDir=" + hooks,
      "--automigrate=false",
    ],
    { timeout: 180000, maxBuffer: 16 * 1024 * 1024, encoding: "utf8" },
  );
  assert(
    !run.error && run.status === 0 && !run.signal,
    "Observation cleanup failed; discard the output.",
  );
  using db = new DatabaseSync(path);
  const after = collections(db).map((c) => c.name);
  assert(
    JSON.stringify(after) === JSON.stringify(before.retained),
    "Observation cleanup changed the unexpected collection inventory.",
  );
  for (const name of before.removed) {
    assert(
      !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name),
      "Retired collection table still exists.",
    );
  }
  assert(
    retainedFingerprint(db, before.retained) === retainedHash,
    "Observation cleanup modified retained records or fields.",
  );
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  return before.removed;
};
