// Only the reviewed post-cutover migrations may be staged. Never replay the
// complete migration directory on a restored activated database.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { retiredCollections } from "./pmv2-retire-observations.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
export const migrations = [
  "1760000075_v2_native_authority.js",
  "1760000076_v2_publication_selection_ledger.js",
  "1760000077_v2_download_authority.js",
  "1760000078_v2_successor_publication_storage.js",
  "1760000079_v2_revision_publication_kind.js",
  "1760000099_program_display_metadata.js",
  "1760000100_v2_health_connect_recordings.js",
];
const reviewedHashes = [
  "4006df67485a431d1e93877fe7ab9f92730399162a5757eafb3a51a52c10f7da",
  "b91cfa3ad4908a0145bfc12dbaeb4624a66be902eb970953ba5aac8a4d717684",
  "3cfe0faa27723fcbf9dea8d985d389e5d96daf0a2c1947c5f19038fca42f2fff",
  "bd5a5fc7be06599c58e8f4599013cec125358bc6179a22bd0f57b60899fcb82b",
  "3120f6a4c1e538d6b98fa3268bdacea5b1638651f6b9b709a94a37ec0e505eb1",
  "291ab477cd34f26e2a397cba3368a05b1c1f32dba31d0c4b5dd90b1419ed7875",
  "77d4b197e8409897a2eb3ffa2035188478eab7e51a5cb43a42f3c92841acc924",
];
const oldIndexes = ["reservation", "logical", "execution"].map((n) => "idx_v2_published_" + n);
const quote = (name) => '"' + name.replaceAll('"', '""') + '"';
const encode = (value) =>
  JSON.stringify(value, (_, v) => (typeof v === "bigint" ? { integer: String(v) } : v));
const hashRows = (db, name) => {
  const columns = db
    .prepare("PRAGMA table_info(" + quote(name) + ")")
    .all()
    .map((r) => quote(r.name));
  const query = db.prepare("SELECT * FROM " + quote(name) + " ORDER BY " + columns.join(","));
  query.setReadBigInts(true);
  const hash = createHash("sha256");
  for (const row of query.iterate()) hash.update(encode(row) + "\n");
  return hash.digest("hex");
};

export function snapshot(path) {
  assert(existsSync(path), "Stopped data.db does not exist.");
  assert(
    !existsSync(path + "-wal") || statSync(path + "-wal").size === 0,
    "Checkpoint and stop all database writers first.",
  );
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    assert.equal(db.prepare("PRAGMA quick_check").get().quick_check, "ok");
    const schema = db
      .prepare(
        "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all();
    const collections = db.prepare("SELECT * FROM _collections ORDER BY name").all();
    const journal = db
      .prepare("SELECT file FROM _migrations ORDER BY file")
      .all()
      .map((r) => r.file);
    const names = new Set(collections.map((r) => r.name));
    assert(names.has("paideuo_v2_cutover_authority"), "Activated V2 database required.");
    assert(
      db.prepare("SELECT 1 FROM paideuo_v2_cutover_authority LIMIT 1").get(),
      "Activated authority required.",
    );
    assert(
      schema.some((r) => r.type === "trigger" && r.name.startsWith("pmv2_fence_")),
      "Missing V1 authority fences.",
    );
    for (const name of retiredCollections)
      assert(
        !names.has(name) && !schema.some((r) => r.name === name),
        "Retired observation storage present: " + name,
      );
    const tables = Object.fromEntries(
      schema
        .filter((r) => r.type === "table" && !["_collections", "_migrations"].includes(r.name))
        .map((r) => [r.name, hashRows(db, r.name)]),
    );
    return { schema, collections, journal, tables };
  } finally {
    db.close();
  }
}

export function pendingMigrations(before) {
  const pending = migrations.filter((name) => !before.journal.includes(name));
  assert.deepEqual(
    pending,
    migrations.slice(migrations.length - pending.length),
    "Forward journal has a gap; reconcile manually.",
  );
  // A restored collection export alone is not evidence of an applied migration.
  const effects = [
    "paideuo_v2_native_authority",
    "paideuo_v2_publication_selections",
    "paideuo_v2_download_authority",
    "idx_v2_published_execution_revision",
    null,
    "paideuo_program_display_metadata",
    "paideuo_v2_health_connect_recordings",
  ];
  for (const [i, name] of migrations.entries()) {
    const present = effects[i]
      ? before.schema.some((r) => r.name === effects[i])
      : JSON.parse(before.collections.find((r) => r.name === "paideuo_v2_revisions").fields)
          .find((f) => f.name === "kind")
          .values.includes("publish_revision");
    assert.equal(
      present,
      before.journal.includes(name),
      "Migration journal/schema disagree: " + name,
    );
  }
  return pending;
}

export function verifyUpgrade(before, after, pending) {
  assert.deepEqual(pendingMigrations(after), [], "Forward upgrade incomplete.");
  for (const [name, digest] of Object.entries(before.tables))
    assert.equal(after.tables[name], digest, "Existing records changed: " + name);
  for (const object of before.schema) {
    if (pending.includes(migrations[3]) && oldIndexes.includes(object.name)) continue;
    assert.deepEqual(
      after.schema.find((r) => r.name === object.name),
      object,
      "Existing schema object changed: " + object.name,
    );
  }
  for (const collection of before.collections) {
    const current = after.collections.find((r) => r.name === collection.name);
    assert(current, "Existing collection removed: " + collection.name);
    if (collection.name === "paideuo_v2_revisions" && pending.includes(migrations[4])) {
      const expectedFields = JSON.parse(collection.fields);
      expectedFields.find((f) => f.name === "kind").values.push("publish_revision");
      assert.deepEqual(JSON.parse(current.fields), expectedFields);
      assert.deepEqual(
        { ...current, fields: null, updated: null },
        { ...collection, fields: null, updated: null },
      );
    } else
      assert.deepEqual(
        current,
        collection,
        "Existing collection definition changed: " + collection.name,
      );
  }
  assert.deepEqual(
    after.journal.filter((name) => !before.journal.includes(name)),
    pending,
  );
  for (const name of before.journal)
    assert(after.journal.includes(name), "Existing migration history lost.");
  for (const name of oldIndexes) {
    assert(
      !after.schema.some((r) => r.name === name),
      "Obsolete publication uniqueness index remains.",
    );
    assert(
      after.schema.some((r) => r.name === name + "_revision" && /CREATE UNIQUE INDEX/i.test(r.sql)),
      "Missing revision uniqueness index.",
    );
  }
}

export function forwardUpgrade(
  dataDir,
  { binary = "pocketbase", migrationDir = join(root, "services/backend/pb_migrations") } = {},
) {
  const path = join(resolve(dataDir), "data.db");
  for (const [i, name] of migrations.entries())
    assert.equal(
      createHash("sha256")
        .update(readFileSync(join(migrationDir, name)))
        .digest("hex"),
      reviewedHashes[i],
      "Unreviewed migration content: " + name,
    );
  const before = snapshot(path);
  const pending = pendingMigrations(before);
  const temp = mkdtempSync(join(tmpdir(), "pmv2-reviewed-upgrade-"));
  try {
    mkdirSync(join(temp, "migrations"));
    mkdirSync(join(temp, "hooks"));
    for (const name of pending)
      copyFileSync(join(migrationDir, name), join(temp, "migrations", name));
    if (pending.length) {
      const result = spawnSync(
        binary,
        [
          "migrate",
          "up",
          "--dir=" + resolve(dataDir),
          "--migrationsDir=" + join(temp, "migrations"),
          "--hooksDir=" + join(temp, "hooks"),
          "--automigrate=false",
        ],
        { encoding: "utf8", timeout: 120000 },
      );
      assert.equal(
        result.status,
        0,
        "Forward migration failed; discard the rehearsal copy (private logs suppressed).",
      );
    }
    verifyUpgrade(before, snapshot(path), pending);
    return pending.map((name) => ({
      name,
      sha256: createHash("sha256")
        .update(readFileSync(join(migrationDir, name)))
        .digest("hex"),
    }));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [confirmation, directory, binary] = process.argv.slice(2);
  assert(
    confirmation === "--disposable-stopped-copy" && directory,
    "Usage: pmv2-forward-upgrade.mjs --disposable-stopped-copy /path/to/restored/pb_data [pocketbase-binary]",
  );
  const applied = forwardUpgrade(directory, { binary });
  console.log(JSON.stringify({ verified: true, applied }, null, 2));
}
