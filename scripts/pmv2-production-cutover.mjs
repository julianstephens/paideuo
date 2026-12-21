import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import domain from "../services/backend/pb_hooks/program-model-v2-domain.cjs";
import preparation from "../services/backend/pb_hooks/program-model-v2-legacy-publication-preparation.cjs";
import materialization from "../services/backend/pb_hooks/program-model-v2-legacy-execution-materialization.cjs";
import publication from "../services/backend/pb_hooks/program-model-v2-legacy-publication-seal.cjs";
import fence from "../services/backend/pb_hooks/program-model-v2-v1-guard.cjs";
import { inspectShadow } from "./pmv2-shadow.mjs";
import { buildIdentityLedger, persistIdentityLedger } from "./pmv2-shadow-reconcile.mjs";
import { buildCandidatePayload, rehearseCandidate } from "./pmv2-candidate-migrate.mjs";
import { buildLegacyIdentityClaims } from "./pmv2-legacy-identity-claims.mjs";
import { buildPublicationReconciliation } from "./pmv2-publication-plan.mjs";
import { fingerprint, inspectCandidateSemanticParity } from "./pmv2-candidate-semantic-parity.mjs";
import { retireObservations } from "./pmv2-retire-observations.mjs";

const assert = (ok, message) => {
  if (!ok) throw Error(message);
};
const hash = (x) => createHash("sha256").update(domain.serialize(x)).digest("hex");
const authorityTable = "paideuo_v2_cutover_authority";

// Called only on the exclusively created output of the stopped-copy
// conversion. One SQLite transaction adds the authority and all DB fences.
export const installAuthority = (
  db,
  { programId, owner, semanticHash, publicationFingerprint, publishedCount, legacyCount },
) => {
  assert(
    /^[a-z0-9]{15}$/.test(programId) &&
      /^[a-z0-9]{15}$/.test(owner) &&
      [semanticHash, publicationFingerprint].every((x) => /^[a-f0-9]{64}$/.test(x)) &&
      Number.isSafeInteger(publishedCount) &&
      publishedCount > 0 &&
      Number.isSafeInteger(legacyCount) &&
      legacyCount > 0,
    "Invalid cutover authority evidence.",
  );
  db.exec("BEGIN IMMEDIATE");
  try {
    assert(
      db.prepare("SELECT count(*) AS n FROM " + authorityTable).get().n === 0,
      "This single-program cutover does not support existing authority records.",
    );
    assert(
      db.prepare("SELECT owner FROM paideuo_programs WHERE id=?").get(programId)?.owner === owner,
      "Program owner changed.",
    );
    const count = (table) =>
      db
        .prepare("SELECT count(*) AS n FROM " + table + " WHERE program=? AND owner=?")
        .get(programId, owner).n;
    assert(
      count("paideuo_v2_published_executions") === publishedCount &&
        count("paideuo_v2_legacy_history") === legacyCount &&
        count("paideuo_v2_legacy_execution_identities") === publishedCount + legacyCount &&
        count("paideuo_v2_execution_results") === 0,
      "Candidate partition or result inventory changed.",
    );
    const receipts = db
      .prepare(
        "SELECT after_state FROM paideuo_v2_revisions WHERE program=? AND owner=? AND kind='publish'",
      )
      .all(programId, owner);
    const after = receipts.length === 1 ? JSON.parse(receipts[0].after_state) : null;
    assert(
      after?.migrationPublication &&
        after.publicationResult?.publicationFingerprint === publicationFingerprint,
      "Candidate publication receipt changed.",
    );
    for (const sql of fence.triggerStatements()) db.exec(sql);
    for (const action of ["UPDATE", "DELETE"])
      db.exec(
        "CREATE TRIGGER pmv2_authority_" +
          action.toLowerCase() +
          " BEFORE " +
          action +
          " ON " +
          authorityTable +
          " BEGIN SELECT RAISE(ABORT, 'Restore pre-cutover backup'); END",
      );
    db.prepare(
      "INSERT INTO " +
        authorityTable +
        " (id,owner,program,publication_fingerprint,semantic_hash,published_count,legacy_count,activated_at) VALUES (?,?,?,?,?,?,?,?)",
    ).run(
      randomBytes(8).toString("hex").slice(0, 15),
      owner,
      programId,
      publicationFingerprint,
      semanticHash,
      publishedCount,
      legacyCount,
      new Date().toISOString(),
    );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
};

export const prepareCutover = (
  { sourcePath, candidatePath, programId, sourceStorage, candidateStorage, outputDir },
  { onStage = () => {} } = {},
) => {
  onStage("stopped input validation");
  assert(
    realpathSync(sourcePath) !== realpathSync(candidatePath),
    "Independent stopped database copies required.",
  );
  const originalHash = fingerprint(sourcePath);
  assert(
    fingerprint(candidatePath) === originalHash,
    "Copies are not byte-identical; take fresh stopped copies.",
  );
  const temp = mkdtempSync(join(tmpdir(), "pmv2-cutover-"));
  try {
    // Derive the shadow and ledger afresh; never use the weeks-old rehearsal
    // snapshot or ask the operator to copy four dependent hashes by hand.
    onStage("derive migration plan");
    const work = join(temp, "source.db"),
      ledgerPath = join(temp, "ledger.db");
    copyFileSync(sourcePath, work);
    const fresh = inspectShadow(work, programId);
    const shadow = fresh;
    const ledger = persistIdentityLedger(ledgerPath, buildIdentityLedger(fresh, shadow));
    const payload = buildCandidatePayload(fresh, ledger);
    payload.identityClaims = buildLegacyIdentityClaims(work, payload);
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
    const seal = publication.publicationRecords(payload, schedule, status, hash).report
      .migrationPublicationHash;
    const options = {
      sourcePath,
      candidatePath,
      programId,
      shadow,
      ledgerPath,
      sourceStorage,
      candidateStorage,
      outputDir,
      adoptIdentities: true,
      preparePublication: payload.publicationPlanHash,
      materializeExecutions: payload.materializationPreparationHash,
      sealPublication: payload.publicationMaterializationHash,
      integrateHistory: seal,
    };
    onStage("convert stopped copy");
    const converted = rehearseCandidate(options);
    const outputPath = join(outputDir, "data.db");
    onStage("verify candidate semantics");
    const audit = inspectCandidateSemanticParity({
      ...options,
      candidatePath: outputPath,
      candidateStorage: join(outputDir, "storage"),
      reviewedHistoryHash: converted.legacyHistoryHash,
      reviewedRetentionHash: converted.retentionReportHash,
    });
    assert(
      audit.candidateSemanticParityVerified &&
        audit.retentionEvidenceVerified &&
        audit.publishedExecutionCount === converted.publishedExecutionCount &&
        audit.legacyHistoryCount === converted.legacyHistoryCount,
      "Candidate semantic parity did not pass.",
    );
    assert(
      fingerprint(sourcePath) === originalHash && fingerprint(candidatePath) === originalHash,
      "Input database changed; discard output.",
    );
    onStage("retire empty observation collections");
    const retiredObservationCollections = retireObservations(outputDir, temp);
    onStage("install persisted authority and V1 fences");
    const db = new DatabaseSync(outputPath);
    try {
      installAuthority(db, {
        programId,
        owner: payload.owner,
        semanticHash: audit.semanticParityHash,
        publicationFingerprint: converted.migrationPublicationFingerprint,
        publishedCount: audit.publishedExecutionCount,
        legacyCount: audit.legacyHistoryCount,
      });
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } finally {
      db.close();
    }
    return {
      kind: "pmv2_cutover_candidate",
      programId,
      ownerId: payload.owner,
      sourceDatabaseHash: originalHash,
      candidateDatabaseHash: fingerprint(outputPath),
      semanticParityHash: audit.semanticParityHash,
      publishedExecutionCount: audit.publishedExecutionCount,
      legacyHistoryCount: audit.legacyHistoryCount,
      retiredObservationCollections,
      v2AuthorityPersisted: true,
      v1WritesFenced: true,
      productionDeployed: false,
    };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
};

export const parseArgs = (args) => {
  const keys = [
    "--snapshot",
    "--candidate",
    "--program",
    "--source-attachments",
    "--candidate-attachments",
    "--output-dir",
  ];
  const o = {};
  for (let i = 0; i < args.length;) {
    const k = args[i++];
    assert(!Object.hasOwn(o, k), "Duplicate option.");
    if (k === "--confirm-stopped-and-synced") {
      o[k] = true;
      continue;
    }
    assert(keys.includes(k) && args[i] && !args[i].startsWith("--"), "Invalid options.");
    o[k] = args[i++];
  }
  assert(
    keys.every((k) => o[k]) && o["--confirm-stopped-and-synced"],
    "Both stopped copies, storage roots, exact program, new output and --confirm-stopped-and-synced are required.",
  );
  return {
    sourcePath: o["--snapshot"],
    candidatePath: o["--candidate"],
    programId: o["--program"],
    sourceStorage: o["--source-attachments"],
    candidateStorage: o["--candidate-attachments"],
    outputDir: o["--output-dir"],
  };
};
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let stage = "arguments";
  try {
    process.stdout.write(
      JSON.stringify(
        prepareCutover(parseArgs(process.argv.slice(2)), {
          onStage: (value) => {
            stage = value;
          },
        }),
        null,
        2,
      ) + "\n",
    );
  } catch {
    process.stderr.write(
      "Cutover candidate failed at " +
        stage +
        ". Do not deploy any output. Private details suppressed.\n",
    );
    process.exitCode = 1;
  }
}
