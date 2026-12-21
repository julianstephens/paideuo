import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, realpathSync, lstatSync } from "node:fs";
import { dirname, basename, join, relative, resolve, isAbsolute, sep } from "node:path";
import { pathToFileURL } from "node:url";
import domain from "../services/backend/pb_hooks/program-model-v2-domain.cjs";
import { inspectShadow } from "./pmv2-shadow.mjs";
import { buildIdentityLedger, verifyIdentityLedger } from "./pmv2-shadow-reconcile.mjs";
import {
  buildCandidatePayload,
  verifyCandidateDraft,
  assertCandidateAdditions,
} from "./pmv2-candidate-migrate.mjs";
import { buildLegacyIdentityClaims } from "./pmv2-legacy-identity-claims.mjs";
import { inspectEvidenceParity } from "./pmv2-evidence-parity.mjs";

import { buildPublicationReconciliation } from "./pmv2-publication-plan.mjs";
export { buildPublicationReconciliation } from "./pmv2-publication-plan.mjs";

const { serialize } = domain;
const assert = (ok, message) => {
  if (!ok) throw Error(message);
};
const hash = (x) => createHash("sha256").update(serialize(x)).digest("hex");
const disabled = {
  importable: false,
  executionEnabled: false,
  completionEnabled: false,
  offlineSyncAuthority: "unverified",
  parityVerified: false,
  productionCutoverAllowed: false,
};
const countBy = (values, key) =>
  Object.fromEntries(
    [
      ...values.reduce((m, v) => {
        const k = key(v);
        m.set(k, (m.get(k) ?? 0) + 1);
        return m;
      }, new Map()),
    ].sort(([a], [b]) => a.localeCompare(b)),
  );

export const reconcileCandidatePublication = (opts) => {
  assert(
    opts.sourceStorage && opts.candidateStorage,
    "Both independent storage copies are mandatory.",
  );
  for (const path of [opts.sourcePath, opts.candidatePath]) {
    const stat = lstatSync(path);
    assert(
      stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1,
      "Database must be an independent copied regular file.",
    );
  }
  const retained = inspectEvidenceParity(opts);
  assert(retained.retentionEvidenceVerified, "Candidate retention evidence failed.");
  const fresh = inspectShadow(opts.sourcePath, opts.programId);
  const ledger = verifyIdentityLedger(opts.ledgerPath, buildIdentityLedger(fresh, opts.shadow));
  const payload = buildCandidatePayload(fresh, ledger);
  payload.identityClaims = buildLegacyIdentityClaims(opts.sourcePath, payload);
  const readback = verifyCandidateDraft(opts.candidatePath, payload);
  assert(
    readback.identityClaimsPersisted && readback.legacyEvidenceLinkReadbackVerified,
    "Adopted identity rehearsal required.",
  );
  assertCandidateAdditions(retained, readback);
  const plan = buildPublicationReconciliation(fresh, payload);
  assert(
    inspectEvidenceParity(opts).reportHash === retained.reportHash,
    "Candidate or source changed during reconciliation.",
  );
  const report = {
    schemaVersion: 1,
    kind: "pmv2_legacy_publication_reconciliation",
    programId: opts.programId,
    ledgerHash: ledger.ledgerHash,
    identityClaimHash: plan.identityClaimHash,
    retentionReportHash: retained.reportHash,
    identityClaimCount: plan.rows.length,
    legacyEvidenceLinkCount: readback.legacyEvidenceLinkCount,
    retentionEvidenceVerified: true,
    identityReadbackVerified: true,
    dispositions: countBy(plan.rows, (r) => r.disposition),
    unmatchedProjectedContributionCount: plan.unmatched.length,
    hypotheticalCandidateCount: plan.candidates.length,
    unresolvedLegacyComponentInventoryCount: plan.rows.filter((r) => !r.componentInventoryVerified)
      .length,
    projectionDiagnostics: plan.projectionDiagnostics,
    preflightDiagnostics: plan.preflightDiagnostics,
    reconciliationPlanHash: hash(plan),
    publicationReady: false,
    ...disabled,
  };
  return { report, plan };
};

const inside = (parent, path) => {
  const r = relative(parent, path);
  return r === "" || (!r.startsWith(".." + sep) && r !== ".." && !isAbsolute(r));
};
export const writePrivatePlan = (path, plan, storageRoots) => {
  const dest = join(realpathSync(dirname(resolve(path))), basename(resolve(path)));
  for (const root of storageRoots)
    assert(!inside(realpathSync(root), dest), "Plan cannot be written inside input storage.");
  writeFileSync(dest, JSON.stringify(plan, null, 2) + "\n", { flag: "wx", mode: 0o600 });
};
export const parseArgs = (args) => {
  const required = [
    "--snapshot",
    "--candidate",
    "--program",
    "--shadow",
    "--ledger",
    "--source-attachments",
    "--candidate-attachments",
  ];
  const o = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    assert(
      [...required, "--write-plan"].includes(key) &&
        args[i + 1] &&
        !args[i + 1].startsWith("--") &&
        !Object.hasOwn(o, key),
      "Invalid publication reconciliation arguments.",
    );
    o[key] = args[i + 1];
  }
  assert(
    required.every((k) => Object.hasOwn(o, k)),
    "All source, adopted candidate, ledger and storage arguments are required.",
  );
  return o;
};
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const o = parseArgs(process.argv.slice(2));
    const { report, plan } = reconcileCandidatePublication({
      sourcePath: o["--snapshot"],
      candidatePath: o["--candidate"],
      programId: o["--program"],
      shadow: JSON.parse(readFileSync(o["--shadow"], "utf8")),
      ledgerPath: o["--ledger"],
      sourceStorage: o["--source-attachments"],
      candidateStorage: o["--candidate-attachments"],
    });
    if (o["--write-plan"])
      writePrivatePlan(o["--write-plan"], plan, [
        o["--source-attachments"],
        o["--candidate-attachments"],
      ]);
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } catch (error) {
    process.stderr.write(String(error.message) + "\n");
    process.exitCode = 1;
  }
}
