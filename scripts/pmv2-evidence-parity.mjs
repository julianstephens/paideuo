import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import domain from "../services/backend/pb_hooks/program-model-v2-domain.cjs";
import { inspectShadowDatabase } from "./pmv2-shadow.mjs";
import { buildIdentityLedger, verifyIdentityLedger } from "./pmv2-shadow-reconcile.mjs";
import { inspectAttachmentCopy } from "./pmv2-attachment-inventory.mjs";
import { expectedAttachmentReferences } from "./pmv2-attachment-references.mjs";
import { inspectEvidenceRelations } from "./pmv2-evidence-relations.mjs";

const { serialize } = domain;
const hash = (value) => createHash("sha256").update(serialize(value)).digest("hex");
const assert = (ok, message) => {
  if (!ok) throw Error(message);
};
const quote = (name) => '"' + name.replaceAll('"', '""') + '"';
const isV2 = (name) => name.startsWith("paideuo_v2_");
const tableNames = (db) =>
  db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    .all()
    .map((row) => row.name)
    .filter((n) => n.startsWith("paideuo_"));
const columns = (db) => (table) =>
  db
    .prepare(`PRAGMA table_info(${quote(table)})`)
    .all()
    .map(({ name, type, notnull, dflt_value, pk }) => ({ name, type, notnull, dflt_value, pk }));
const fieldsOf = (db, table) => columns(db)(table).map((c) => c.name);

// Preserve SQLite storage classes, rather than coercing integers to JS
// numbers (which loses precision) or interpreting arbitrary strings as JSON.
const cell = (value) => {
  if (value === null) return ["null"];
  if (typeof value === "bigint") return ["integer", String(value)];
  if (typeof value === "number") {
    assert(Number.isFinite(value), "Non-finite SQLite numeric evidence.");
    return ["real", Object.is(value, -0) ? "-0" : String(value)];
  }
  if (typeof value === "string") return ["text", value];
  if (value instanceof Uint8Array) return ["blob", Buffer.from(value).toString("hex")];
  throw Error("Unsupported SQLite evidence storage class.");
};
export const encodeEvidenceRow = (row) =>
  Object.fromEntries(
    Object.keys(row)
      .sort()
      .map((k) => [k, cell(row[k])]),
  );
const iterator = (db, table) => {
  const stmt = db.prepare(`SELECT * FROM ${quote(table)} ORDER BY id COLLATE BINARY`);
  stmt.setReadBigInts(true);
  return stmt.iterate()[Symbol.iterator]();
};
const compareId = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const take = (iter, previous) => {
  const next = iter.next();
  if (next.done) return null;
  const row = next.value;
  assert(
    typeof row.id === "string" &&
      row.id.length > 0 &&
      (previous === null || compareId(previous, row.id) < 0),
    "Missing, duplicate or unordered evidence identity.",
  );
  return row;
};
const compareTable = (source, candidate, table, sourceExists, candidateExists) => {
  const sourceColumns = sourceExists ? columns(source)(table) : [];
  const candidateColumns = candidateExists ? columns(candidate)(table) : [];
  const differences = [];
  const aNames = sourceColumns.map((x) => x.name),
    bNames = candidateColumns.map((x) => x.name);
  const v2 = isV2(table);
  if (!sourceExists && !v2) differences.push({ code: "unexpected_legacy_table" });
  if (!candidateExists) differences.push({ code: "missing_source_table" });
  if (sourceExists && candidateExists && serialize(sourceColumns) !== serialize(candidateColumns)) {
    differences.push({
      code: "table_schema_changed",
      missingFields: aNames.filter((k) => !bNames.includes(k)),
      addedFields: bNames.filter((k) => !aNames.includes(k)),
    });
  }
  if ((sourceExists && !aNames.includes("id")) || (candidateExists && !bNames.includes("id"))) {
    return {
      table,
      sourceCount: null,
      candidateCount: null,
      addedV2Count: null,
      sourceHash: null,
      candidateHash: null,
      differences: [...differences, { code: "unverifiable_table_without_id" }],
    };
  }
  const a = sourceExists ? iterator(source, table) : [][Symbol.iterator]();
  const b = candidateExists ? iterator(candidate, table) : [][Symbol.iterator]();
  const ah = createHash("sha256"),
    bh = createHash("sha256");
  let ar = take(a, null),
    br = take(b, null),
    sourceCount = 0,
    candidateCount = 0,
    addedV2Count = 0;
  const nextA = () => {
    const identity = ar.id;
    ah.update(serialize(encodeEvidenceRow(ar)) + "\n");
    sourceCount++;
    ar = take(a, identity);
  };
  const nextB = () => {
    const identity = br.id;
    bh.update(serialize(encodeEvidenceRow(br)) + "\n");
    candidateCount++;
    br = take(b, identity);
  };
  while (ar || br) {
    const cmp = ar && br ? compareId(ar.id, br.id) : ar ? -1 : 1;
    if (cmp < 0) {
      differences.push({ code: "missing_source_row", identity: ar.id });
      nextA();
      continue;
    }
    if (cmp > 0) {
      if (v2) addedV2Count++;
      else differences.push({ code: "unexpected_legacy_row", identity: br.id });
      nextB();
      continue;
    }
    const ea = encodeEvidenceRow(ar),
      eb = encodeEvidenceRow(br);
    const fields = [...new Set([...Object.keys(ea), ...Object.keys(eb)])]
      .sort()
      .filter((k) => serialize(ea[k]) !== serialize(eb[k]));
    if (fields.length) differences.push({ code: "changed_source_row", identity: ar.id, fields });
    nextA();
    nextB();
  }
  return {
    table,
    sourceCount,
    candidateCount,
    addedV2Count,
    sourceHash: ah.digest("hex"),
    candidateHash: bh.digest("hex"),
    differences,
  };
};

// A candidate must not "repair" an orphan by deleting its relation or
// file-field declaration from _collections. Compare the source collection
// metadata as well as SQLite row/column sets, allowing only new V2 collections.
const compareCollectionSchemas = (source, candidate) => {
  const read = (db) => {
    const fields = fieldsOf(db, "_collections");
    if (!["id", "name", "fields"].every((k) => fields.includes(k))) return null;
    return db
      .prepare("SELECT id,name,fields FROM _collections ORDER BY id")
      .all()
      .filter((r) => typeof r.name === "string" && r.name.startsWith("paideuo_"));
  };
  const a = read(source),
    b = read(candidate),
    differences = [];
  if (!a || !b)
    return { verified: false, differences: [{ code: "collection_schema_metadata_missing" }] };
  const byName = new Map(b.map((r) => [r.name, r]));
  const existing = new Set(a.map((r) => r.name));
  for (const row of a) {
    const other = byName.get(row.name);
    if (!other) {
      differences.push({ code: "missing_collection_schema", table: row.name });
      continue;
    }
    let sameFields = false;
    try {
      sameFields = serialize(JSON.parse(row.fields)) === serialize(JSON.parse(other.fields));
    } catch {
      sameFields = false;
    }
    if (row.id !== other.id || !sameFields)
      differences.push({ code: "changed_collection_schema", table: row.name });
  }
  for (const row of b)
    if (!existing.has(row.name) && !isV2(row.name))
      differences.push({ code: "unexpected_legacy_collection_schema", table: row.name });
  return { verified: differences.length === 0, differences };
};

const requireDistinct = (a, b) => {
  const x = statSync(resolve(a)),
    y = statSync(resolve(b));
  assert(x.isFile() && y.isFile(), "Both database paths must be regular copied database files.");
  assert(
    !(x.dev === y.dev && x.ino === y.ino),
    "Source and candidate must be independent database copies.",
  );
};

// Full evidence retention comparison, not a V2 importer. Existing V1
// and V2 rows must be preserved byte-for-value. Additive V2 rows are
// counted but are NOT certified as correctly allocated or executable.
export const inspectEvidenceParity = ({
  sourcePath,
  candidatePath,
  programId,
  shadow,
  ledgerPath,
  sourceStorage,
  candidateStorage,
}) => {
  requireDistinct(sourcePath, candidatePath);
  assert(
    Boolean(sourceStorage) === Boolean(candidateStorage),
    "Provide both storage copies or neither.",
  );
  const source = new DatabaseSync(resolve(sourcePath), { readOnly: true });
  let candidate;
  try {
    candidate = new DatabaseSync(resolve(candidatePath), { readOnly: true });
    source.exec("BEGIN");
    candidate.exec("BEGIN");
    const fresh = inspectShadowDatabase(source, programId);
    const expected = buildIdentityLedger(fresh, shadow);
    const verified = verifyIdentityLedger(ledgerPath, expected);
    const a = tableNames(source),
      b = tableNames(candidate),
      aSet = new Set(a),
      bSet = new Set(b);
    const tables = [...new Set([...a, ...b])]
      .sort()
      .map((table) => compareTable(source, candidate, table, aSet.has(table), bSet.has(table)));
    const collectionSchemas = compareCollectionSchemas(source, candidate);
    const sourceRelations = inspectEvidenceRelations(source, a, fieldsOf);
    const candidateRelations = inspectEvidenceRelations(candidate, b, fieldsOf);
    // The proposed V1 IDs cannot be reused if pre-existing reservations
    // already claim them. New candidate reservations are a separate check.
    const proposed = new Set(fresh.mappings.sessions.map((m) => m.executionId));
    const reservations = "paideuo_v2_execution_reservations";
    const sourceReservationCollisions = aSet.has(reservations)
      ? source
          .prepare(`SELECT id FROM ${reservations} ORDER BY id`)
          .all()
          .filter((r) => proposed.has(r.id))
          .map((r) => r.id)
      : [];
    const candidateProposedReservations = bSet.has(reservations)
      ? candidate
          .prepare(`SELECT id FROM ${reservations} ORDER BY id`)
          .all()
          .filter((r) => proposed.has(r.id)).length
      : 0;
    let attachments = null;
    if (sourceStorage && candidateStorage) {
      const sa = statSync(resolve(sourceStorage)),
        ca = statSync(resolve(candidateStorage));
      assert(
        !(sa.dev === ca.dev && sa.ino === ca.ino),
        "Storage roots must be independent copies.",
      );
      const sourceCopy = inspectAttachmentCopy(
        sourceStorage,
        expectedAttachmentReferences(source, a, fieldsOf),
      );
      const candidateCopy = inspectAttachmentCopy(
        candidateStorage,
        expectedAttachmentReferences(candidate, b, fieldsOf),
      );
      const matches = ["fileCount", "totalBytes", "pathIdentityHash", "contentHash"].every(
        (k) => sourceCopy[k] === candidateCopy[k],
      );
      attachments = {
        matches,
        source: sourceCopy,
        candidate: candidateCopy,
        fileFieldsVerified:
          sourceCopy.attachmentFileFieldsReconciled && candidateCopy.attachmentFileFieldsReconciled,
      };
    }
    const rowParity = tables.every((t) => t.differences.length === 0);
    const relationParity =
      sourceRelations.verified && candidateRelations.verified && collectionSchemas.verified;
    const blockers = [
      ...(!rowParity ? ["database_evidence_differences"] : []),
      ...(!relationParity ? ["unresolved_declared_or_known_relations"] : []),
      ...(sourceReservationCollisions.length ? ["proposed_execution_id_already_reserved"] : []),
      ...(!attachments
        ? ["attachment_copies_not_compared"]
        : !attachments.matches || !attachments.fileFieldsVerified
          ? ["attachment_parity_unverified"]
          : []),
    ];
    const body = {
      schemaVersion: 1,
      kind: "pmv2_evidence_retention_comparison",
      programId,
      sourceHash: fresh.sourceHash,
      shadowHash: fresh.shadowHash,
      ledgerHash: verified.ledgerHash,
      sourceSessionCount: fresh.sourceSessionCount,
      ledgerVerified: true,
      tables,
      collectionSchemas,
      sourceRelations,
      candidateRelations,
      sourceReservationCollisions,
      candidateProposedReservations,
      attachments,
      rowParity,
      relationParity,
      retentionEvidenceVerified: blockers.length === 0,
      blockers,
      remainingGates: [
        "server_v2_identity_and_content_allocation_not_verified",
        "arbitrary_json_relation_semantics_not_verified",
        "android_offline_evidence_not_verified",
        "consumer_and_rollback_rehearsal_not_verified",
      ],
      importable: false,
      executionEnabled: false,
      completionEnabled: false,
      offlineSyncAuthority: "unverified",
      parityVerified: false,
      productionCutoverAllowed: false,
    };
    source.exec("ROLLBACK");
    candidate.exec("ROLLBACK");
    return { ...body, reportHash: hash(body) };
  } finally {
    candidate?.close();
    source.close();
  }
};

export const parseArgs = (args) => {
  const required = ["--snapshot", "--candidate", "--program", "--shadow", "--ledger"];
  const valid = new Set([...required, "--source-attachments", "--candidate-attachments"]);
  const options = new Map();
  for (let i = 0; i < args.length; i += 2) {
    assert(
      valid.has(args[i]) && args[i + 1] && !options.has(args[i]),
      "Invalid evidence parity arguments.",
    );
    options.set(args[i], args[i + 1]);
  }
  assert(
    required.every((k) => options.has(k)) &&
      options.has("--source-attachments") === options.has("--candidate-attachments"),
    "Usage: --snapshot <copied DB> --candidate <independent copied DB> --program <ID> --shadow <JSON> --ledger <DB> [--source-attachments <dir> --candidate-attachments <dir>]",
  );
  return Object.fromEntries(options);
};
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const o = parseArgs(process.argv.slice(2));
    const report = inspectEvidenceParity({
      sourcePath: o["--snapshot"],
      candidatePath: o["--candidate"],
      programId: o["--program"],
      shadow: JSON.parse(readFileSync(o["--shadow"], "utf8")),
      ledgerPath: o["--ledger"],
      sourceStorage: o["--source-attachments"],
      candidateStorage: o["--candidate-attachments"],
    });
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    if (!report.retentionEvidenceVerified) process.exitCode = 2;
  } catch (error) {
    process.stderr.write(String(error.message) + "\n");
    process.exitCode = 1;
  }
}
