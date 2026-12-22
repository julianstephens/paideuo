import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import domain from "../services/backend/pb_hooks/program-model-v2-domain.cjs";
import completeness from "../services/backend/pb_hooks/measurement-completeness.cjs";
import aerobic from "../services/backend/pb_hooks/aerobic-measurements.cjs";
import {
  evaluateMeasurementCompleteness,
  missingRequiredMeasurements,
  measurementKey as webKey,
} from "../apps/web/src/features/overview/measurementCompleteness.ts";
import { fingerprint } from "./pmv2-candidate-semantic-parity.mjs";
import {
  inspectRuntimeConsumerParity,
  parseArgs as runtimeArgs,
} from "./pmv2-candidate-runtime-parity.mjs";

const hash = (x) => createHash("sha256").update(domain.serialize(x)).digest("hex");
const equal = (a, b) => domain.serialize(a) === domain.serialize(b);
const assert = (ok, message) => {
  if (!ok) throw Error(message);
};
const sha = (x) => typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
const quote = (x) => '"' + x.replaceAll('"', '""') + '"';
const increment = (counts, key) => (counts[key] = (counts[key] ?? 0) + 1);
const object = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const hooks = resolve(dirname(fileURLToPath(import.meta.url)), "../services/backend/pb_hooks");

// Inventory declared JSON columns without lossy JS number normalization or
// assuming the semantics of arbitrary third-party/import/operation payloads.
export const inspectDeclaredJson = (db) => {
  const totals = {
    fields: 0,
    cells: 0,
    absent: 0,
    nullValues: 0,
    objects: 0,
    arrays: 0,
    scalars: 0,
    invalidCells: 0,
    duplicateKeyCells: 0,
    unsafeNumericCells: 0,
  };
  const byField = {},
    fingerprints = [];
  const valid = db.prepare("SELECT json_valid(?) AS valid");
  const tree = db.prepare("SELECT key,parent,type,atom FROM json_tree(?)");
  tree.setReadBigInts(true);
  const declarations = db.prepare("SELECT name,fields FROM _collections ORDER BY name").all();
  for (const declaration of declarations) {
    if (!declaration.name.startsWith("paideuo_") || declaration.name.startsWith("paideuo_v2_"))
      continue;
    const fields = JSON.parse(declaration.fields).filter((f) => f.type === "json");
    for (const field of fields) {
      totals.fields++;
      const counts = (byField[declaration.name + "." + field.name] = {
        cells: 0,
        absent: 0,
        nullValues: 0,
        objects: 0,
        arrays: 0,
        scalars: 0,
        invalidCells: 0,
        duplicateKeyCells: 0,
        unsafeNumericCells: 0,
      });
      const bump = (k) => {
        totals[k]++;
        counts[k]++;
      };
      const query = db.prepare(
        "SELECT id," +
          quote(field.name) +
          " AS value FROM " +
          quote(declaration.name) +
          " ORDER BY id COLLATE BINARY",
      );
      query.setReadBigInts(true);
      for (const { id, value } of query.iterate()) {
        bump("cells");
        const type = value === null ? "null" : value instanceof Uint8Array ? "blob" : typeof value;
        const raw =
          type === "blob"
            ? Buffer.from(value).toString("hex")
            : value === null
              ? null
              : String(value);
        fingerprints.push([declaration.name, field.name, id, type, hash(raw)]);
        if (value === null || value === "") {
          bump("absent");
          continue;
        }
        let json;
        try {
          json =
            type === "blob"
              ? new TextDecoder("utf-8", { fatal: true }).decode(value)
              : ["string", "bigint", "number"].includes(type)
                ? String(value)
                : null;
        } catch {
          bump("invalidCells");
          continue;
        }
        if (json === null || !valid.get(json).valid) {
          bump("invalidCells");
          continue;
        }
        const nodes = tree.all(json),
          root = nodes[0];
        if (root.type === "null") bump("nullValues");
        else if (root.type === "object") bump("objects");
        else if (root.type === "array") bump("arrays");
        else bump("scalars");
        const seen = new Set();
        let duplicate = false,
          unsafe = false;
        for (const node of nodes) {
          if (typeof node.key === "string") {
            const key = JSON.stringify([String(node.parent), node.key]);
            if (seen.has(key)) duplicate = true;
            seen.add(key);
          }
          if (
            typeof node.atom === "bigint" &&
            (node.atom > BigInt(Number.MAX_SAFE_INTEGER) ||
              node.atom < BigInt(Number.MIN_SAFE_INTEGER))
          )
            unsafe = true;
          if (
            typeof node.atom === "number" &&
            (!Number.isFinite(node.atom) ||
              (Number.isInteger(node.atom) && !Number.isSafeInteger(node.atom)))
          )
            unsafe = true;
        }
        if (duplicate) bump("duplicateKeyCells");
        if (unsafe) bump("unsafeNumericCells");
      }
    }
  }
  return { totals, byField, jsonInventoryHash: hash(fingerprints) };
};

// Load the original V1 PocketBase record presenters in the same CJS
// manner as their existing Node tests. Only the read-only presenters run.
const compile = (name, replacements = {}) => {
  const filename = join(hooks, name),
    mod = new Module(filename);
  mod.filename = filename;
  mod.paths = Module._nodeModulePaths(hooks);
  const native = mod.require.bind(mod);
  mod.require = (id) => replacements[id] ?? native(id);
  mod._compile(readFileSync(filename, "utf8"), filename);
  return mod.exports;
};
const record = (row) => ({
  getString: (key) => {
    const value = row[key];
    return value == null
      ? ""
      : value instanceof Uint8Array
        ? new TextDecoder("utf-8", { fatal: true }).decode(value)
        : String(value);
  },
});
const sortKeys = (values) => [...values].sort();
const refs = (values) => sortKeys(values.map((value) => webKey(value.measurement)));
const knownRequirements = new Set(["duration", "rpe"]);
const componentRequirements = new Set([
  "duration",
  "sets",
  "reps",
  "load",
  "rpe",
  "aerobicWatts",
  "aerobicTalk",
]);

export const evaluateCueEvidence = ({ prescription, status, completion, componentResults }) => {
  const diagnostics = {};
  const issue = (code) => increment(diagnostics, code);
  const totals = {
    samplingComponents: 0,
    completedSessions: status === "completed" ? 1 : 0,
    aerobicLogs: 0,
    aerobicSamples: 0,
    componentObservations: 0,
    strengthSets: 0,
    unavailableReferences: 0,
    reachedCues: 0,
    recordedCues: 0,
    missingCues: 0,
    unavailableCues: 0,
    indeterminateComponents: 0,
    unknownRequiredMeasurements: 0,
  };
  const components = prescription.components;
  assert(Array.isArray(components), "Invalid dated components.");
  for (const field of prescription.requiredMeasurements ?? [])
    if (!knownRequirements.has(field)) totals.unknownRequiredMeasurements++;
  for (const component of components) {
    for (const field of component.targets?.requiredMeasurements ?? [])
      if (!componentRequirements.has(field)) totals.unknownRequiredMeasurements++;
    if (component.samplingProtocol != null) {
      totals.samplingComponents++;
      if (!aerobic.protocol(component.samplingProtocol, () => null))
        issue("invalid_sampling_protocol");
    }
  }
  for (const result of componentResults) {
    if (result.observation != null) totals.componentObservations++;
    totals.strengthSets += result.strengthSets?.length ?? 0;
  }
  const logs = completion?.aerobicMeasurements ?? [];
  assert(Array.isArray(logs), "Invalid aerobic logs.");
  totals.aerobicLogs = logs.length;
  for (const log of logs) {
    assert(object(log) && Array.isArray(log.samples), "Invalid aerobic log.");
    totals.aerobicSamples += log.samples.length;
  }
  // The V1 write validator permits existing cycling slots that no longer
  // match an edited prescription. Treat persisted logs as their own prior
  // evidence; do not rewrite or normalize any stored sample.
  if (logs.length)
    try {
      aerobic.parseLogs(logs, components, logs);
    } catch {
      issue("unresolved_aerobic_log_contract");
    }
  const backend = completeness.evaluateCompleteness({
    prescription,
    status,
    completion,
    componentResults,
  });
  const session = { prescription, status, completion, componentResults };
  const web = evaluateMeasurementCompleteness(session);
  const backendMissing = backend.outcomes.filter((o) => o.state === "missing");
  const backendUnrecorded = backend.outcomes.filter((o) => o.state !== "recorded");
  if (
    backend.state !== web.state ||
    !equal(refs(backendMissing), refs(web.missing)) ||
    !equal(refs(backendUnrecorded), refs(missingRequiredMeasurements(session, true))) ||
    !equal(
      sortKeys(backend.indeterminate.map((i) => i.componentKey)),
      sortKeys(web.indeterminate.map((i) => i.componentKey)),
    )
  )
    issue("backend_web_measurement_disagreement");
  const eligible = new Set(backend.outcomes.map((o) => completeness.measurementKey(o.measurement)));
  const seen = new Set();
  for (const entry of completion?.unavailableMeasurements ?? []) {
    totals.unavailableReferences++;
    const key = entry.measurement && completeness.measurementKey(entry.measurement);
    if (
      !key ||
      !eligible.has(key) ||
      seen.has(key) ||
      typeof entry.reason !== "string" ||
      !entry.reason.trim()
    )
      issue("unresolved_unavailable_measurement");
    seen.add(key);
  }
  for (const outcome of backend.outcomes.filter((x) => x.measurement.scope === "cue")) {
    totals.reachedCues++;
    increment(totals, outcome.state + "Cues");
  }
  totals.indeterminateComponents = backend.indeterminate.length;
  return {
    totals,
    diagnostics,
    outcomeHash: hash({ backend, web, logs, componentResults, completion }),
  };
};

export const inspectCueInventory = (db, programId, { archived = false } = {}) => {
  const prior = globalThis.__hooks;
  try {
    globalThis.__hooks = hooks;
    const { completionData, statusFor } = compile("calendar-sessions.js", {
      [join(hooks, "workout-timing.cjs")]: compile("workout-timing.cjs"),
    });
    const { resultData } = compile("component-results.js");
    // statusFor uses the original V1 rest classification.
    const sessions = db
      .prepare(
        "SELECT s.* FROM paideuo_scheduled_sessions s JOIN paideuo_program_schedules sc ON s.schedule=sc.id WHERE sc.program=? ORDER BY s.id",
      )
      .all(programId);
    const completions = db.prepare(
      "SELECT * FROM paideuo_session_completions WHERE session=? ORDER BY id",
    );
    const results = db.prepare(
      "SELECT * FROM paideuo_workout_component_results WHERE session=? ORDER BY planned_position,id",
    );
    const archive = archived
      ? db.prepare(
          "SELECT payload FROM paideuo_v2_legacy_occurrence_evidence WHERE program=? AND legacy_session_id=?",
        )
      : null;
    const totals = { sessions: sessions.length },
      diagnostics = {},
      entries = [];
    for (const row of sessions) {
      const snapshot = archive
        ? JSON.parse(archive.get(programId, row.id).payload).source.row.prescription_snapshot
        : row.prescription_snapshot;
      const prescription = JSON.parse(snapshot);
      assert(
        equal(prescription, JSON.parse(row.prescription_snapshot)),
        "Archived cue prescription differs.",
      );
      const status = statusFor(record(row));
      const completionRows = completions.all(row.id);
      assert(completionRows.length <= 1, "Duplicate completion evidence.");
      const completion = completionData(completionRows[0] ? record(completionRows[0]) : null);
      const componentResults = results.all(row.id).map((r) => resultData(record(r)));
      const evidence = evaluateCueEvidence({ prescription, status, completion, componentResults });
      for (const [key, count] of Object.entries(evidence.totals))
        totals[key] = (totals[key] ?? 0) + count;
      for (const [key, count] of Object.entries(evidence.diagnostics))
        diagnostics[key] = (diagnostics[key] ?? 0) + count;
      entries.push([row.id, evidence.outcomeHash]);
    }
    return { totals, diagnostics, cueEvidenceHash: hash(entries) };
  } finally {
    globalThis.__hooks = prior;
  }
};

export const inspectJsonCueParity = (
  opts,
  reviewedSemanticHash,
  reviewedRuntimeHash,
  { onStage = () => {}, onRuntimeReport = () => {} } = {},
) => {
  assert(sha(reviewedRuntimeHash), "Reviewed runtime hash required.");
  const before = [fingerprint(opts.sourcePath), fingerprint(opts.candidatePath)];
  onStage("runtime_audit");
  const runtime = inspectRuntimeConsumerParity(opts, reviewedSemanticHash);
  assert(
    runtime.candidateRuntimeReadModelParityVerified &&
      runtime.runtimeParityHash === reviewedRuntimeHash,
    "Reviewed runtime parity mismatch.",
  );
  onRuntimeReport(runtime);
  let source, candidate, json, cues;
  try {
    source = new DatabaseSync(opts.sourcePath, { readOnly: true });
    candidate = new DatabaseSync(opts.candidatePath, { readOnly: true });
    onStage("declared_json");
    json = inspectDeclaredJson(source);
    assert(equal(json, inspectDeclaredJson(candidate)), "Declared JSON preservation mismatch.");
    onStage("cue_evidence");
    cues = inspectCueInventory(source, opts.programId);
    assert(
      equal(cues, inspectCueInventory(candidate, opts.programId, { archived: true })),
      "Archived cue evidence mismatch.",
    );
    assert(
      cues.totals.sessions ===
        runtime.publishedExecutionCount + runtime.excludedLegacyIdentityCount,
      "Cue session count mismatch.",
    );
  } finally {
    candidate?.close();
    source?.close();
  }
  onStage("final_fingerprint");
  assert(
    equal(before, [fingerprint(opts.sourcePath), fingerprint(opts.candidatePath)]),
    "JSON/cue audit inputs changed.",
  );
  const interpretedFields = new Set([
    "prescription_snapshot",
    "timing",
    "aerobic_measurements",
    "unavailable_measurements",
    "actual_load",
    "observation",
    "strength_sets",
  ]);
  const unsafeInterpreted = Object.entries(json.byField).some(
    ([field, counts]) =>
      interpretedFields.has(field.split(".").at(-1)) && counts.unsafeNumericCells > 0,
  );
  const blockers = [
    ...(unsafeInterpreted ? ["unsafe_numeric_semantic_payload"] : []),
    ...(json.totals.invalidCells ? ["invalid_declared_json"] : []),
    ...(json.totals.duplicateKeyCells ? ["ambiguous_declared_json_keys"] : []),
    ...Object.keys(cues.diagnostics).sort(),
  ];
  const body = {
    schemaVersion: 1,
    kind: "pmv2_disposable_candidate_json_cue_parity",
    programId: opts.programId,
    reviewedSemanticParityHash: reviewedSemanticHash,
    reviewedRuntimeParityHash: reviewedRuntimeHash,
    migrationPublicationHash: runtime.migrationPublicationHash,
    declaredJson: json,
    knownCueEvidence: cues,
    declaredJsonPreservationVerified: true,
    knownCueParityVerified: Object.keys(cues.diagnostics).length === 0,
    candidateJsonCueParityVerified: blockers.length === 0,
    blockers,
    // Opaque JSON is retained byte-for-byte; no general-purpose interpreter
    // or semantic authority for unknown payloads is implied.
    arbitraryJsonSemanticsVerified: false,
    remainingGates: [
      "opaque_json_semantics_not_interpreted",
      "android_runtime_consumer_not_verified",
      "android_offline_evidence_not_verified",
      "cutover_and_rollback_not_rehearsed",
    ],
    importable: false,
    executionEnabled: false,
    completionEnabled: false,
    offlineSyncAuthority: "unverified",
    parityVerified: false,
    productionCutoverAllowed: false,
  };
  return { ...body, jsonCueParityHash: hash(body) };
};

export const parseArgs = (args) => {
  const runtime = [],
    values = [];
  for (let i = 0; i < args.length; i += 2) {
    if (args[i] === "--runtime-hash") values.push(args[i + 1]);
    else runtime.push(args[i], args[i + 1]);
  }
  assert(
    values.length === 1 && sha(values[0]),
    "Exactly one reviewed runtime parity hash required.",
  );
  return { ...runtimeArgs(runtime), "--runtime-hash": values[0] };
};
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let stage = "arguments";
  try {
    const o = parseArgs(process.argv.slice(2));
    stage = "shadow_file";
    const report = inspectJsonCueParity(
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
      o["--semantic-hash"],
      o["--runtime-hash"],
      {
        onStage: (value) => {
          stage = value;
        },
      },
    );
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    if (!report.candidateJsonCueParityVerified) process.exitCode = 2;
  } catch {
    process.stderr.write(
      "Candidate JSON/cue parity audit failed at " + stage + ". Private details suppressed.\n",
    );
    process.exitCode = 1;
  }
}
