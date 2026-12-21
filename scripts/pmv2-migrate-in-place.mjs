// Place in Paideuo's scripts/ directory. Requires Node 24 and the production
// PocketBase binary. This is an offline, single-program maintenance command.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import domain from "../services/backend/pb_hooks/program-model-v2-domain.cjs";
import preparation from "../services/backend/pb_hooks/program-model-v2-legacy-publication-preparation.cjs";
import materialization from "../services/backend/pb_hooks/program-model-v2-legacy-execution-materialization.cjs";
import publication from "../services/backend/pb_hooks/program-model-v2-legacy-publication-seal.cjs";
import history from "../services/backend/pb_hooks/program-model-v2-legacy-history.cjs";
import { inspectShadow } from "./pmv2-shadow.mjs";
import { buildIdentityLedger, persistIdentityLedger } from "./pmv2-shadow-reconcile.mjs";
import {
  buildCandidatePayload,
  generatedMigration,
  schemaMigrationPlan,
  verifyCandidateDraft,
  describeMigrationFailure,
} from "./pmv2-candidate-migrate.mjs";
import { buildLegacyIdentityClaims } from "./pmv2-legacy-identity-claims.mjs";
import { buildPublicationReconciliation } from "./pmv2-publication-plan.mjs";
import { readHistoryEvidence } from "./pmv2-legacy-history.mjs";
import { inspectEvidenceParity } from "./pmv2-evidence-parity.mjs";
import { fingerprint, inspectCandidateSemanticParity } from "./pmv2-candidate-semantic-parity.mjs";
import { installAuthority } from "./pmv2-production-cutover.mjs";
import {
  retirementInventory,
  retirementMigration,
  retainedFingerprint,
} from "./pmv2-retire-observations.mjs";

const root = resolve(import.meta.dirname, "..");
const migrationName = "9999999997_pmv2_in_place_import.js";
const cleanupName = "9999999998_pmv2_retire_observations.js";
class MigrationAssertion extends Error {}
const assert = (ok, message) => {
  if (!ok) throw new MigrationAssertion(message);
};
const hash = (x) => createHash("sha256").update(domain.serialize(x)).digest("hex");
const dbPath = (dir) => join(dir, "data.db");
const stores = (dir) => join(dir, "storage");
const inDir = (parent, child) => {
  const r = relative(parent, child);
  return r === "" || (!isAbsolute(r) && r !== ".." && !r.startsWith(".." + sep));
};
const newPath = (p) => join(realpathSync(dirname(resolve(p))), basename(resolve(p)));

function checkTree(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    assert(
      !entry.isSymbolicLink(),
      "Symlink in data directory; use a real stopped data directory.",
    );
    if (entry.isDirectory()) checkTree(p);
    else
      assert(
        entry.isFile() && lstatSync(p).nlink === 1,
        "Unsupported file or hard link in data directory.",
      );
  }
}
function checkStopped(dir) {
  assert(lstatSync(dbPath(dir)).isFile(), "Missing data.db.");
  for (const file of readdirSync(dir)) {
    assert(
      !/\.db-(wal|shm|journal)$/.test(file),
      "SQLite sidecar present. Stop PocketBase cleanly; do not delete sidecars manually.",
    );
  }
  checkTree(dir);
}
function copyData(from, to) {
  mkdirSync(to, { mode: 0o700 });
  for (const name of readdirSync(from)) {
    if (name === ".pmv2-migration-lock") continue;
    cpSync(join(from, name), join(to, name), { recursive: true, force: false, errorOnExist: true });
  }
  assert(
    fingerprint(dbPath(from)) === fingerprint(dbPath(to)),
    "Backup data.db differs from source.",
  );
}
function storage(dir) {
  const p = stores(dir);
  if (!existsSync(p)) mkdirSync(p, { mode: 0o700 });
  return p;
}
function assertIntegrity(path) {
  using db = new DatabaseSync(path, { readOnly: true });
  const rows = db.prepare("PRAGMA integrity_check").all();
  assert(rows.length === 1 && Object.values(rows[0])[0] === "ok", "SQLite integrity check failed.");
}
function readAuthority(path, programId) {
  using db = new DatabaseSync(path, { readOnly: true });
  if (
    !db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='paideuo_v2_cutover_authority'",
      )
      .get()
  )
    return null;
  const rows = db.prepare("SELECT * FROM paideuo_v2_cutover_authority").all();
  if (!rows.length) return null;
  assert(
    rows.length === 1 && rows[0].program === programId,
    "Different or multiple cutover authorities already exist.",
  );
  return rows[0];
}
function assertNoImport(path, programId) {
  using db = new DatabaseSync(path, { readOnly: true });
  assert(
    !db.prepare("SELECT 1 FROM _migrations WHERE file=?").get(migrationName),
    "Import already journaled without authority; do not retry. Restore backup.",
  );
  // The native importer also validates this; detect partial state before DDL.
  for (const { name } of db
    .prepare("SELECT name FROM _collections WHERE name GLOB 'paideuo_v2_*'")
    .all()) {
    assert(/^paideuo_v2_[a-z_]+$/.test(name), "Unexpected V2 collection name.");
    const fields = db.prepare('PRAGMA table_info("' + name + '")').all();
    if (fields.some((f) => f.name === "program"))
      assert(
        !db.prepare('SELECT 1 FROM "' + name + '" WHERE program=? LIMIT 1').get(programId),
        "Existing V2 program records; refusing to overwrite or resume partial import.",
      );
  }
}
function derive(sourcePath, programId, ledgerPath) {
  const fresh = inspectShadow(sourcePath, programId);
  const ledger = persistIdentityLedger(ledgerPath, buildIdentityLedger(fresh, fresh));
  const payload = buildCandidatePayload(fresh, ledger);
  payload.identityClaims = buildLegacyIdentityClaims(sourcePath, payload);
  payload.publicationPlan = buildPublicationReconciliation(fresh, payload);
  payload.publicationPlanHash = hash(payload.publicationPlan);
  const schedule = fresh.source.schedule[0].row,
    status = fresh.source.program[0].row.status;
  payload.materializationPreparationHash = preparation.preparationRecords(
    payload,
    schedule,
    status,
    hash,
  ).report.publicationPreparationHash;
  payload.publicationMaterializationHash = materialization.materializationRecords(
    payload,
    schedule,
    status,
    hash,
  ).report.executionIdentityMaterializationHash;
  const sealed = publication.publicationRecords(payload, schedule, status, hash);
  payload.historyPublicationHash = sealed.report.migrationPublicationHash;
  payload.historyEvidence = readHistoryEvidence(sourcePath, payload);
  const integrated = history.historyRecords(payload, sealed, hash);
  return { fresh, payload, historyHash: integrated.report.legacyHistoryHash };
}
function pb(binary, dir, migrations, hooks, phase) {
  const args = [
    "migrate",
    "up",
    "--dir=" + dir,
    "--migrationsDir=" + migrations,
    "--hooksDir=" + hooks,
    "--automigrate=false",
  ];
  const r = spawnSync(binary, args, {
    cwd: root,
    encoding: "utf8",
    timeout: 180000,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (r.error || r.status !== 0 || r.signal) {
    const diagnostic = describeMigrationFailure(r, phase === "schema" ? "schema" : "draft");
    throw Error(
      "PocketBase " +
        phase +
        " failed: " +
        JSON.stringify(diagnostic) +
        ". Raw output suppressed because it may contain private records.",
    );
  }
}
function retire(binary, dir, temp, hooks) {
  let before, retained;
  {
    using db = new DatabaseSync(dbPath(dir), { readOnly: true });
    before = retirementInventory(db);
    retained = retainedFingerprint(db, before.retained);
  }
  if (!before.removed.length) return [];
  const migrations = join(temp, "retirement");
  mkdirSync(migrations, { mode: 0o700 });
  writeFileSync(join(migrations, cleanupName), retirementMigration(before.removed), {
    mode: 0o600,
    flag: "wx",
  });
  pb(binary, dir, migrations, hooks, "cleanup");
  using db = new DatabaseSync(dbPath(dir), { readOnly: true });
  const names = db
    .prepare("SELECT name FROM _collections ORDER BY name")
    .all()
    .map((r) => r.name);
  assert(
    JSON.stringify(names) === JSON.stringify(before.retained),
    "Unexpected collection removal.",
  );
  for (const name of before.removed)
    assert(
      !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name),
      "Retired table still exists.",
    );
  assert(
    retainedFingerprint(db, before.retained) === retained,
    "Cleanup modified retained records.",
  );
  return before.removed;
}

function migrate({ sourceDir, targetDir, programId, binary, temp, stage }) {
  const sourcePath = dbPath(sourceDir),
    candidatePath = dbPath(targetDir);
  const ledgerPath = join(temp, "ledger.db");
  const initialHash = fingerprint(sourcePath);
  assert(fingerprint(candidatePath) === initialHash, "Target changed since backup.");
  stage("derive and validate migration plan");
  const { fresh, payload, historyHash } = derive(sourcePath, programId, ledgerPath);
  const auditOptions = {
    sourcePath,
    candidatePath,
    programId,
    shadow: fresh,
    ledgerPath,
    sourceStorage: storage(sourceDir),
    candidateStorage: storage(targetDir),
  };
  const baseline = inspectEvidenceParity(auditOptions);
  assert(baseline.retentionEvidenceVerified, "Pre-migration evidence verification failed.");
  assertNoImport(candidatePath, programId);
  assert(fingerprint(candidatePath) === initialHash, "Target changed during preflight.");
  const hooks = join(temp, "hooks"),
    migrations = join(temp, "schema");
  mkdirSync(hooks, { mode: 0o700 });
  mkdirSync(migrations, { mode: 0o700 });
  const hookSource = join(root, "services/backend/pb_hooks");
  const schemaSource = join(root, "services/backend/pb_migrations");
  for (const file of readdirSync(hookSource).filter(
    (f) => f.endsWith(".cjs") && !f.endsWith(".test.cjs"),
  ))
    copyFileSync(join(hookSource, file), join(hooks, file));
  const plan = schemaMigrationPlan(
    candidatePath,
    readdirSync(schemaSource).filter((f) => f.endsWith(".js")),
  );
  for (const file of plan.files) copyFileSync(join(schemaSource, file), join(migrations, file));
  stage("apply native PocketBase schema migrations");
  pb(binary, targetDir, migrations, hooks, "schema");
  stage("import program and execution history through PocketBase records");
  const importDir = join(temp, "import");
  mkdirSync(importDir, { mode: 0o700 });
  writeFileSync(
    join(importDir, migrationName),
    generatedMigration(payload, join(hooks, "program-model-v2-disposable-import.cjs")).replace(
      "Discard the disposable rehearsal copy instead.",
      "Restore the stopped pre-migration backup instead.",
    ),
    { flag: "wx", mode: 0o600 },
  );
  pb(binary, targetDir, importDir, hooks, "import");
  stage("verify complete persisted graph and retained evidence");
  const readback = verifyCandidateDraft(candidatePath, payload);
  const retained = inspectEvidenceParity(auditOptions);
  assert(retained.retentionEvidenceVerified, "Post-import retention verification failed.");
  const audit = inspectCandidateSemanticParity({
    ...auditOptions,
    reviewedHistoryHash: historyHash,
    reviewedRetentionHash: retained.reportHash,
  });
  assert(
    audit.candidateSemanticParityVerified &&
      audit.retentionEvidenceVerified &&
      audit.publishedExecutionCount === readback.publishedExecutionCount &&
      audit.legacyHistoryCount === readback.legacyHistoryCount,
    "Semantic parity failed.",
  );
  assert(fingerprint(sourcePath) === initialHash, "Backup source changed.");
  stage("retire only empty unreferenced observation collections");
  const retiredObservationCollections = retire(binary, targetDir, temp, hooks);
  stage("check integrity before activation");
  assertIntegrity(candidatePath);
  stage("activate V2 authority and install V1 write fences");
  {
    using db = new DatabaseSync(candidatePath);
    installAuthority(db, {
      programId,
      owner: payload.owner,
      semanticHash: audit.semanticParityHash,
      publicationFingerprint: readback.migrationPublicationFingerprint,
      publishedCount: audit.publishedExecutionCount,
      legacyCount: audit.legacyHistoryCount,
    });
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  }
  stage("verify committed authority");
  const authority = readAuthority(candidatePath, programId);
  assert(
    authority?.semantic_hash === audit.semanticParityHash &&
      authority.publication_fingerprint === readback.migrationPublicationFingerprint,
    "Authority readback failed.",
  );
  assertIntegrity(candidatePath);
  return {
    programId,
    schemaMigrationMode: plan.mode,
    sourceDatabaseHash: initialHash,
    semanticParityHash: audit.semanticParityHash,
    publishedExecutionCount: audit.publishedExecutionCount,
    legacyHistoryCount: audit.legacyHistoryCount,
    retiredObservationCollections,
    v2AuthorityPersisted: true,
    v1WritesFenced: true,
  };
}

function parse(args) {
  const values = {},
    flags = new Set();
  for (let i = 0; i < args.length; i++) {
    const k = args[i];
    if (["--apply", "--confirm-stopped-and-synced"].includes(k)) {
      assert(!flags.has(k), "Duplicate flag.");
      flags.add(k);
      continue;
    }
    assert(
      ["--data-dir", "--program", "--backup-dir", "--pocketbase"].includes(k) &&
        !Object.hasOwn(values, k) &&
        args[i + 1] &&
        !args[i + 1].startsWith("--"),
      "Invalid arguments.",
    );
    values[k] = args[++i];
  }
  assert(
    values["--data-dir"] &&
      /^[a-z0-9]{15}$/.test(values["--program"] ?? "") &&
      flags.has("--confirm-stopped-and-synced"),
    "A data directory, program ID and stopped/synced confirmation are required.",
  );
  const apply = flags.has("--apply");
  assert(
    apply === Boolean(values["--backup-dir"]),
    "--backup-dir is required with --apply and forbidden in dry run.",
  );
  return {
    dir: realpathSync(values["--data-dir"]),
    programId: values["--program"],
    binary: values["--pocketbase"] ? resolve(values["--pocketbase"]) : "pocketbase",
    backupDir: values["--backup-dir"],
    apply,
  };
}

let stageName = "arguments",
  temp,
  lock,
  apply = false,
  backupReady = false;
const stage = (name) => {
  stageName = name;
  process.stderr.write(name + "\n");
};
try {
  if (process.argv.includes("--help")) {
    process.stdout.write(
      "Usage: node scripts/pmv2-migrate-in-place.mjs --data-dir DIR --program ID --confirm-stopped-and-synced [--pocketbase /absolute/path] [--apply --backup-dir NEW_DIR]\nDefault: dry run on temporary copies; production never replaced. Stop PocketBase and all writers first.\n",
    );
  } else {
    const o = parse(process.argv.slice(2));
    apply = o.apply;
    stage("validate stopped production directory");
    checkStopped(o.dir);
    // This is only an operator-side mutex, not a PocketBase server lock.
    const lockPath = join(o.dir, ".pmv2-migration-lock");
    mkdirSync(lockPath, { mode: 0o700 });
    lock = lockPath;
    // A read-only SQLite connection can create WAL/SHM files. Never open
    // the live database during rehearsal or inspect the retained rollback copy.
    temp = mkdtempSync(join(tmpdir(), "paideuo-pmv2-"));
    stage("create isolated source copy");
    const source = join(temp, "source");
    copyData(o.dir, source);
    stage("validate source authority");
    const authority = readAuthority(dbPath(source), o.programId);
    if (authority) {
      throw new MigrationAssertion(
        "V2 authority already exists. Refusing to import again; check production runtime instead.",
      );
    }
    assertNoImport(dbPath(source), o.programId);
    let backup = null,
      target = o.dir;
    if (apply) {
      stage("create stopped backup");
      backup = newPath(o.backupDir);
      assert(
        !inDir(o.dir, backup) && !inDir(backup, o.dir) && !existsSync(backup),
        "Backup must be a new directory outside the live data directory.",
      );
      copyData(o.dir, backup);
      backupReady = true;
      assert(
        fingerprint(dbPath(source)) === fingerprint(dbPath(backup)),
        "Source changed since isolated copy.",
      );
    } else {
      stage("create rehearsal target");
      target = join(temp, "rehearsal");
      copyData(o.dir, target);
    }
    const report = migrate({
      sourceDir: source,
      targetDir: target,
      programId: o.programId,
      binary: o.binary,
      temp,
      stage,
    });
    process.stdout.write(
      JSON.stringify(
        {
          kind: "pmv2_in_place_migration",
          mode: apply ? "apply" : "dry_run",
          ...report,
          productionDatabaseModified: apply,
          productionDatabaseReplaced: false,
          backupDirectory: apply ? backup : null,
        },
        null,
        2,
      ) + "\n",
    );
  }
} catch (error) {
  // Only fixed diagnostic strings from native verification are expected; avoid
  // printing raw exceptions (SQLite errors may contain record data).
  process.stderr.write(
    "Migration stopped at " +
      stageName +
      ". " +
      (stageName === "arguments" ? "Check --help. " : "") +
      (apply && backupReady
        ? "KEEP POCKETBASE STOPPED. Restore the full stopped backup before retrying. "
        : "No production import was attempted. ") +
      "Private details suppressed.\n",
  );
  if (error instanceof MigrationAssertion || String(error?.message).startsWith("PocketBase "))
    process.stderr.write(error.message + "\n");
  process.exitCode = 1;
} finally {
  if (temp) rmSync(temp, { recursive: true, force: true });
  if (lock) rmSync(lock, { recursive: true, force: true });
}
