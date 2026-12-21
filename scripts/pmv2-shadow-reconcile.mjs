import { createHash } from "node:crypto";
import { closeSync, openSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import domain from "../services/backend/pb_hooks/program-model-v2-domain.cjs";
import { inspectShadow } from "./pmv2-shadow.mjs";
import { buildAuthoringShadow } from "./pmv2-shadow-authoring.mjs";

const { serialize } = domain;
const hash = (value) => createHash("sha256").update(serialize(value)).digest("hex");
const assert = (condition, message) => {
  if (!condition) throw Error(message);
};
const eq = (a, b) => serialize(a) === serialize(b);
const sort = (a, b) => a.kind.localeCompare(b.kind) || a.identity.localeCompare(b.identity);
const disabled = {
  importable: false,
  executionEnabled: false,
  completionEnabled: false,
  offlineSyncAuthority: "unverified",
  parityVerified: false,
  productionCutoverAllowed: false,
};

// Compare actual row sets AND field values, not merely caller-supplied
// fingerprints. Recomputed source is always the authority.
export const compareSourceRows = (fresh, supplied) => {
  const differences = [];
  for (const kind of [...new Set([...Object.keys(fresh), ...Object.keys(supplied ?? {})])].sort()) {
    if (!Object.hasOwn(fresh, kind)) {
      differences.push({ kind, code: "unexpected_source_table" });
      continue;
    }
    const a = fresh[kind],
      b = supplied?.[kind];
    if (!Array.isArray(b)) {
      differences.push({ kind, code: "missing_or_invalid_source_table" });
      continue;
    }
    const suppliedById = new Map();
    for (const row of b) {
      if (!row || typeof row.id !== "string" || !row.row || suppliedById.has(row.id)) {
        differences.push({ kind, code: "invalid_or_duplicate_source_identity" });
        continue;
      }
      suppliedById.set(row.id, row);
    }
    for (const entry of a) {
      const other = suppliedById.get(entry.id);
      if (!other) {
        differences.push({ kind, identity: entry.id, code: "missing_source_row" });
        continue;
      }
      suppliedById.delete(entry.id);
      const fields = [...new Set([...Object.keys(entry.row), ...Object.keys(other.row)])]
        .sort()
        .filter(
          (k) =>
            !eq(entry.row[k], other.row[k]) ||
            Object.hasOwn(entry.row, k) !== Object.hasOwn(other.row, k),
        );
      if (fields.length || entry.sourceHash !== other.sourceHash)
        differences.push({ kind, identity: entry.id, code: "changed_source_row", fields });
    }
    for (const identity of suppliedById.keys())
      differences.push({ kind, identity, code: "unexpected_source_row" });
  }
  return differences;
};

export const compareShadow = (fresh, supplied) => {
  assert(fresh?.kind === "pmv2_migration_shadow", "Invalid regenerated shadow.");
  const differences = compareSourceRows(fresh.source, supplied?.source);
  const artifactMatches = eq(fresh, supplied);
  const authoring = buildAuthoringShadow(fresh);
  const conflicts = [...fresh.conflicts, ...authoring.conflicts];
  const body = {
    schemaVersion: 1,
    kind: "pmv2_shadow_reconciliation",
    programId: fresh.programId,
    sourceHash: fresh.sourceHash,
    shadowHash: fresh.shadowHash,
    sourceRowParity: differences.length === 0,
    artifactMatches,
    differences,
    conflicts,
    sourceSessionCount: fresh.sourceSessionCount,
    mappedSessionCount: fresh.mappedSessionCount,
    currentPrescriptionCount: authoring.sourceMappings.length,
    datedSourceRelationCount: authoring.relations.length,
    identityLedgerEligible: artifactMatches && differences.length === 0 && conflicts.length === 0,
    ...disabled,
  };
  return { report: { ...body, reconciliationHash: hash(body) }, authoring };
};

// This is a separate disposable audit store, NOT a PocketBase migration or
// execution allocator. All execution IDs are proposed legacy IDs, never
// authorized reservations. Preserve the exact source rows and separate models.
export const buildIdentityLedger = (fresh, supplied) => {
  const { report, authoring } = compareShadow(fresh, supplied);
  assert(
    report.identityLedgerEligible,
    "Reconciliation conflicts prohibit identity ledger persistence.",
  );
  const records = [];
  const add = (kind, identity, value) => {
    const payload = serialize(value);
    records.push({ kind, identity, payload, digest: hash(value) });
  };
  for (const [kind, rows] of Object.entries(fresh.source))
    for (const row of rows) add("source_" + kind, row.id, row);
  add("program_mapping", fresh.mappings.program.sourceId, fresh.mappings.program);
  for (const [kind, values] of [
    ["block_mapping", fresh.mappings.blocks],
    ["week_mapping", fresh.mappings.weeks],
    ["session_mapping", fresh.mappings.sessions],
    ["authoring_mapping", authoring.sourceMappings],
  ])
    for (const value of values) add(kind, value.sourceId, value);
  for (const relation of authoring.relations)
    add("dated_source_relation", relation.executionId, relation);
  add("projection", "dated", fresh.model);
  add("projection", "authoring", authoring.model);
  records.sort(sort);
  assert(
    new Set(records.map((r) => r.kind + ":" + r.identity)).size === records.length,
    "Duplicate persisted mapping identity.",
  );
  const manifest = {
    schemaVersion: 1,
    kind: "pmv2_disposable_identity_ledger",
    programId: fresh.programId,
    sourceHash: fresh.sourceHash,
    shadowHash: fresh.shadowHash,
    reconciliationHash: report.reconciliationHash,
    recordCount: records.length,
    recordHash: hash(records),
    ...disabled,
  };
  return { manifest, records };
};
const schema = `
  CREATE TABLE manifest (id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL);
  CREATE TABLE ledger_records (
    kind TEXT NOT NULL, identity TEXT NOT NULL, payload TEXT NOT NULL, digest TEXT NOT NULL,
    PRIMARY KEY(kind,identity)
  ) WITHOUT ROWID;
`;

export const verifyIdentityLedger = (path, expected) => {
  const db = new DatabaseSync(resolve(path), { readOnly: true });
  try {
    db.exec("BEGIN");
    const entries = db.prepare("SELECT id,payload FROM manifest").all();
    assert(
      entries.length === 1 &&
        entries[0].id === 1 &&
        entries[0].payload === serialize(expected.manifest),
      "Ledger manifest mismatch.",
    );
    const actual = db
      .prepare("SELECT kind,identity,payload,digest FROM ledger_records ORDER BY kind,identity")
      .all()
      .sort(sort);
    assert(eq(actual, expected.records), "Ledger record set or content mismatch.");
    assert(hash(actual) === expected.manifest.recordHash, "Ledger record fingerprint mismatch.");
    db.exec("ROLLBACK");
    return {
      ledgerVerified: true,
      recordCount: actual.length,
      ledgerHash: expected.manifest.recordHash,
      ...disabled,
    };
  } finally {
    db.close();
  }
};

export const persistIdentityLedger = (path, expected) => {
  // Exclusively reserve a new private file: never overwrite a source DB,
  // another ledger, or an existing link. Failed output is not reusable.
  const fd = openSync(resolve(path), "wx", 0o600);
  closeSync(fd);
  const db = new DatabaseSync(resolve(path));
  try {
    db.exec("PRAGMA synchronous=FULL; BEGIN IMMEDIATE");
    db.exec(schema);
    db.prepare("INSERT INTO manifest VALUES (1,?)").run(serialize(expected.manifest));
    const put = db.prepare("INSERT INTO ledger_records VALUES (?,?,?,?)");
    for (const r of expected.records) put.run(r.kind, r.identity, r.payload, r.digest);
    db.exec("COMMIT");
  } finally {
    db.close();
  }
  return verifyIdentityLedger(path, expected);
};

export const parseArgs = (args) => {
  const valid = new Set([
    "--snapshot",
    "--program",
    "--shadow",
    "--write-ledger",
    "--verify-ledger",
  ]);
  const options = new Map();
  for (let i = 0; i < args.length; i += 2) {
    assert(
      valid.has(args[i]) && args[i + 1] && !options.has(args[i]),
      "Invalid reconciliation arguments.",
    );
    options.set(args[i], args[i + 1]);
  }
  assert(
    ["--snapshot", "--program", "--shadow"].every((k) => options.has(k)) &&
      !(options.has("--write-ledger") && options.has("--verify-ledger")),
    "Usage: --snapshot <copied DB> --program <ID> --shadow <private JSON> [--write-ledger <new SQLite file> | --verify-ledger <existing SQLite file>]",
  );
  return Object.fromEntries(options);
};
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const supplied = JSON.parse(readFileSync(opts["--shadow"], "utf8"));
    const fresh = inspectShadow(opts["--snapshot"], opts["--program"]);
    const { report } = compareShadow(fresh, supplied);
    let ledger = null;
    if (report.identityLedgerEligible && (opts["--write-ledger"] || opts["--verify-ledger"])) {
      const expected = buildIdentityLedger(fresh, supplied);
      ledger = opts["--write-ledger"]
        ? persistIdentityLedger(opts["--write-ledger"], expected)
        : verifyIdentityLedger(opts["--verify-ledger"], expected);
    }
    process.stdout.write(JSON.stringify({ ...report, ledger }, null, 2) + "\n");
    if (!report.identityLedgerEligible) process.exitCode = 2;
  } catch (error) {
    process.stderr.write(String(error.message) + "\n");
    process.exitCode = 1;
  }
}
