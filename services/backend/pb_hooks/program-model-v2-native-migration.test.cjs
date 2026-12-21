/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { DatabaseSync } = require("node:sqlite");
const { edges, triggerStatements } = require("./program-model-v2-v1-guard.cjs");
const { statements } = require("./program-model-v2-native-activation.cjs");
const migration = fs.readFileSync(
  path.join(__dirname, "../pb_migrations/1760000075_v2_native_authority.js"),
  "utf8",
);
const fixture = () => {
  const db = new DatabaseSync(":memory:");
  for (const [name, refs] of Object.entries(edges)) {
    db.exec(
      "CREATE TABLE " +
        name +
        " (id TEXT PRIMARY KEY, value TEXT" +
        refs.map(([key]) => ", " + key + " TEXT").join("") +
        ")",
    );
  }
  db.exec("CREATE TABLE paideuo_v2_cutover_authority (program TEXT)");
  db.exec(
    "INSERT INTO paideuo_programs VALUES ('migrated','old'),('native','new'),('other','unrelated')",
  );
  db.exec("INSERT INTO paideuo_v2_cutover_authority VALUES ('migrated')");
  for (const sql of triggerStatements()) db.exec(sql);
  const existingTriggers = db
    .prepare("SELECT name,sql FROM sqlite_schema WHERE type='trigger' ORDER BY name")
    .all();
  const collections = new Map();
  const app = {
    findCollectionByNameOrId: (name) => collections.get(name) || { id: name, name },
    save: (collection) => {
      collections.set(collection.name, collection);
      const cols = collection.fields.map(
        (f) => f.name + " " + (f.type === "number" ? "INTEGER" : "TEXT"),
      );
      db.exec("CREATE TABLE " + collection.name + " (id TEXT PRIMARY KEY," + cols.join(",") + ")");
      for (const sql of collection.indexes) db.exec(sql);
    },
    db: () => ({ newQuery: (sql) => ({ execute: () => db.exec(sql) }) }),
    findRecordsByFilter: (name) => db.prepare("SELECT * FROM " + name + " LIMIT 1").all(),
    delete: (collection) => db.exec("DROP TABLE " + collection.name),
  };
  let up, down;
  vm.runInNewContext(migration, {
    migrate: (a, b) => {
      up = a;
      down = b;
    },
    Collection: class {
      constructor(spec) {
        Object.assign(this, spec);
      }
    },
  });
  return { db, collections, existingTriggers, up: () => up(app), down: () => down(app) };
};
test("native migration adds private indexed collections and exact fences without changing migrated fences", () => {
  const f = fixture();
  try {
    f.up();
    for (const c of f.collections.values())
      for (const rule of ["listRule", "viewRule", "createRule", "updateRule", "deleteRule"])
        assert.equal(c[rule], null);
    for (const row of f.existingTriggers)
      assert.equal(
        f.db.prepare("SELECT sql FROM sqlite_schema WHERE name=?").get(row.name).sql,
        row.sql,
      );
    for (const sql of statements())
      assert.equal(
        f.db.prepare("SELECT sql FROM sqlite_schema WHERE name=?").get(sql.split(" ")[2]).sql,
        sql,
      );
    f.db.exec(
      "INSERT INTO paideuo_v2_activation_receipts (id,program,owner,operation_id) VALUES ('receipt','native','owner','op')",
    );
    f.db.exec(
      "INSERT INTO paideuo_v2_native_authority (id,program,owner) VALUES ('authority','native','owner')",
    );
    assert.throws(
      () =>
        f.db.exec(
          "INSERT INTO paideuo_v2_native_authority (id,program,owner) VALUES ('another','native','owner')",
        ),
      /UNIQUE/,
    );
    for (const p of ["native", "migrated"]) {
      assert.throws(
        () => f.db.exec("UPDATE paideuo_programs SET value='changed' WHERE id='" + p + "'"),
        /V1 workout writes/,
      );
      assert.throws(
        () =>
          f.db.exec(
            "INSERT INTO paideuo_program_schedules (id,program) VALUES ('new','" + p + "')",
          ),
        /V1 workout writes/,
      );
    }
    f.db.exec("UPDATE paideuo_programs SET value='allowed' WHERE id='other'");
    f.db.exec("INSERT INTO paideuo_scheduled_sessions (id,schedule) VALUES ('standalone','')");
    assert.throws(() => f.db.exec("UPDATE paideuo_v2_native_authority SET version=2"), /immutable/);
    assert.throws(() => f.db.exec("DELETE FROM paideuo_v2_activation_receipts"), /immutable/);
    assert.throws(f.down, /restore a verified stopped backup/);
  } finally {
    f.db.close();
  }
});
test("empty native schema rollback leaves original migrated fences intact", () => {
  const f = fixture();
  try {
    f.up();
    f.down();
    assert.deepEqual(
      f.db.prepare("SELECT name,sql FROM sqlite_schema WHERE type='trigger' ORDER BY name").all(),
      f.existingTriggers,
    );
    assert.equal(
      f.db.prepare("SELECT name FROM sqlite_schema WHERE name='paideuo_v2_native_authority'").get(),
      undefined,
    );
    assert.throws(
      () => f.db.exec("UPDATE paideuo_programs SET value='changed' WHERE id='migrated'"),
      /V1 workout writes/,
    );
  } finally {
    f.db.close();
  }
});

test("selection ledger upgrade backfills only native genesis and fences immutable history", () => {
  const f = fixture();
  try {
    f.up();
    const activation = "paideuo_v2_activation_receipts",
      authority = "paideuo_v2_native_authority",
      ledger = "paideuo_v2_publication_selections";
    const sql = f.db;
    sql.exec(
      "INSERT INTO " +
        activation +
        " (id,program,owner,publication_receipt,operation_id,request_hash,basis_hash,authority_version) VALUES ('receipt','native','owner','publication','op','request','basis',1)",
    );
    sql.exec(
      "INSERT INTO " +
        authority +
        " (id,program,owner,publication_receipt,activation_receipt,version,basis_hash) VALUES ('authority','native','owner','publication','receipt',1,'basis')",
    );
    const before = sql.prepare("SELECT * FROM " + authority).all();
    const rec = (fields) => ({
      id: fields.id,
      getString: (key) => fields[key] ?? "",
      getInt: (key) => fields[key] ?? 0,
    });
    const collections = new Map();
    const app = {
      findCollectionByNameOrId: (name) => collections.get(name) || { id: name, name },
      findRecordsByFilter: (name) =>
        sql
          .prepare("SELECT * FROM " + name)
          .all()
          .map(rec),
      save: (record) => {
        if (record.fields && Array.isArray(record.fields)) {
          collections.set(record.name, record);
          sql.exec(
            "CREATE TABLE " +
              record.name +
              " (id TEXT PRIMARY KEY," +
              record.fields
                .map((field) => field.name + " " + (field.type === "number" ? "INTEGER" : "TEXT"))
                .join(",") +
              ")",
          );
          for (const index of record.indexes) sql.exec(index);
        } else {
          const keys = Object.keys(record.values);
          sql
            .prepare(
              "INSERT INTO " +
                record.collection.name +
                " (id," +
                keys.join(",") +
                ") VALUES ('selection'," +
                keys.map(() => "?").join(",") +
                ")",
            )
            .run(...Object.values(record.values));
        }
      },
      db: () => ({ newQuery: (statement) => ({ execute: () => sql.exec(statement) }) }),
    };
    let up, down;
    vm.runInNewContext(
      fs.readFileSync(
        path.join(__dirname, "../pb_migrations/1760000076_v2_publication_selection_ledger.js"),
        "utf8",
      ),
      {
        migrate: (a, b) => {
          up = a;
          down = b;
        },
        Collection: class {
          constructor(spec) {
            Object.assign(this, spec);
          }
        },
        Record: class {
          constructor(collection, values) {
            this.collection = collection;
            this.values = values;
          }
        },
      },
    );
    up(app);
    assert.deepEqual(sql.prepare("SELECT * FROM " + authority).all(), before);
    const selected = sql.prepare("SELECT * FROM " + ledger).get();
    assert.equal(selected.program, "native");
    assert.equal(selected.version, 1);
    assert.equal(selected.authority, "authority");
    assert.equal(selected.publication_receipt, "publication");
    assert.equal(selected.operation_id, "op");
    assert.equal(selected.previous_selection, "");
    assert.equal(sql.prepare("SELECT count(*) AS n FROM " + ledger).get().n, 1);
    assert.deepEqual(
      sql.prepare("SELECT * FROM paideuo_v2_cutover_authority").get().program,
      "migrated",
    );
    for (const statement of require("./program-model-v2-native-activation.cjs").selectionStatements())
      assert.equal(
        sql.prepare("SELECT sql FROM sqlite_schema WHERE name=?").get(statement.split(" ")[2]).sql,
        statement,
      );
    assert.throws(() => sql.exec("UPDATE " + ledger + " SET version=2"), /immutable/);
    assert.throws(() => sql.exec("DELETE FROM " + ledger), /immutable/);
    assert.throws(
      () =>
        sql.exec(
          "INSERT INTO " +
            ledger +
            " (id,program,version,operation_id) VALUES ('duplicate','native',1,'other')",
        ),
      /UNIQUE/,
    );
    assert.throws(() => down(app), /restore a verified stopped backup/);
  } finally {
    f.db.close();
  }
});
