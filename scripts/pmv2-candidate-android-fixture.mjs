import { createHash } from "node:crypto";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import domain from "../services/backend/pb_hooks/program-model-v2-domain.cjs";
import { inspectV2PublishedPlan } from "../apps/web/src/features/programs/v2PublishedPlanModel.ts";
import { fingerprint } from "./pmv2-candidate-semantic-parity.mjs";
import { readBackend } from "./pmv2-candidate-runtime-parity.mjs";
import { inspectJsonCueParity, parseArgs as cueArgs } from "./pmv2-candidate-json-cue-parity.mjs";

const digest = (x) => createHash("sha256").update(x).digest("hex");
const hash = (x) => digest(domain.serialize(x));
const sha = (x) => typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
const assert = (ok, message) => {
  if (!ok) throw Error(message);
};
const within = (root, path) => {
  const rel = relative(root, path);
  return (
    rel === "" ||
    (!isAbsolute(rel) &&
      rel !== ".." &&
      !rel.startsWith(".." + (process.platform === "win32" ? "\\" : "/")))
  );
};

// The fixture contains private dated prescriptions. Keep it outside input
// storage and never overwrite an existing file (including symlink targets).
const privateOutput = (path, opts) => {
  const absolute = resolve(path);
  const target = join(realpathSync(dirname(absolute)), basename(absolute));
  for (const root of [opts.sourceStorage, opts.candidateStorage])
    assert(!within(realpathSync(root), target), "Private fixture must be outside input storage.");
  for (const path of [opts.sourcePath, opts.candidatePath, opts.ledgerPath])
    assert(realpathSync(path) !== target, "Private fixture must not overwrite an input.");
  return target;
};

export const buildAndroidFixture = ({ runtime, jsonCue, envelope }) => {
  assert(
    runtime.candidateRuntimeReadModelParityVerified &&
      jsonCue.candidateJsonCueParityVerified &&
      runtime.programId === jsonCue.programId &&
      runtime.runtimeParityHash === jsonCue.reviewedRuntimeParityHash &&
      runtime.migrationPublicationHash === jsonCue.migrationPublicationHash &&
      sha(runtime.runtimeParityHash) &&
      sha(jsonCue.jsonCueParityHash) &&
      sha(runtime.migrationPublicationHash),
    "Reviewed reports disagree.",
  );
  assert(
    hash(envelope) === runtime.backendEnvelopeHash,
    "Backend envelope changed after reviewed runtime audit.",
  );
  const projected = inspectV2PublishedPlan(envelope, runtime.programId);
  assert(
    hash(projected) === runtime.webProjectionHash,
    "Web projection changed after reviewed runtime audit.",
  );
  const expectedReview = projected.map((item) => ({
    executionId: item.executionId,
    members: item.members.map((m) => ({
      componentKey: m.componentKey,
      title: m.title,
      activity: m.activity,
      recoveryAssignment: m.recoveryAssignment,
    })),
  }));
  const components = projected.reduce(
    (count, item) =>
      count +
      item.members.reduce((n, m) => {
        assert(Array.isArray(m.prescriptionSnapshot.components), "Invalid component inventory.");
        return n + m.prescriptionSnapshot.components.length;
      }, 0),
    0,
  );
  assert(
    expectedReview.length === runtime.publishedExecutionCount &&
      components === runtime.projectedComponentCount &&
      expectedReview.every((item) => item.members.every((m) => m.activity === "workout")),
    "Runtime projection count or activity mismatch.",
  );
  return {
    schemaVersion: 1,
    kind: "pmv2_private_android_read_model_fixture",
    programId: runtime.programId,
    reviewedRuntimeParityHash: runtime.runtimeParityHash,
    reviewedJsonCueParityHash: jsonCue.jsonCueParityHash,
    migrationPublicationHash: runtime.migrationPublicationHash,
    backendEnvelopeHash: runtime.backendEnvelopeHash,
    webProjectionHash: runtime.webProjectionHash,
    expectedPublishedCount: runtime.publishedExecutionCount,
    expectedComponentCount: runtime.projectedComponentCount,
    excludedLegacyIdentityCount: runtime.excludedLegacyIdentityCount,
    expectedReview,
    envelope,
  };
};

export const exportAndroidFixture = (
  opts,
  { reviewedSemanticHash, reviewedRuntimeHash, reviewedJsonCueHash, outputPath },
  { onStage = () => {} } = {},
) => {
  assert(sha(reviewedJsonCueHash), "Reviewed JSON/cue hash required.");
  onStage("input_validation");
  const target = privateOutput(outputPath, opts);
  const before = [fingerprint(opts.sourcePath), fingerprint(opts.candidatePath)];
  let runtime;
  onStage("json_cue_audit");
  const cue = inspectJsonCueParity(opts, reviewedSemanticHash, reviewedRuntimeHash, {
    onRuntimeReport: (r) => {
      runtime = r;
    },
  });
  assert(
    cue.candidateJsonCueParityVerified && cue.jsonCueParityHash === reviewedJsonCueHash,
    "Reviewed JSON/cue parity mismatch.",
  );
  onStage("backend_envelope");
  const db = new DatabaseSync(opts.candidatePath, { readOnly: true });
  let fixture;
  try {
    const program = db.prepare("SELECT owner FROM paideuo_programs WHERE id=?").get(opts.programId);
    assert(program, "Missing candidate program.");
    fixture = buildAndroidFixture({
      runtime,
      jsonCue: cue,
      envelope: readBackend(db, opts.programId, program.owner),
    });
  } finally {
    db.close();
  }
  onStage("final_fingerprint");
  assert(
    JSON.stringify(before) ===
      JSON.stringify([fingerprint(opts.sourcePath), fingerprint(opts.candidatePath)]),
    "Fixture inputs changed.",
  );
  onStage("private_export");
  const bytes = domain.serialize(fixture) + "\n";
  writeFileSync(target, bytes, { flag: "wx", mode: 0o600 });
  return {
    schemaVersion: 1,
    kind: "pmv2_android_fixture_export",
    programId: fixture.programId,
    reviewedJsonCueParityHash: reviewedJsonCueHash,
    reviewedRuntimeParityHash: reviewedRuntimeHash,
    migrationPublicationHash: fixture.migrationPublicationHash,
    backendEnvelopeHash: fixture.backendEnvelopeHash,
    webProjectionHash: fixture.webProjectionHash,
    fixtureHash: digest(bytes),
    publishedExecutionCount: fixture.expectedPublishedCount,
    projectedComponentCount: fixture.expectedComponentCount,
    excludedLegacyIdentityCount: fixture.excludedLegacyIdentityCount,
    privateFixtureWritten: true,
    androidReadModelVerified: false,
    androidOfflineEvidenceVerified: false,
    importable: false,
    executionEnabled: false,
    completionEnabled: false,
    offlineSyncAuthority: "unverified",
    parityVerified: false,
    productionCutoverAllowed: false,
  };
};

export const parseArgs = (args) => {
  const prior = [],
    extra = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i],
      value = args[i + 1];
    if (key === "--json-cue-hash" || key === "--output") {
      assert(
        value && !value.startsWith("--") && !Object.hasOwn(extra, key),
        "Invalid private fixture arguments.",
      );
      extra[key] = value;
    } else prior.push(key, value);
  }
  assert(
    sha(extra["--json-cue-hash"]) && extra["--output"],
    "Reviewed JSON/cue hash and exclusive output required.",
  );
  return { ...cueArgs(prior), ...extra };
};
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let stage = "arguments";
  try {
    const o = parseArgs(process.argv.slice(2));
    stage = "shadow_file";
    const report = exportAndroidFixture(
      {
        sourcePath: o["--snapshot"],
        candidatePath: o["--candidate"],
        programId: o["--program"],
        shadow: JSON.parse(readFileSync(o["--shadow"], "utf8")),
        ledgerPath: o["--ledger"],
        sourceStorage: o["--source-attachments"],
        candidateStorage: o["--candidate-attachments"],
        reviewedHistoryHash: o["--history-hash"],
        reviewedRetentionHash: o["--retention-hash"],
      },
      {
        reviewedSemanticHash: o["--semantic-hash"],
        reviewedRuntimeHash: o["--runtime-hash"],
        reviewedJsonCueHash: o["--json-cue-hash"],
        outputPath: o["--output"],
      },
      {
        onStage: (value) => {
          stage = value;
        },
      },
    );
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } catch {
    process.stderr.write(
      "Android candidate fixture export failed at " + stage + ". Private details suppressed.\n",
    );
    process.exitCode = 1;
  }
}
