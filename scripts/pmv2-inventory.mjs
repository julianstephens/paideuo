import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { inspectGppRelations } from "./pmv2-inventory-relations.mjs";
import { inspectAttachmentCopy } from "./pmv2-attachment-inventory.mjs";
import { expectedAttachmentReferences } from "./pmv2-attachment-references.mjs";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const identifier = (name) => '"' + name.replaceAll('"', '""') + '"';
const canonical = (value) => {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return { bytesHex: Buffer.from(value).toString("hex") };
  }
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  }
  if (typeof value === "bigint") return { bigintDecimal: String(value) };
  return value;
};
const serialize = (value) => JSON.stringify(canonical(value));

const assertIdentifier = (id) => {
  if (typeof id !== "string" || !/^[A-Za-z0-9]{15}$/.test(id)) {
    throw Error("An exact 15-character PocketBase program ID is required.");
  }
  return id;
};
const tablesOf = (db) =>
  db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'paideuo_%' ORDER BY name",
    )
    .all()
    .map((row) => row.name);
const fieldsOf = (db, table) =>
  db
    .prepare(`PRAGMA table_info(${identifier(table)})`)
    .all()
    .map((row) => row.name);
const evidence = (rows) => {
  const contentDigest = createHash("sha256");
  const identityDigest = createHash("sha256");
  let count = 0;
  const statuses = {};
  const ids = new Set();
  for (const row of rows) {
    count += 1;
    const id = row.id;
    if (typeof id !== "string" || ids.has(id)) {
      throw Error("Duplicate or missing database identity in inventory.");
    }
    ids.add(id);
    contentDigest.update(serialize(row) + "\n");
    identityDigest.update(id + "\n");
    if (typeof row.status === "string") {
      statuses[row.status] = (statuses[row.status] ?? 0) + 1;
    }
  }
  return {
    count,
    identityHash: identityDigest.digest("hex"),
    contentHash: contentDigest.digest("hex"),
    ...(Object.keys(statuses).length ? { statuses: canonical(statuses) } : {}),
  };
};

/**
 * Strict read-only inventory of a *copied* PocketBase SQLite database.
 * It deliberately does NOT claim that attachment files, offline Android
 * journals or completed-result provenance have been verified.
 */
export const inspectV2MigrationSnapshot = (dbFile, programId, attachmentDirectory) => {
  assertIdentifier(programId);
  const db = new DatabaseSync(resolve(dbFile), { readOnly: true });
  try {
    db.exec("BEGIN");
    const tables = tablesOf(db);
    const exists = (table) => tables.includes(table);
    if (
      !exists("paideuo_programs") ||
      !exists("paideuo_scheduled_sessions") ||
      !exists("paideuo_program_schedules")
    ) {
      throw Error("Snapshot is missing essential V1 program/session tables.");
    }
    const found = db.prepare("SELECT id FROM paideuo_programs WHERE id = ?").get(programId);
    if (!found) throw Error("Requested GPP program was not found in the snapshot.");

    const inventory = {};
    const programLinked = {};
    for (const table of tables) {
      const fields = fieldsOf(db, table);
      if (!fields.includes("id")) {
        throw Error(`Cannot inventory ${table}: no id column.`);
      }
      const select = `SELECT * FROM ${identifier(table)} ORDER BY id`;
      inventory[table] = evidence(db.prepare(select).iterate());
      if (fields.includes("program")) {
        programLinked[table] = evidence(
          db
            .prepare(`SELECT * FROM ${identifier(table)} WHERE program = ? ORDER BY id`)
            .iterate(programId),
        );
      }
    }
    const gppSessions = evidence(
      db
        .prepare(
          `SELECT session.*
       FROM paideuo_scheduled_sessions AS session
       INNER JOIN paideuo_program_schedules AS schedule
         ON schedule.id = session.schedule
       WHERE schedule.program = ?
       ORDER BY session.id`,
        )
        .iterate(programId),
    );
    const orphanedScheduleSessions = db
      .prepare(
        `SELECT COUNT(*) AS count FROM paideuo_scheduled_sessions AS session
       LEFT JOIN paideuo_program_schedules AS schedule
         ON schedule.id = session.schedule
       WHERE schedule.id IS NULL`,
      )
      .get().count;
    const duplicateScheduleSources = db
      .prepare(
        `SELECT COUNT(*) AS count FROM (
         SELECT schedule, source_prescription_id
         FROM paideuo_scheduled_sessions
         GROUP BY schedule, source_prescription_id
         HAVING COUNT(*) > 1
       )`,
      )
      .get().count;
    const relations = inspectGppRelations({
      db,
      tables,
      fieldsOf,
      programId,
      evidence,
    });
    const expectedAttachments = attachmentDirectory
      ? expectedAttachmentReferences(db, tables, fieldsOf)
      : null;
    const attachmentCopy = attachmentDirectory
      ? inspectAttachmentCopy(attachmentDirectory, expectedAttachments)
      : null;
    const manifest = {
      schemaVersion: 1,
      kind: "pmv2_migration_snapshot_inventory",
      programId,
      databaseTables: inventory,
      directlyProgramLinkedTables: programLinked,
      gppScheduledSessions: gppSessions,
      ...relations,
      attachmentCopy,
      structuralAnomalies: {
        orphanedScheduleSessions: Number(orphanedScheduleSessions),
        duplicateScheduleSources: Number(duplicateScheduleSources),
      },
      excludedEvidence: [
        ...(attachmentCopy
          ? [
              ...(attachmentCopy.attachmentFileFieldsReconciled
                ? []
                : ["attachment_db_file_field_reconciliation_not_verified"]),
            ]
          : ["attachment_file_bytes_not_scanned"]),
        "android_offline_queues_not_inspected",
        "non_session_indirect_relations_not_fully_mapped",
        "backup_restore_not_rehearsed",
        "v1_v2_identity_and_field_parity_not_verified",
      ],
      parityVerified: false,
      productionCutoverAllowed: false,
    };
    db.exec("ROLLBACK");
    return { ...manifest, manifestHash: hash(serialize(manifest)) };
  } finally {
    db.close();
  }
};

export const parseArgs = (args) => {
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    if (
      !["--snapshot", "--program", "--attachments"].includes(flag) ||
      !args[i + 1] ||
      options[flag] !== undefined
    ) {
      throw Error(
        "Usage: node scripts/pmv2-inventory.mjs --snapshot <copy-of-data.db> --program <15-char-id> [--attachments <copied-storage-dir>]",
      );
    }
    options[flag] = args[i + 1];
  }
  if (!options["--snapshot"] || !options["--program"]) {
    throw Error(
      "Both --snapshot and --program are required. Use a copied DB, never the live file.",
    );
  }
  return {
    snapshot: options["--snapshot"],
    programId: options["--program"],
    ...(options["--attachments"] ? { attachments: options["--attachments"] } : {}),
  };
};
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const { snapshot, programId, attachments } = parseArgs(process.argv.slice(2));
    process.stdout.write(
      JSON.stringify(inspectV2MigrationSnapshot(snapshot, programId, attachments), null, 2) + "\n",
    );
  } catch (error) {
    process.stderr.write(String(error.message) + "\n");
    process.exitCode = 1;
  }
}
