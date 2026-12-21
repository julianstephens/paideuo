import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  mkdtempSync,
  rmSync,
  copyFileSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  cpSync,
  existsSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { id, fixture } from "./pmv2-shadow-test-fixture.mjs";
import { inspectShadow } from "./pmv2-shadow.mjs";
import { buildIdentityLedger, persistIdentityLedger } from "./pmv2-shadow-reconcile.mjs";
import { inspectEvidenceParity, parseArgs } from "./pmv2-evidence-parity.mjs";

const setup = (fn) => {
  const dir = mkdtempSync(join(tmpdir(), "pmv2-evidence-"));
  const sourcePath = join(dir, "source.db"),
    candidatePath = join(dir, "candidate.db"),
    ledgerPath = join(dir, "ledger.db"),
    sourceStorage = join(dir, "source-storage"),
    candidateStorage = join(dir, "candidate-storage");
  const data = fixture(),
    db = new DatabaseSync(sourcePath);
  try {
    db.exec("CREATE TABLE _collections (id TEXT PRIMARY KEY,name TEXT,fields TEXT)");
    const collection = (table, fields = []) =>
      db
        .prepare("INSERT INTO _collections VALUES (?,?,?)")
        .run("collection_" + table, table, JSON.stringify(fields));
    const relation = (name, table) => ({
      name,
      type: "relation",
      collectionId: "collection_" + table,
      maxSelect: 1,
      required: true,
    });
    const tables = {
      paideuo_users: { rows: [{ id: id(2), name: "Owner" }] },
      paideuo_programs: {
        rows: [data.program, { ...data.program, id: id(30), name: "Pre-GPP" }],
        fields: [relation("owner", "paideuo_users")],
      },
      paideuo_program_schedules: {
        rows: [data.schedule, { ...data.schedule, id: id(31), program: id(30) }],
        fields: [relation("program", "paideuo_programs")],
      },
      paideuo_blocks: { rows: data.blocks, fields: [relation("program", "paideuo_programs")] },
      paideuo_program_weeks: { rows: data.weeks, fields: [relation("block", "paideuo_blocks")] },
      paideuo_session_slots: { rows: data.slots, fields: [relation("block", "paideuo_blocks")] },
      paideuo_session_prescriptions: {
        rows: data.prescriptions,
        fields: [
          relation("program_week", "paideuo_program_weeks"),
          relation("slot", "paideuo_session_slots"),
        ],
      },
      paideuo_training_components: {
        rows: data.components,
        fields: [relation("prescription", "paideuo_session_prescriptions")],
      },
      paideuo_scheduled_sessions: {
        rows: [...data.sessions, { ...data.sessions[0], id: id(32), schedule: id(31) }],
        fields: [relation("schedule", "paideuo_program_schedules")],
      },
      paideuo_workout_completions: {
        rows: [
          { id: id(33), session: id(11), data: '{"actualDurationMin":68}' },
          { id: id(34), session: id(32), data: '{"actualDurationMin":73}' },
        ],
        fields: [relation("session", "paideuo_scheduled_sessions")],
      },
      paideuo_set_results: {
        rows: [{ id: id(35), session: id(32), load: 75, reps: 5 }],
        fields: [relation("session", "paideuo_scheduled_sessions")],
      },
      paideuo_google_health_recordings: {
        rows: [
          {
            id: id(36),
            session: id(11),
            source_file: "hr.json",
            raw: Buffer.from([1, 2, 3]),
            sequence: 9007199254740993n,
          },
        ],
        fields: [
          relation("session", "paideuo_scheduled_sessions"),
          { name: "source_file", type: "file" },
        ],
      },
      paideuo_nutrition_consumed: {
        rows: [
          { id: id(37), owner: id(2), data: JSON.stringify({ programId: id(1), kcal: 100 }) },
          { id: id(38), owner: id(2), data: '{"kcal":200}' },
        ],
        fields: [relation("owner", "paideuo_users")],
      },
      paideuo_v2_revisions: {
        rows: [{ id: id(39), program: id(1), payload: "existing receipt" }],
        fields: [relation("program", "paideuo_programs")],
      },
    };
    for (const [table, { rows, fields }] of Object.entries(tables)) {
      const keys = Object.keys(rows[0]);
      db.exec(
        `CREATE TABLE ${table} (${keys.map((k) => (k === "id" ? "id TEXT PRIMARY KEY" : k)).join(",")})`,
      );
      const insert = db.prepare(`INSERT INTO ${table} VALUES (${keys.map(() => "?").join(",")})`);
      for (const row of rows) insert.run(...keys.map((k) => row[k]));
      collection(table, fields);
    }
    db.close();
    const shadow = inspectShadow(sourcePath, data.program.id);
    persistIdentityLedger(ledgerPath, buildIdentityLedger(shadow, shadow));
    copyFileSync(sourcePath, candidatePath);
    const storagePath = join(sourceStorage, "collection_paideuo_google_health_recordings", id(36));
    mkdirSync(storagePath, { recursive: true });
    writeFileSync(join(storagePath, "hr.json"), '{"hr":[100,120]}');
    cpSync(sourceStorage, candidateStorage, { recursive: true });
    fn({
      sourcePath,
      candidatePath,
      programId: data.program.id,
      shadow,
      ledgerPath,
      sourceStorage,
      candidateStorage,
    });
  } finally {
    if (db.isOpen) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
};
const update = (path, sql, ...args) => {
  const db = new DatabaseSync(path);
  try {
    db.prepare(sql).run(...args);
  } finally {
    db.close();
  }
};
const table = (report, name) => report.tables.find((t) => t.table === name);

test("compare independent restored copies including pre-GPP, binary and 64-bit evidence without writes", () => {
  setup((opts) => {
    const before = readFileSync(opts.sourcePath),
      targetBefore = readFileSync(opts.candidatePath);
    const result = inspectEvidenceParity(opts);
    assert.equal(result.ledgerVerified, true);
    assert.equal(result.rowParity, true);
    assert.equal(result.relationParity, true);
    assert.equal(result.attachments.matches, true);
    assert.equal(result.attachments.fileFieldsVerified, true);
    assert.equal(result.retentionEvidenceVerified, true);
    assert.equal(result.parityVerified, false);
    assert.equal(result.productionCutoverAllowed, false);
    assert.equal(table(result, "paideuo_workout_completions").sourceCount, 2);
    assert.equal(result.sourceSessionCount, 4);
    assert.deepEqual(readFileSync(opts.sourcePath), before);
    assert.deepEqual(readFileSync(opts.candidatePath), targetBefore);
    assert.equal(inspectEvidenceParity(opts).reportHash, result.reportHash);
    assert.throws(
      () => inspectEvidenceParity({ ...opts, candidatePath: opts.sourcePath }),
      /independent/,
    );
  });
});

test("exact field-level changes and missing pre-GPP results or existing V2 receipts block retention", () => {
  setup((opts) => {
    update(
      opts.candidatePath,
      "UPDATE paideuo_google_health_recordings SET sequence=?,raw=? WHERE id=?",
      9007199254740992n,
      Buffer.from([1, 2, 4]),
      id(36),
    );
    update(opts.candidatePath, "DELETE FROM paideuo_set_results WHERE id=?", id(35));
    update(
      opts.candidatePath,
      "UPDATE paideuo_v2_revisions SET payload=? WHERE id=?",
      "resealed",
      id(39),
    );
    const result = inspectEvidenceParity(opts);
    assert.equal(result.rowParity, false);
    assert.equal(result.retentionEvidenceVerified, false);
    assert.deepEqual(table(result, "paideuo_google_health_recordings").differences, [
      { code: "changed_source_row", identity: id(36), fields: ["raw", "sequence"] },
    ]);
    assert.equal(table(result, "paideuo_set_results").differences[0].code, "missing_source_row");
    assert.equal(table(result, "paideuo_v2_revisions").differences[0].code, "changed_source_row");
    assert.equal(JSON.stringify(result).includes("existing receipt"), false);
  });
});

test("new V2 rows are counted but do not authorize allocation; undeclared legacy additions fail", () => {
  setup((opts) => {
    update(
      opts.candidatePath,
      "INSERT INTO paideuo_v2_revisions VALUES (?,?,?)",
      id(40),
      id(1),
      "new receipt",
    );
    const result = inspectEvidenceParity(opts);
    assert.equal(result.rowParity, true);
    assert.equal(table(result, "paideuo_v2_revisions").addedV2Count, 1);
    assert.equal(result.parityVerified, false);
    assert.ok(
      result.remainingGates.includes("server_v2_identity_and_content_allocation_not_verified"),
    );
    update(
      opts.candidatePath,
      "INSERT INTO paideuo_set_results VALUES (?,?,?,?)",
      id(41),
      id(32),
      75,
      5,
    );
    assert.equal(inspectEvidenceParity(opts).rowParity, false);
  });
});

test("orphaned declared and known JSON relations and altered attachment bytes are distinct blockers", () => {
  setup((opts) => {
    update(
      opts.candidatePath,
      "UPDATE paideuo_set_results SET session=? WHERE id=?",
      id(99),
      id(35),
    );
    update(
      opts.candidatePath,
      "UPDATE paideuo_nutrition_consumed SET data=? WHERE id=?",
      JSON.stringify({ programId: id(99), kcal: 100 }),
      id(37),
    );
    writeFileSync(
      join(opts.candidateStorage, "collection_paideuo_google_health_recordings", id(36), "hr.json"),
      '{"hr":[100,121]}',
    );
    const result = inspectEvidenceParity(opts);
    assert.equal(result.relationParity, false);
    assert.ok(
      result.candidateRelations.issues.some((x) => x.code === "orphaned_declared_relation"),
    );
    assert.ok(
      result.candidateRelations.issues.some(
        (x) => x.code === "orphaned_nutrition_program_reference",
      ),
    );
    assert.equal(result.attachments.matches, false);
    assert.ok(result.blockers.includes("attachment_parity_unverified"));
  });
});

test("no storage copies or missing collection metadata cannot pass retention", () => {
  setup((opts) => {
    const { sourceStorage: _, candidateStorage: __, ...without } = opts;
    const first = inspectEvidenceParity(without);
    assert.equal(first.rowParity, true);
    assert.equal(first.retentionEvidenceVerified, false);
    assert.ok(first.blockers.includes("attachment_copies_not_compared"));
    update(opts.candidatePath, "DELETE FROM _collections WHERE name=?", "paideuo_set_results");
    const second = inspectEvidenceParity(opts);
    assert.ok(
      second.candidateRelations.issues.some(
        (x) => x.code === "application_collection_schema_missing",
      ),
    );
    assert.throws(() => parseArgs(["--snapshot", opts.sourcePath]), /Usage/);
  });
});

test("ledger and source snapshots must still match before evidence comparison", () => {
  setup((opts) => {
    update(
      opts.sourcePath,
      "UPDATE paideuo_scheduled_sessions SET scheduled_date=? WHERE id=?",
      "2026-12-04",
      id(11),
    );
    assert.throws(() => inspectEvidenceParity(opts), /Reconciliation conflicts/);
  });
});

test("removing schema-declared relations cannot conceal evidence associations", () => {
  setup((opts) => {
    update(
      opts.candidatePath,
      "UPDATE _collections SET fields=? WHERE name=?",
      "[]",
      "paideuo_set_results",
    );
    const result = inspectEvidenceParity(opts);
    assert.equal(result.rowParity, true);
    assert.equal(result.collectionSchemas.verified, false);
    assert.ok(result.collectionSchemas.differences.some((x) => x.table === "paideuo_set_results"));
    assert.equal(result.retentionEvidenceVerified, false);
  });
});

test("existing reservation collision is a blocker even if copied rows match", () => {
  setup((opts) => {
    for (const path of [opts.sourcePath, opts.candidatePath]) {
      const db = new DatabaseSync(path);
      try {
        db.exec(
          "CREATE TABLE paideuo_v2_execution_reservations (id TEXT PRIMARY KEY,program TEXT)",
        );
        db.prepare("INSERT INTO paideuo_v2_execution_reservations VALUES (?,?)").run(id(11), id(1));
        db.prepare("INSERT INTO _collections VALUES (?,?,?)").run(
          "reservation_collection",
          "paideuo_v2_execution_reservations",
          JSON.stringify([
            {
              name: "program",
              type: "relation",
              collectionId: "collection_paideuo_programs",
              maxSelect: 1,
              required: true,
            },
          ]),
        );
      } finally {
        db.close();
      }
    }
    const result = inspectEvidenceParity(opts);
    assert.equal(result.rowParity, true);
    assert.deepEqual(result.sourceReservationCollisions, [id(11)]);
    assert.ok(result.blockers.includes("proposed_execution_id_already_reserved"));
    assert.equal(result.productionCutoverAllowed, false);
  });
});

test("candidate rehearsal payload separates current authoring from immutable dated rows", async () => {
  const {
    buildCandidatePayload,
    generatedMigration,
    parseArgs: parseCandidate,
  } = await import("./pmv2-candidate-migrate.mjs");
  setup((opts) => {
    const ledger = buildIdentityLedger(opts.shadow, opts.shadow);
    const p = buildCandidatePayload(opts.shadow, { ledgerHash: ledger.manifest.recordHash });
    assert.equal(p.model.contributions.length, 0);
    assert.equal(p.occurrences.length, 4);
    assert.equal(
      p.occurrences.find((o) => o.mapping.sourceId === id(11)).source.row.status,
      "completed",
    );
    assert.equal(p.occurrences.find((o) => o.mapping.sourceId === id(16)).mapping.deleted, true);
    assert.equal(p.occurrences.find((o) => o.mapping.sourceId === id(13)).current, null);
    assert.ok(generatedMigration(p, "/tmp/helper.cjs").includes("applyDisposableDraft(app,"));
    assert.throws(() => parseCandidate(["--snapshot", opts.sourcePath]), /required/);
  });
});

test("rehearsal refuses missing storage, overlapping output and unverified inputs", async () => {
  const { rehearseCandidate } = await import("./pmv2-candidate-migrate.mjs");
  setup((opts) => {
    assert.throws(() => rehearseCandidate({ ...opts, sourceStorage: null }), /mandatory/);
    assert.throws(
      () => rehearseCandidate({ ...opts, outputDir: join(opts.candidateStorage, "nested") }),
      /inside/,
    );
    update(opts.candidatePath, "UPDATE paideuo_programs SET name=? WHERE id=?", "Changed", id(1));
    const outputDir = join(opts.candidatePath, "..", "output");
    assert.throws(() => rehearseCandidate({ ...opts, outputDir }), /retention is blocked/);
  });
});

test("rehearsal child failures report safe phase and process metadata only", async () => {
  const { describeMigrationFailure, migrationFailure } =
    await import("./pmv2-candidate-migrate.mjs");
  const secret = "private GPP data and /private/db/path";
  for (const [code, reason] of [
    ["ENOENT", "executable_not_found"],
    ["EACCES", "executable_access_denied"],
    ["ETIMEDOUT", "timeout"],
    ["ENOBUFS", "output_buffer_exceeded"],
    [secret, "spawn_error"],
  ]) {
    const run = {
      status: null,
      error: { code, message: secret },
      stdout: secret,
      stderr: secret,
      signal: "SIGTERM",
    };
    assert.deepEqual(describeMigrationFailure(run, "schema"), {
      phase: "schema",
      reason,
      exitStatus: null,
      signal: "SIGTERM",
    });
    assert.equal(migrationFailure(run, "schema", "unused").message.includes(secret), false);
  }
  const run = { status: 1, signal: null, stdout: secret, stderr: secret };
  assert.deepEqual(describeMigrationFailure(run, "draft"), {
    phase: "draft",
    reason: "migration_exit",
    exitStatus: 1,
    signal: null,
  });
  assert.equal(
    describeMigrationFailure({ status: null, signal: "SIGKILL" }, "draft").reason,
    "terminated",
  );
  const dir = mkdtempSync(join(tmpdir(), "pmv2-private-log-test-"));
  try {
    const path = join(dir, "pocketbase-failure.private.log");
    assert.equal(migrationFailure(run, "draft", dir).message.includes(secret), false);
    assert.equal(existsSync(path), false);
    const error = migrationFailure(run, "draft", dir, true);
    assert.equal(error.message.includes(secret), false);
    assert.match(error.message, /Private log saved/);
    assert.ok(readFileSync(path, "utf8").includes(secret));
    if (process.platform !== "win32") assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.match(migrationFailure(run, "draft", dir, true).message, /could not be saved/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("private failure log is an optional explicit switch, never a required value", async () => {
  const { parseArgs } = await import("./pmv2-candidate-migrate.mjs");
  const args = [
    "--snapshot",
    "s",
    "--candidate",
    "c",
    "--program",
    "p",
    "--shadow",
    "sh",
    "--ledger",
    "l",
    "--source-attachments",
    "ss",
    "--candidate-attachments",
    "cs",
    "--output-dir",
    "out",
  ];
  assert.equal(parseArgs(args)["--private-log"], undefined);
  assert.equal(parseArgs([...args, "--private-log"])["--private-log"], true);
  assert.equal(parseArgs([...args, "--adopt-identities"])["--adopt-identities"], true);
  assert.equal(parseArgs(args)["--adopt-identities"], undefined);
  assert.throws(() => parseArgs([...args, "--adopt-identities", "--adopt-identities"]), /Invalid/);
  assert.throws(() => parseArgs([...args, "--private-log", "--private-log"]), /Invalid/);
  assert.throws(() => parseArgs([...args.slice(0, -1), "--private-log"]), /Invalid/);
});

test("restored prefixed schemas use only the reviewed V2 migration set without inventing history", async () => {
  const { schemaMigrationPlan, restoredV2Migrations } =
    await import("./pmv2-candidate-migrate.mjs");
  const dir = mkdtempSync(join(tmpdir(), "pmv2-schema-plan-")),
    path = join(dir, "fixture.db");
  const db = new DatabaseSync(path);
  try {
    db.exec("CREATE TABLE _collections (name TEXT); CREATE TABLE _migrations (file TEXT)");
    const v1 = [
      "1760000000_program_management.js",
      "1760000001_prefix_collections.js",
      "1760000062_google_health_recovery.js",
    ];
    const available = [...v1, ...restoredV2Migrations, "1760000099_unreviewed.js"];
    assert.equal(schemaMigrationPlan(path, available).mode, "repository_history");
    db.exec("INSERT INTO _collections VALUES ('paideuo_users')");
    const plan = schemaMigrationPlan(path, available);
    assert.equal(plan.mode, "restored_schema_v2_only");
    assert.deepEqual(plan.files, [...restoredV2Migrations]);
    assert.ok(!plan.files.some((f) => v1.includes(f)));
    assert.ok(!plan.files.includes("1760000099_unreviewed.js"));
    assert.throws(() => schemaMigrationPlan(path, v1), /incomplete/);
    assert.equal(db.prepare("SELECT count(*) AS n FROM _migrations").get().n, 0);
    db.exec("INSERT INTO _migrations VALUES ('1760000001_prefix_collections.js')");
    assert.deepEqual(schemaMigrationPlan(path, available), {
      mode: "repository_history",
      files: [...available].sort(),
    });
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("legacy identities retain original IDs, state, and declared direct evidence links deterministically", async () => {
  const { buildLegacyIdentityClaims } = await import("./pmv2-legacy-identity-claims.mjs");
  const { buildCandidatePayload } = await import("./pmv2-candidate-migrate.mjs");
  setup((opts) => {
    const p = buildCandidatePayload(opts.shadow, {
      ledgerHash: buildIdentityLedger(opts.shadow, opts.shadow).manifest.recordHash,
    });
    const claims = buildLegacyIdentityClaims(opts.sourcePath, p);
    assert.equal(claims.length, 4);
    assert.deepEqual(claims, buildLegacyIdentityClaims(opts.candidatePath, p));
    assert.equal(claims.find((c) => c.id === id(11)).disposition, "completed");
    assert.equal(claims.find((c) => c.id === id(16)).disposition, "deleted");
    assert.ok(claims.some((c) => c.disposition === "skipped"));
    assert.ok(claims.some((c) => c.disposition === "planned"));
    assert.deepEqual(claims.find((c) => c.id === id(11)).links, [
      { table: "paideuo_google_health_recordings", field: "session", recordId: id(36) },
      { table: "paideuo_workout_completions", field: "session", recordId: id(33) },
    ]);
    assert.equal(
      claims.flatMap((c) => c.links).some((l) => l.recordId === id(34) || l.recordId === id(35)),
      false,
    );
    assert.throws(
      () =>
        buildLegacyIdentityClaims(opts.sourcePath, {
          ...p,
          occurrences: [...p.occurrences, p.occurrences[0]],
        }),
      /duplicate/,
    );
    const db = new DatabaseSync(opts.candidatePath);
    try {
      db.exec("ALTER TABLE paideuo_google_health_recordings ADD COLUMN owner TEXT");
      db.prepare("UPDATE paideuo_google_health_recordings SET owner=?").run(id(99));
    } finally {
      db.close();
    }
    assert.throws(() => buildLegacyIdentityClaims(opts.candidatePath, p), /Cross-owner/);
  });
});

test("publication reconciliation preserves completed, rest, skipped and deleted claims without regenerating them", async () => {
  const { buildLegacyIdentityClaims } = await import("./pmv2-legacy-identity-claims.mjs");
  const { buildCandidatePayload } = await import("./pmv2-candidate-migrate.mjs");
  const { buildPublicationReconciliation } = await import("./pmv2-publication-reconcile.mjs");
  setup((opts) => {
    const payload = buildCandidatePayload(opts.shadow, {
      ledgerHash: buildIdentityLedger(opts.shadow, opts.shadow).manifest.recordHash,
    });
    payload.identityClaims = buildLegacyIdentityClaims(opts.sourcePath, payload);
    const plan = buildPublicationReconciliation(opts.shadow, payload);
    assert.deepEqual(plan, buildPublicationReconciliation(opts.shadow, payload));
    assert.deepEqual(
      plan.rows.map((r) => r.disposition),
      ["preserve_completed", "preserve_rest", "suppress_skipped", "suppress_deleted"],
    );
    assert.equal(plan.rows.find((r) => r.identity === id(11)).snapshotEqual, false);
    assert.equal(plan.rows.find((r) => r.identity === id(16)).projectedIdentity != null, true);
    assert.equal(plan.candidates.length, 0);
    assert.equal(plan.unmatched.length, 0);
    assert.equal(plan.publicationReady, false);
    assert.equal(
      plan.preflightDiagnostics.conflicts.legacy_identity_claims_require_reconciliation,
      1,
    );
  });
});

test("publication reconciliation uses projected rule identity and keeps overrides and linked evidence out of hypothetical candidates", async () => {
  const { buildShadow } = await import("./pmv2-shadow.mjs");
  const { currentPrescriptionSnapshot } = await import("./pmv2-shadow-authoring.mjs");
  const { buildCandidatePayload } = await import("./pmv2-candidate-migrate.mjs");
  const { buildPublicationReconciliation } = await import("./pmv2-publication-reconcile.mjs");
  const data = fixture(),
    row = data.sessions[0];
  Object.assign(row, {
    status: "planned",
    manually_moved: 0,
    scheduled_date: row.original_date,
    prescription_snapshot: JSON.stringify(
      currentPrescriptionSnapshot(data.prescriptions[0], data.components),
    ),
  });
  const fresh = buildShadow(data),
    payload = buildCandidatePayload(fresh, { ledgerHash: "a".repeat(64) });
  payload.identityClaims = payload.occurrences.map(({ mapping: m }) => ({
    id: m.sourceId,
    sourceHash: m.sourceHash,
    disposition: m.deleted ? "deleted" : m.state,
    plannedLocalDate: m.plannedLocalDate,
    links: [],
  }));
  const first = buildPublicationReconciliation(fresh, payload);
  assert.equal(first.candidates.length, 1);
  const c = first.candidates[0];
  assert.equal(c.legacyExecutionId, id(11));
  assert.equal(c.logicalKey, "v2-host:" + c.hostIdentity);
  assert.equal(c.memberKey, "v2-member:" + c.member.contributionIdentity);
  assert.equal(c.member.prescriptionSnapshot.title, "Strength");
  assert.ok(!Object.hasOwn(c, "stagingId") && !Object.hasOwn(c, "publicationId"));
  payload.identityClaims
    .find((x) => x.id === id(11))
    .links.push({ table: "paideuo_session_completions", field: "session", recordId: id(44) });
  const linked = buildPublicationReconciliation(fresh, payload);
  assert.equal(linked.candidates.length, 0);
  assert.ok(
    linked.rows.find((r) => r.identity === id(11)).reasons.includes("existing_legacy_evidence"),
  );
  payload.identityClaims.find((x) => x.id === id(11)).links = [];
  payload.occurrences.find((x) => x.mapping.sourceId === id(11)).source.row.manually_edited = 1;
  const manual = buildPublicationReconciliation(fresh, payload);
  assert.equal(manual.candidates.length, 0);
  assert.ok(
    manual.rows.find((r) => r.identity === id(11)).reasons.includes("legacy_manual_override"),
  );
});

test("private publication plan is exclusive and never written inside input storage", async () => {
  const { writePrivatePlan, parseArgs } = await import("./pmv2-publication-reconcile.mjs");
  const dir = mkdtempSync(join(tmpdir(), "pmv2-plan-")),
    storage = join(dir, "storage"),
    path = join(dir, "plan.json");
  try {
    mkdirSync(storage);
    assert.throws(
      () => writePrivatePlan(join(storage, "plan.json"), {}, [storage]),
      /inside input storage/,
    );
    writePrivatePlan(path, { test: true }, [storage]);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { test: true });
    if (process.platform !== "win32") assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.throws(() => writePrivatePlan(path, {}, [storage]), /EEXIST/);
    assert.throws(() => parseArgs(["--candidate", "candidate.db"]), /required/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("publication preparation persists only exact matched planned bindings, with no availability or authority invented", async () => {
  const { createHash } = await import("node:crypto");
  const { default: domain } =
    await import("../services/backend/pb_hooks/program-model-v2-domain.cjs");
  const { default: preparation } =
    await import("../services/backend/pb_hooks/program-model-v2-legacy-publication-preparation.cjs");
  const { buildShadow } = await import("./pmv2-shadow.mjs");
  const { currentPrescriptionSnapshot } = await import("./pmv2-shadow-authoring.mjs");
  const { buildCandidatePayload, parseArgs } = await import("./pmv2-candidate-migrate.mjs");
  const { buildPublicationReconciliation } = await import("./pmv2-publication-reconcile.mjs");
  const hash = (x) => createHash("sha256").update(domain.serialize(x)).digest("hex");
  const data = fixture(),
    row = data.sessions[0];
  data.program.status = "active";
  Object.assign(row, {
    status: "planned",
    manually_moved: 0,
    scheduled_date: row.original_date,
    prescription_snapshot: JSON.stringify(
      currentPrescriptionSnapshot(data.prescriptions[0], data.components),
    ),
  });
  const fresh = buildShadow(data),
    payload = buildCandidatePayload(fresh, { ledgerHash: "a".repeat(64) });
  payload.identityClaims = payload.occurrences.map(({ mapping: m }) => ({
    id: m.sourceId,
    sourceHash: m.sourceHash,
    disposition: m.deleted ? "deleted" : m.state,
    plannedLocalDate: m.plannedLocalDate,
    links: [],
  }));
  payload.publicationPlan = buildPublicationReconciliation(fresh, payload);
  payload.publicationPlanHash = hash(payload.publicationPlan);
  const prepare = (p) => preparation.preparationRecords(p, data.schedule, "active", hash);
  const records = prepare(payload);
  assert.deepEqual(records, prepare(payload));
  assert.equal(records.anchor.start_local_date, "2026-11-30");
  assert.equal(records.anchor.end_local_date, "2026-12-06");
  assert.equal(records.anchor.timezone, "America/New_York");
  assert.equal(records.bindings.bindings.length, 1);
  const candidate = payload.publicationPlan.candidates[0];
  assert.deepEqual(records.bindings.bindings, [
    { contributionIdentity: candidate.hostIdentity, mode: "standalone", required: true, order: 0 },
  ]);
  assert.equal(records.receipt.kind, "composition_edit");
  assert.equal(
    records.receipt.after_state.migrationEvidence.candidates[0].legacyExecutionId,
    id(11),
  );
  assert.equal(records.receipt.after_state.migrationEvidence.dispositions.length, 4);
  assert.deepEqual(records.report.migrationCompositionDiagnostics, {
    conflicts: {},
    unknown: { availability_unconfigured: 1 },
  });
  assert.equal(
    records.report.preflightDiagnostics.conflicts.authoritative_anchor_required,
    undefined,
  );
  assert.equal(
    records.report.preflightDiagnostics.conflicts.composition_revision_required,
    undefined,
  );
  assert.equal(
    records.report.preflightDiagnostics.conflicts.existing_calendar_schedule_requires_cutover,
    1,
  );
  assert.equal(
    records.report.preflightDiagnostics.conflicts.legacy_identity_claims_require_reconciliation,
    1,
  );
  assert.equal(records.report.publicationReady, false);
  assert.throws(
    () => prepare({ ...payload, publicationPlanHash: "0".repeat(64) }),
    /hash mismatch/,
  );
  const changed = structuredClone(payload);
  changed.publicationPlan.rows[0].disposition = "review_planned_workout";
  changed.publicationPlanHash = hash(changed.publicationPlan);
  assert.throws(() => prepare(changed), /Unresolved legacy identity/);
  const wrong = structuredClone(payload);
  wrong.publicationPlan.candidates[0].legacyExecutionId = id(12);
  wrong.publicationPlanHash = hash(wrong.publicationPlan);
  assert.throws(() => prepare(wrong), /candidate mismatch/);
  const args = [
    "--snapshot",
    "a",
    "--candidate",
    "b",
    "--program",
    "c",
    "--shadow",
    "d",
    "--ledger",
    "e",
    "--source-attachments",
    "f",
    "--candidate-attachments",
    "g",
    "--output-dir",
    "h",
  ];
  assert.throws(
    () => parseArgs([...args, "--prepare-publication", payload.publicationPlanHash]),
    /requires/,
  );
  assert.throws(
    () => parseArgs([...args, "--adopt-identities", "--prepare-publication", "wrong"]),
    /SHA-256/,
  );
  assert.equal(
    parseArgs([
      ...args,
      "--adopt-identities",
      "--prepare-publication",
      payload.publicationPlanHash,
    ])["--prepare-publication"],
    payload.publicationPlanHash,
  );
});

test("disposable execution materialization reserves original planned IDs but never authorizes publication", async () => {
  const { createHash } = await import("node:crypto");
  const { default: domain } =
    await import("../services/backend/pb_hooks/program-model-v2-domain.cjs");
  const { default: preparation } =
    await import("../services/backend/pb_hooks/program-model-v2-legacy-publication-preparation.cjs");
  const { default: materialization } =
    await import("../services/backend/pb_hooks/program-model-v2-legacy-execution-materialization.cjs");
  const { buildShadow } = await import("./pmv2-shadow.mjs");
  const { currentPrescriptionSnapshot } = await import("./pmv2-shadow-authoring.mjs");
  const { buildCandidatePayload, parseArgs, assertCandidateAdditions } =
    await import("./pmv2-candidate-migrate.mjs");
  const { buildPublicationReconciliation } = await import("./pmv2-publication-reconcile.mjs");
  const hash = (x) => createHash("sha256").update(domain.serialize(x)).digest("hex");
  const data = fixture(),
    row = data.sessions[0];
  data.program.status = "active";
  Object.assign(row, {
    status: "planned",
    manually_moved: 0,
    scheduled_date: row.original_date,
    prescription_snapshot: JSON.stringify(
      currentPrescriptionSnapshot(data.prescriptions[0], data.components),
    ),
  });
  const fresh = buildShadow(data),
    payload = buildCandidatePayload(fresh, { ledgerHash: "a".repeat(64) });
  payload.identityClaims = payload.occurrences.map(({ mapping: m }) => ({
    id: m.sourceId,
    sourceHash: m.sourceHash,
    disposition: m.deleted ? "deleted" : m.state,
    plannedLocalDate: m.plannedLocalDate,
    links: [],
  }));
  payload.publicationPlan = buildPublicationReconciliation(fresh, payload);
  payload.publicationPlanHash = hash(payload.publicationPlan);
  payload.materializationPreparationHash = preparation.preparationRecords(
    payload,
    data.schedule,
    "active",
    hash,
  ).report.publicationPreparationHash;
  const derive = (p) => materialization.materializationRecords(p, data.schedule, "active", hash);
  const actual = derive(payload);
  assert.deepEqual(actual, derive(payload));
  const [stage] = actual.stages,
    [reservation] = actual.reservations;
  assert.equal(actual.stages.length, 1);
  assert.equal(actual.reservations.length, 1);
  assert.equal(reservation.id, id(11));
  assert.notEqual(stage.id, reservation.id);
  assert.equal(reservation.staging, stage.id);
  assert.equal(reservation.execution_key, "reservation:" + stage.id);
  assert.equal(
    reservation.snapshot_hash,
    hash({
      id: stage.id,
      program: stage.program,
      owner: stage.owner,
      logicalKey: stage.logical_key,
      hostIdentity: stage.host_identity,
      plannedLocalDate: stage.planned_local_date,
      timezone: stage.timezone,
      state: "staged",
      revision: 1,
      preflightHash: stage.preflight_hash,
      members: stage.member_snapshots,
    }),
  );
  const evidence = actual.receipt.after_state.migrationMaterialization;
  assert.equal(evidence.executionEnabled, false);
  assert.equal(evidence.completionEnabled, false);
  assert.equal(evidence.publicationReady, false);
  assert.equal(evidence.offlineSyncAuthority, "unverified");
  assert.equal(actual.receipt.after_state.result, undefined);
  assert.equal(actual.receipt.after_state.reservationResult, undefined);
  assert.deepEqual(evidence.mappings[0].componentMappings, [
    {
      legacyComponentKey: data.components[0].external_key || data.components[0].id,
      prescriptionComponentKey: data.components[0].external_key || data.components[0].id,
    },
  ]);
  assert.equal(actual.report.preservedUnmaterializedLegacyIdentityCount, 3);
  assert.equal(actual.report.materializedComponentMappingCount, 1);
  assert.throws(
    () => derive({ ...payload, materializationPreparationHash: "0".repeat(64) }),
    /preparation hash mismatch/,
  );
  const changed = structuredClone(payload);
  changed.occurrences.find((o) => o.mapping.sourceId === id(11)).source.row.prescription_snapshot =
    JSON.stringify({ ...JSON.parse(row.prescription_snapshot), title: "tampered" });
  assert.throws(() => derive(changed), /prescription snapshot mismatch/);
  const inventory = {
    tables: [
      { table: "paideuo_v2_execution_staging", addedV2Count: 1 },
      { table: "paideuo_v2_execution_reservations", addedV2Count: 1 },
      { table: "paideuo_v2_revisions", addedV2Count: 3 },
    ],
  };
  const readback = {
    ...actual.report,
    publicationPreparationReadbackVerified: true,
    executionIdentityMaterializationReadbackVerified: true,
  };
  assert.doesNotThrow(() => assertCandidateAdditions(inventory, readback));
  assert.throws(
    () =>
      assertCandidateAdditions(
        {
          ...inventory,
          tables: [
            ...inventory.tables,
            { table: "paideuo_v2_published_executions", addedV2Count: 1 },
          ],
        },
        readback,
      ),
    /Unexpected V2 additions/,
  );
  const args = [
    "--snapshot",
    "a",
    "--candidate",
    "b",
    "--program",
    "c",
    "--shadow",
    "d",
    "--ledger",
    "e",
    "--source-attachments",
    "f",
    "--candidate-attachments",
    "g",
    "--output-dir",
    "h",
  ];
  assert.throws(
    () => parseArgs([...args, "--materialize-executions", payload.materializationPreparationHash]),
    /requires/,
  );
  assert.equal(
    parseArgs([
      ...args,
      "--adopt-identities",
      "--prepare-publication",
      payload.publicationPlanHash,
      "--materialize-executions",
      payload.materializationPreparationHash,
    ])["--materialize-executions"],
    payload.materializationPreparationHash,
  );
});

test("disposable publication seals the exact matched materialization and is readable without execution authority", async () => {
  const { createHash } = await import("node:crypto");
  const { default: domain } =
    await import("../services/backend/pb_hooks/program-model-v2-domain.cjs");
  const { default: preparation } =
    await import("../services/backend/pb_hooks/program-model-v2-legacy-publication-preparation.cjs");
  const { default: materialization } =
    await import("../services/backend/pb_hooks/program-model-v2-legacy-execution-materialization.cjs");
  const { default: publication } =
    await import("../services/backend/pb_hooks/program-model-v2-legacy-publication-seal.cjs");
  const { default: consumer } =
    await import("../services/backend/pb_hooks/program-model-v2-published-consumer.cjs");
  const { buildShadow } = await import("./pmv2-shadow.mjs");
  const { currentPrescriptionSnapshot } = await import("./pmv2-shadow-authoring.mjs");
  const { buildCandidatePayload, parseArgs, assertCandidateAdditions } =
    await import("./pmv2-candidate-migrate.mjs");
  const { buildPublicationReconciliation } = await import("./pmv2-publication-reconcile.mjs");
  const hash = (x) => createHash("sha256").update(domain.serialize(x)).digest("hex");
  const data = fixture(),
    row = data.sessions[0];
  data.program.status = "active";
  Object.assign(row, {
    status: "planned",
    manually_moved: 0,
    scheduled_date: row.original_date,
    prescription_snapshot: JSON.stringify(
      currentPrescriptionSnapshot(data.prescriptions[0], data.components),
    ),
  });
  const fresh = buildShadow(data),
    payload = buildCandidatePayload(fresh, { ledgerHash: "a".repeat(64) });
  payload.identityClaims = payload.occurrences.map(({ mapping: m }) => ({
    id: m.sourceId,
    sourceHash: m.sourceHash,
    disposition: m.deleted ? "deleted" : m.state,
    plannedLocalDate: m.plannedLocalDate,
    links: [],
  }));
  payload.publicationPlan = buildPublicationReconciliation(fresh, payload);
  payload.publicationPlanHash = hash(payload.publicationPlan);
  payload.materializationPreparationHash = preparation.preparationRecords(
    payload,
    data.schedule,
    "active",
    hash,
  ).report.publicationPreparationHash;
  const materialized = materialization.materializationRecords(
    payload,
    data.schedule,
    "active",
    hash,
  );
  payload.publicationMaterializationHash = materialized.report.executionIdentityMaterializationHash;
  const seal = (p) => publication.publicationRecords(p, data.schedule, "active", hash);
  const sealed = seal(payload);
  assert.deepEqual(sealed, seal(payload));
  assert.equal(sealed.publications.length, 1);
  const [published] = sealed.publications;
  assert.equal(published.reservation, id(11));
  assert.equal(published.snapshot.executionId, id(11));
  assert.notEqual(published.id, id(11));
  assert.deepEqual(
    published.snapshot.members[0].prescriptionSnapshot,
    JSON.parse(row.prescription_snapshot),
  );
  assert.equal(published.snapshot_hash, hash(published.snapshot));
  assert.equal(published.snapshot.executionEnabled, false);
  assert.equal(published.snapshot.completionEnabled, false);
  assert.equal(published.snapshot.offlineSyncAuthority, "unverified");
  assert.equal(sealed.report.publicationReady, false);
  assert.throws(
    () => seal({ ...payload, publicationMaterializationHash: "0".repeat(64) }),
    /materialization hash mismatch/,
  );
  // Existing consumer, including migration provenance and the original
  // complete-collection publication receipt, can read these real row shapes.
  const wrap = (r) => ({
    id: r.id,
    getString: (k) => (typeof r[k] === "object" ? JSON.stringify(r[k]) : (r[k] ?? "")),
    getInt: (k) => r[k] ?? 0,
  });
  const tables = {
    paideuo_programs: [wrap({ id: payload.programId, owner: payload.owner })],
    paideuo_v2_execution_staging: materialized.stages.map(wrap),
    paideuo_v2_execution_reservations: materialized.reservations.map(wrap),
    paideuo_v2_published_executions: sealed.publications.map(wrap),
    paideuo_v2_revisions: [materialized.receipt, sealed.receipt].map(wrap),
  };
  const db = {
    findRecordsByFilter: (table, filter, sort, limit, offset, { owner, programId }) =>
      tables[table].filter(
        (r) =>
          r.getString("owner") === owner &&
          (table === "paideuo_programs" ? r.id : r.getString("program")) === programId,
      ),
  };
  const originalSecurity = global.$security,
    originalApi = global.ApiError,
    originalNotFound = global.NotFoundError;
  global.$security = { sha256: (x) => createHash("sha256").update(x).digest("hex") };
  global.ApiError = class extends Error {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  };
  global.NotFoundError = class extends Error {};
  try {
    const read = () => consumer.inventory(db, payload.programId, payload.owner);
    const envelope = read();
    assert.deepEqual(envelope.items, [published.snapshot]);
    assert.deepEqual(envelope.seals, [
      { executionId: id(11), snapshotHash: published.snapshot_hash },
    ]);
    assert.equal(envelope.executionEnabled, false);
    const { compareRuntimeProjection, parseArgs: runtimeArgs } =
      await import("./pmv2-candidate-runtime-parity.mjs");
    const input = {
      programId: payload.programId,
      timezone: data.schedule.timezone,
      sourceRows: data.sessions,
      envelope,
    };
    const runtime = compareRuntimeProjection(input);
    assert.equal(runtime.publishedExecutionCount, 1);
    assert.equal(runtime.excludedLegacyIdentityCount, 3);
    assert.equal(runtime.projectedComponentCount, 1);
    assert.equal(runtime.unknownActivityCount, 0);
    const { buildAndroidFixture } = await import("./pmv2-candidate-android-fixture.mjs");
    const runtimeReport = {
      ...runtime,
      programId: payload.programId,
      candidateRuntimeReadModelParityVerified: true,
      migrationPublicationHash: sealed.report.migrationPublicationHash,
      runtimeParityHash: "a".repeat(64),
    };
    const jsonCue = {
      programId: payload.programId,
      candidateJsonCueParityVerified: true,
      reviewedRuntimeParityHash: runtimeReport.runtimeParityHash,
      migrationPublicationHash: runtimeReport.migrationPublicationHash,
      jsonCueParityHash: "b".repeat(64),
    };
    const android = buildAndroidFixture({ runtime: runtimeReport, jsonCue, envelope });
    assert.equal(android.expectedPublishedCount, 1);
    assert.equal(android.expectedComponentCount, 1);
    assert.equal(android.expectedReview[0].members[0].activity, "workout");
    assert.deepEqual(android.envelope, envelope);
    assert.throws(
      () =>
        buildAndroidFixture({
          runtime: runtimeReport,
          jsonCue,
          envelope: { ...envelope, executionEnabled: true },
        }),
      /envelope changed/,
    );
    assert.throws(
      () =>
        buildAndroidFixture({
          runtime: runtimeReport,
          jsonCue: { ...jsonCue, reviewedRuntimeParityHash: "0".repeat(64) },
          envelope,
        }),
      /reports disagree/,
    );

    assert.throws(
      () => compareRuntimeProjection({ ...input, envelope: { ...envelope, items: [], seals: [] } }),
      /count mismatch/,
    );
    assert.throws(
      () =>
        compareRuntimeProjection({ ...input, envelope: { ...envelope, executionEnabled: true } }),
      /authority/,
    );
    const badSeal = structuredClone(envelope);
    badSeal.seals[0].snapshotHash = "0".repeat(64);
    assert.throws(
      () => compareRuntimeProjection({ ...input, envelope: badSeal }),
      /identity mismatch/,
    );
    const changed = structuredClone(envelope);
    changed.items[0].members[0].prescriptionSnapshot.title = "changed";
    changed.seals[0].snapshotHash = hash(changed.items[0]);
    assert.throws(
      () => compareRuntimeProjection({ ...input, envelope: changed }),
      /prescription semantics mismatch/,
    );
    assert.throws(() => runtimeArgs([]), /semantic parity hash required/);

    tables.paideuo_v2_execution_reservations = [
      wrap({ ...materialized.reservations[0], snapshot_hash: "0".repeat(64) }),
    ];
    assert.throws(read, /Migration publication requires reconciliation/);
    tables.paideuo_v2_execution_reservations = materialized.reservations.map(wrap);
    tables.paideuo_v2_published_executions = [];
    assert.throws(read, /Migration publication requires reconciliation/);
    tables.paideuo_v2_published_executions = sealed.publications.map(wrap);
    const after = { ...sealed.receipt.after_state };
    delete after.migrationPublication;
    tables.paideuo_v2_revisions = [
      wrap(materialized.receipt),
      wrap({ ...sealed.receipt, after_state: after }),
    ];
    assert.throws(read, /Migration publication requires reconciliation/);
    tables.paideuo_v2_revisions = [wrap({ ...sealed.receipt, after_state: after })];
    assert.throws(read, /Migration publication requires reconciliation/);
  } finally {
    global.$security = originalSecurity;
    global.ApiError = originalApi;
    global.NotFoundError = originalNotFound;
  }
  const { default: history } =
    await import("../services/backend/pb_hooks/program-model-v2-legacy-history.cjs");
  payload.historyPublicationHash = sealed.report.migrationPublicationHash;
  payload.historyEvidence = payload.publicationPlan.rows
    .filter((r) => r.disposition !== "matched_planned_workout")
    .map((r) => ({ id: r.identity, links: [] }));
  const integrate = (p) => history.historyRecords(p, sealed, hash);
  const historical = integrate(payload);
  // Exercise the same guard used by device declaration and queue routes.
  const { default: observation } =
    await import("../services/backend/pb_hooks/program-model-v2-migration-observation.cjs");
  const archiveRows = payload.occurrences.map((o, i) => ({
    id: id(100 + i),
    owner: payload.owner,
    program: payload.programId,
    legacy_session_id: o.mapping.sourceId,
    ledger_hash: payload.ledgerHash,
    payload: o,
  }));
  const claimRows = payload.identityClaims.map((c) => ({
    id: c.id,
    owner: payload.owner,
    program: payload.programId,
    legacy_session: c.id,
    archive: archiveRows.find((a) => a.legacy_session_id === c.id).id,
    ledger_hash: payload.ledgerHash,
    source_hash: c.sourceHash,
    disposition: c.disposition,
    payload: c,
  }));
  const liveRows = payload.occurrences.map((o) => o.source.row);
  const records = {
    ...tables,
    paideuo_v2_revisions: [materialized.receipt, sealed.receipt].map(wrap),
    paideuo_v2_legacy_execution_identities: claimRows.map(wrap),
    paideuo_v2_legacy_occurrence_evidence: archiveRows.map(wrap),
    paideuo_v2_legacy_history: historical.records.map(wrap),
    paideuo_v2_execution_results: [],
    paideuo_scheduled_sessions: liveRows.map((r) => ({
      ...wrap(r),
      getBool: (k) => Boolean(r[k]),
    })),
  };
  const observationDb = { findRecordsByFilter: (name) => records[name] };
  const approved = {
    publicationHash: sealed.report.migrationPublicationHash,
    historyHash: historical.report.legacyHistoryHash,
  };
  const verify = (reviewed = approved) =>
    observation.verifyObservation(
      observationDb,
      payload.programId,
      payload.owner,
      [{ id: data.schedule.id }],
      reviewed,
      hash,
    );
  assert.doesNotThrow(() => verify());
  assert.throws(() => verify({ ...approved, historyHash: "0".repeat(64) }), /seal mismatch/);
  assert.throws(() => verify({ ...approved, publicationHash: "0".repeat(64) }), /seal mismatch/);
  assert.throws(() => verify({}), /seal mismatch/);
  const [live] = records.paideuo_scheduled_sessions;
  records.paideuo_scheduled_sessions[0] = {
    ...live,
    getString: (k) => (k === "status" ? "changed" : live.getString(k)),
  };
  assert.throws(() => verify(), /seal mismatch/);
  records.paideuo_scheduled_sessions[0] = live;
  records.paideuo_v2_legacy_history.pop();
  assert.throws(() => verify(), /seal mismatch/);
  records.paideuo_v2_legacy_history = historical.records.map(wrap);
  records.paideuo_v2_execution_results = [wrap({ owner: payload.owner })];
  assert.throws(() => verify(), /seal mismatch/);
  records.paideuo_v2_execution_results = [];
  const previousOs = global.$os,
    previousSecurity = global.$security,
    previousApi = global.ApiError;
  global.ApiError = class extends Error {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  };
  global.$security = { sha256: (x) => createHash("sha256").update(x).digest("hex") };
  try {
    const requireObservation = () =>
      observation.requireMigrationObservation(
        observationDb,
        payload.programId,
        payload.owner,
        [{ id: data.schedule.id }],
        "V1 blocked",
      );
    global.$os = { getenv: () => "" };
    assert.throws(requireObservation, /V1 blocked/);
    global.$os = {
      getenv: (name) => (name.endsWith("PUBLICATION_HASH") ? approved.publicationHash : ""),
    };
    assert.throws(requireObservation, /reviewed, unchanged candidate/);
    global.$os = {
      getenv: (name) =>
        name.endsWith("PUBLICATION_HASH") ? approved.publicationHash : approved.historyHash,
    };
    assert.doesNotThrow(requireObservation);
  } finally {
    global.$os = previousOs;
    global.$security = previousSecurity;
    global.ApiError = previousApi;
  }

  assert.deepEqual(historical, integrate(payload));
  assert.equal(historical.records.length, 3);
  assert.deepEqual(historical.report.legacyHistoryDispositions, {
    preserve_rest: 1,
    suppress_skipped: 1,
    suppress_deleted: 1,
  });
  assert.ok(
    historical.records.every(
      (r) =>
        r.id === r.claim &&
        r.id !== id(11) &&
        r.payload.executionEnabled === false &&
        r.payload.completionEnabled === false,
    ),
  );
  assert.throws(
    () => integrate({ ...payload, historyPublicationHash: "0".repeat(64) }),
    /publication hash mismatch/,
  );
  assert.throws(
    () => integrate({ ...payload, historyEvidence: payload.historyEvidence.slice(1) }),
    /evidence mismatch/,
  );
  assert.throws(
    () =>
      integrate({
        ...payload,
        historyEvidence: [...payload.historyEvidence, { id: id(11), links: [] }],
      }),
    /Unexpected history/,
  );
  const inventory = {
    tables: [
      { table: "paideuo_v2_execution_staging", addedV2Count: 1 },
      { table: "paideuo_v2_execution_reservations", addedV2Count: 1 },
      { table: "paideuo_v2_revisions", addedV2Count: 4 },
      { table: "paideuo_v2_published_executions", addedV2Count: 1 },
    ],
  };
  const readback = {
    ...materialized.report,
    ...sealed.report,
    migrationPublicationReadbackVerified: true,
  };
  assert.doesNotThrow(() => assertCandidateAdditions(inventory, readback));
  assert.doesNotThrow(() =>
    assertCandidateAdditions(
      {
        ...inventory,
        tables: [...inventory.tables, { table: "paideuo_v2_legacy_history", addedV2Count: 3 }],
      },
      { ...readback, ...historical.report },
    ),
  );
  assert.throws(
    () =>
      assertCandidateAdditions(
        {
          ...inventory,
          tables: [...inventory.tables, { table: "paideuo_v2_execution_results", addedV2Count: 1 }],
        },
        readback,
      ),
    /Unexpected V2 additions/,
  );
  const args = [
    "--snapshot",
    "a",
    "--candidate",
    "b",
    "--program",
    "c",
    "--shadow",
    "d",
    "--ledger",
    "e",
    "--source-attachments",
    "f",
    "--candidate-attachments",
    "g",
    "--output-dir",
    "h",
  ];
  assert.throws(
    () => parseArgs([...args, "--seal-publication", payload.publicationMaterializationHash]),
    /requires/,
  );
  assert.equal(
    parseArgs([
      ...args,
      "--adopt-identities",
      "--prepare-publication",
      payload.publicationPlanHash,
      "--materialize-executions",
      payload.materializationPreparationHash,
      "--seal-publication",
      payload.publicationMaterializationHash,
    ])["--seal-publication"],
    payload.publicationMaterializationHash,
  );
});

test("historical evidence resolves exact linked rows and detects mutations without disclosing values by default", async () => {
  const { buildLegacyIdentityClaims } = await import("./pmv2-legacy-identity-claims.mjs");
  const { buildCandidatePayload } = await import("./pmv2-candidate-migrate.mjs");
  const { buildPublicationReconciliation } = await import("./pmv2-publication-reconcile.mjs");
  const { readHistoryEvidence } = await import("./pmv2-legacy-history.mjs");
  setup((opts) => {
    const p = buildCandidatePayload(opts.shadow, {
      ledgerHash: buildIdentityLedger(opts.shadow, opts.shadow).manifest.recordHash,
    });
    p.identityClaims = buildLegacyIdentityClaims(opts.sourcePath, p);
    p.publicationPlan = buildPublicationReconciliation(opts.shadow, p);
    const evidence = readHistoryEvidence(opts.sourcePath, p);
    assert.equal(evidence.length, 4);
    assert.deepEqual(evidence, readHistoryEvidence(opts.candidatePath, p));
    const completed = evidence.find((e) => e.id === id(11));
    assert.equal(completed.links.length, 2);
    assert.ok(
      completed.links.every((l) => /^[a-f0-9]{64}$/.test(l.rowHash) && l.values === undefined),
    );
    const values = readHistoryEvidence(opts.sourcePath, p, { includeRows: true }).find(
      (e) => e.id === id(11),
    ).links[0].values;
    assert.deepEqual(values.sequence, ["integer", "9007199254740993"]);
    assert.deepEqual(values.raw, ["blob", "010203"]);
    assert.ok(!evidence.flatMap((e) => e.links).some((l) => [id(34), id(35)].includes(l.recordId)));
    update(
      opts.candidatePath,
      "UPDATE paideuo_google_health_recordings SET sequence=? WHERE id=?",
      9007199254740992n,
      id(36),
    );
    assert.notDeepEqual(evidence, readHistoryEvidence(opts.candidatePath, p));
    update(opts.candidatePath, "DELETE FROM paideuo_workout_completions WHERE id=?", id(33));
    assert.throws(
      () => readHistoryEvidence(opts.candidatePath, p),
      /Historical evidence links changed/,
    );
  });
});

test("semantic evidence graph keeps direct, transitive, other-program and independent records distinct", async () => {
  const { inspectSessionEvidenceGraph } = await import("./pmv2-semantic-evidence.mjs");
  setup((opts) => {
    const add = (path) => {
      const db = new DatabaseSync(path);
      try {
        db.exec(
          "CREATE TABLE paideuo_result_children (id TEXT PRIMARY KEY, parent TEXT, owner TEXT)",
        );
        db.prepare("INSERT INTO _collections VALUES (?,?,?)").run(
          "children",
          "paideuo_result_children",
          JSON.stringify([
            {
              name: "parent",
              type: "relation",
              collectionId: "collection_paideuo_workout_completions",
              maxSelect: 1,
              required: true,
            },
          ]),
        );
        const insert = db.prepare("INSERT INTO paideuo_result_children VALUES (?,?,?)");
        insert.run(id(51), id(33), id(2));
        insert.run(id(52), id(34), id(2));
      } finally {
        db.close();
      }
    };
    add(opts.sourcePath);
    add(opts.candidatePath);
    const first = inspectSessionEvidenceGraph(opts.sourcePath, opts.programId);
    assert.deepEqual(first, inspectSessionEvidenceGraph(opts.candidatePath, opts.programId));
    assert.equal(first.inventory.targetSessions, 4);
    assert.equal(first.inventory.otherSessions, 1);
    assert.equal(first.inventory.targetDirectRows, 2);
    assert.equal(first.inventory.targetTransitiveRows, 1);
    assert.equal(first.inventory.targetDirectLinks, 2);
    assert.equal(first.inventory.otherSessionEvidenceRows, 3);
    assert.deepEqual(first.diagnostics, {});
    assert.ok(first.inventory.independentLegacyRows > 0);
    update(
      opts.candidatePath,
      "UPDATE paideuo_result_children SET owner=? WHERE id=?",
      id(99),
      id(51),
    );
    assert.deepEqual(inspectSessionEvidenceGraph(opts.candidatePath, opts.programId).diagnostics, {
      cross_owner_session_evidence: 1,
    });
    update(
      opts.candidatePath,
      "UPDATE paideuo_result_children SET parent=?,owner=? WHERE id=?",
      id(34),
      id(2),
      id(51),
    );
    assert.notEqual(
      inspectSessionEvidenceGraph(opts.candidatePath, opts.programId).graphHash,
      first.graphHash,
    );
  });
});

test("semantic component evidence checks dated keys, timings, routines and unavailable measurement references", async () => {
  const { inspectComponentEvidence } = await import("./pmv2-semantic-evidence.mjs");
  const { buildCandidatePayload } = await import("./pmv2-candidate-migrate.mjs");
  setup((opts) => {
    const payload = buildCandidatePayload(opts.shadow, {
      ledgerHash: buildIdentityLedger(opts.shadow, opts.shadow).manifest.recordHash,
    });
    const o = payload.occurrences.find((o) => o.mapping.sourceId === id(11));
    // Historical component identities deliberately differ from current authoring.
    const snapshot = JSON.parse(o.source.row.prescription_snapshot);
    snapshot.components = [{ key: "historical", routine: { id: "round", round: 1 } }];
    o.source.row.prescription_snapshot = JSON.stringify(snapshot);
    const db = new DatabaseSync(opts.sourcePath);
    try {
      db.exec(
        "CREATE TABLE paideuo_workout_component_results (id TEXT PRIMARY KEY,session TEXT,component_key TEXT,planned_position INTEGER);" +
          "CREATE TABLE paideuo_session_completions (id TEXT PRIMARY KEY,session TEXT,timing TEXT,aerobic_measurements TEXT,unavailable_measurements TEXT)",
      );
      db.prepare("INSERT INTO paideuo_workout_component_results VALUES (?,?,?,?)").run(
        id(61),
        id(11),
        "historical",
        1,
      );
      db.prepare("INSERT INTO paideuo_session_completions VALUES (?,?,?,?,?)").run(
        id(62),
        id(11),
        JSON.stringify({
          sections: [
            { target: { kind: "component", key: "historical" } },
            { target: { kind: "routine", id: "round", round: 1 } },
          ],
        }),
        JSON.stringify([{ componentKey: "historical" }]),
        JSON.stringify([
          { measurement: { scope: "cue", componentKey: "historical", cueKey: "x" } },
        ]),
      );
    } finally {
      db.close();
    }
    const first = inspectComponentEvidence(opts.sourcePath, payload.occurrences);
    assert.deepEqual(first.diagnostics, {});
    assert.deepEqual(first.totals, {
      componentResultRows: 1,
      componentResultReferences: 1,
      aerobicLogReferences: 1,
      timingComponentReferences: 1,
      timingRoutineReferences: 1,
      unavailableComponentReferences: 1,
    });
    update(
      opts.sourcePath,
      "UPDATE paideuo_workout_component_results SET component_key=? WHERE id=?",
      "squat",
      id(61),
    );
    assert.deepEqual(inspectComponentEvidence(opts.sourcePath, payload.occurrences).diagnostics, {
      unresolved_componentResultReferences: 1,
    });
    update(
      opts.sourcePath,
      "UPDATE paideuo_session_completions SET timing=? WHERE id=?",
      JSON.stringify({ sections: [{ target: { kind: "routine", id: "round", round: 2 } }] }),
      id(62),
    );
    const changed = inspectComponentEvidence(opts.sourcePath, payload.occurrences);
    assert.equal(changed.diagnostics.unresolved_timingRoutineReferences, 1);
    assert.notEqual(changed.referenceHash, first.referenceHash);
  });
});

test("semantic parity requires complete reviewed fingerprints, both storage roots and exclusive flags", async () => {
  const { parseArgs, inspectCandidateSemanticParity } =
    await import("./pmv2-candidate-semantic-parity.mjs");
  const args = [
    "--snapshot",
    "s",
    "--candidate",
    "c",
    "--program",
    "p",
    "--shadow",
    "sh",
    "--ledger",
    "l",
    "--source-attachments",
    "ss",
    "--candidate-attachments",
    "cs",
    "--history-hash",
    "a".repeat(64),
    "--retention-hash",
    "b".repeat(64),
  ];
  assert.equal(parseArgs(args)["--history-hash"], "a".repeat(64));
  assert.throws(() => parseArgs(args.slice(0, -2)), /required/);
  assert.throws(() => parseArgs([...args, "--history-hash", "c".repeat(64)]), /Invalid/);
  assert.throws(() => parseArgs([...args.slice(0, -1), "wrong"]), /required/);
  setup((opts) => {
    assert.throws(
      () =>
        inspectCandidateSemanticParity({
          ...opts,
          reviewedHistoryHash: "a".repeat(64),
          reviewedRetentionHash: "b".repeat(64),
        }),
      /retention evidence mismatch/,
    );
    assert.throws(
      () =>
        inspectCandidateSemanticParity({
          ...opts,
          reviewedHistoryHash: "a".repeat(64),
          reviewedRetentionHash: "b".repeat(64),
          sourceStorage: undefined,
        }),
      /storage roots/,
    );
  });
});

test("dated partition independently rejects a changed original prescription or historical state", async () => {
  const { verifyDatedPartition } = await import("./pmv2-candidate-semantic-parity.mjs");
  const { createHash } = await import("node:crypto");
  const { default: domain } =
    await import("../services/backend/pb_hooks/program-model-v2-domain.cjs");
  const { buildCandidatePayload } = await import("./pmv2-candidate-migrate.mjs");
  const hash = (x) => createHash("sha256").update(domain.serialize(x)).digest("hex");
  setup((opts) => {
    const p = buildCandidatePayload(opts.shadow, {
      ledgerHash: buildIdentityLedger(opts.shadow, opts.shadow).manifest.recordHash,
    });
    const db = new DatabaseSync(opts.candidatePath);
    try {
      db.exec(
        "CREATE TABLE paideuo_v2_published_executions (id TEXT,program TEXT,reservation TEXT,snapshot TEXT);" +
          "CREATE TABLE paideuo_v2_legacy_history (id TEXT,program TEXT,claim TEXT,payload TEXT);" +
          "CREATE TABLE paideuo_v2_legacy_occurrence_evidence (id TEXT,program TEXT,legacy_session_id TEXT,payload TEXT)",
      );
      for (const o of p.occurrences) {
        const s = o.source.row,
          id = s.id,
          snapshot = JSON.parse(s.prescription_snapshot);
        const disposition =
          s.deleted === 1
            ? "suppress_deleted"
            : s.status === "skipped"
              ? "suppress_skipped"
              : s.status === "completed"
                ? "preserve_completed"
                : "preserve_rest";
        db.prepare("INSERT INTO paideuo_v2_legacy_occurrence_evidence VALUES (?,?,?,?)").run(
          id,
          p.programId,
          id,
          JSON.stringify(o),
        );
        db.prepare("INSERT INTO paideuo_v2_legacy_history VALUES (?,?,?,?)").run(
          id,
          p.programId,
          id,
          JSON.stringify({
            executionId: id,
            disposition,
            legacyState: s.deleted === 1 ? "deleted" : s.status,
            originalLocalDate: s.original_date,
            plannedLocalDate: s.scheduled_date,
            archivedSnapshotHash: hash(snapshot),
            componentKeys: snapshot.components.map((c) => c.key),
            executionEnabled: false,
            completionEnabled: false,
            offlineSyncAuthority: "unverified",
          }),
        );
      }
    } finally {
      db.close();
    }
    const verified = verifyDatedPartition(opts.candidatePath, p);
    assert.equal(verified.datedPartitionCount, 4);
    assert.deepEqual(verified.datedDispositions, {
      preserve_completed: 1,
      preserve_rest: 1,
      suppress_skipped: 1,
      suppress_deleted: 1,
    });
    update(
      opts.candidatePath,
      "UPDATE paideuo_v2_legacy_history SET payload=json_set(payload,'$.plannedLocalDate','2027-01-01') WHERE id=?",
      id(11),
    );
    assert.throws(
      () => verifyDatedPartition(opts.candidatePath, p),
      /Historical dated prescription semantics mismatch/,
    );
  });
});

test("semantic audit failures identify the stage without exposing dependency errors or paths", async () => {
  const { describeSemanticAuditFailure, inspectCandidateSemanticParity } =
    await import("./pmv2-candidate-semantic-parity.mjs");
  const secret = "private training data /secret/path";
  const error = Object.assign(new Error(secret), {
    code: "ERR_SQLITE_ERROR",
    stack:
      "Error: " +
      secret +
      "\n    at scan (file:///secret/path/scripts/pmv2-semantic-evidence.mjs:25:31)",
  });
  const diagnostic = describeSemanticAuditFailure(error, "source_evidence_graph");
  assert.deepEqual(diagnostic, {
    stage: "source_evidence_graph",
    reason: "sqlite_error",
    location: "pmv2-semantic-evidence.mjs:25:31",
  });
  assert.ok(!JSON.stringify(diagnostic).includes(secret));
  assert.equal(
    describeSemanticAuditFailure(
      new Error("Unresolved session graph ownership."),
      "source_evidence_graph",
    ).reason,
    "unresolved_session_graph_ownership",
  );
  assert.equal(describeSemanticAuditFailure(new Error(secret), secret).stage, "unknown");
  assert.equal(
    describeSemanticAuditFailure(new SyntaxError(secret), "source_shadow").reason,
    "invalid_json",
  );
  setup((opts) => {
    let stage;
    try {
      inspectCandidateSemanticParity(
        { ...opts, reviewedHistoryHash: "a".repeat(64), reviewedRetentionHash: "b".repeat(64) },
        {
          onStage: (value) => {
            stage = value;
          },
        },
      );
      assert.fail("Expected stale retention hash rejection");
    } catch (error) {
      assert.equal(stage, "retention");
      assert.equal(describeSemanticAuditFailure(error, stage).reason, "audit_assertion");
    }
  });
});

test("semantic graph resolves scheduleless V1 workouts by direct owner without assigning them to the selected program", async () => {
  const { inspectSessionEvidenceGraph } = await import("./pmv2-semantic-evidence.mjs");
  setup((opts) => {
    const seed = (path) => {
      const db = new DatabaseSync(path);
      try {
        db.exec("ALTER TABLE paideuo_scheduled_sessions ADD COLUMN owner TEXT DEFAULT ''");
        const declaration = db
          .prepare("SELECT fields FROM _collections WHERE name='paideuo_scheduled_sessions'")
          .get();
        const fields = JSON.parse(declaration.fields);
        fields[0].required = false;
        fields.push({
          name: "owner",
          type: "relation",
          collectionId: "collection_paideuo_users",
          maxSelect: 1,
          required: false,
        });
        db.prepare("UPDATE _collections SET fields=? WHERE name='paideuo_scheduled_sessions'").run(
          JSON.stringify(fields),
        );
        const fieldsOfSession = db
          .prepare("PRAGMA table_info(paideuo_scheduled_sessions)")
          .all()
          .map((c) => c.name);
        const old = db.prepare("SELECT * FROM paideuo_scheduled_sessions WHERE id=?").get(id(11));
        const insert = db.prepare(
          "INSERT INTO paideuo_scheduled_sessions (" +
            fieldsOfSession.join(",") +
            ") VALUES (" +
            fieldsOfSession.map(() => "?").join(",") +
            ")",
        );
        insert.run(
          ...fieldsOfSession.map((k) => ({ ...old, id: id(70), schedule: "", owner: id(2) })[k]),
        );
        db.prepare("INSERT INTO paideuo_workout_completions VALUES (?,?,?)").run(
          id(71),
          id(70),
          "{}",
        );
        db.exec("CREATE TABLE paideuo_manual_evidence_children (id TEXT PRIMARY KEY,parent TEXT)");
        db.prepare("INSERT INTO _collections VALUES (?,?,?)").run(
          "manual_child",
          "paideuo_manual_evidence_children",
          JSON.stringify([
            {
              name: "parent",
              type: "relation",
              collectionId: "collection_paideuo_workout_completions",
              maxSelect: 1,
              required: true,
            },
          ]),
        );
        db.prepare("INSERT INTO paideuo_manual_evidence_children VALUES (?,?)").run(id(72), id(71));
      } finally {
        db.close();
      }
    };
    seed(opts.sourcePath);
    seed(opts.candidatePath);
    const source = inspectSessionEvidenceGraph(opts.sourcePath, opts.programId);
    assert.deepEqual(source, inspectSessionEvidenceGraph(opts.candidatePath, opts.programId));
    assert.equal(source.inventory.targetSessions, 4);
    assert.equal(source.inventory.targetDirectLinks, 2);
    assert.equal(source.inventory.otherSessions, 1);
    assert.equal(source.inventory.standaloneSessions, 1);
    assert.equal(source.inventory.standaloneSessionEvidenceRows, 2);
    assert.deepEqual(source.diagnostics, {});
    // No fallback to direct ownership for an invalid nonempty schedule.
    update(
      opts.candidatePath,
      "UPDATE paideuo_scheduled_sessions SET schedule=? WHERE id=?",
      id(99),
      id(70),
    );
    assert.throws(
      () => inspectSessionEvidenceGraph(opts.candidatePath, opts.programId),
      /Unresolved legacy graph relation/,
    );
    update(
      opts.candidatePath,
      "UPDATE paideuo_scheduled_sessions SET schedule='',owner='' WHERE id=?",
      id(70),
    );
    assert.throws(
      () => inspectSessionEvidenceGraph(opts.candidatePath, opts.programId),
      /Unresolved session graph ownership/,
    );
    update(
      opts.candidatePath,
      "UPDATE paideuo_scheduled_sessions SET owner=? WHERE id=?",
      id(99),
      id(70),
    );
    assert.throws(
      () => inspectSessionEvidenceGraph(opts.candidatePath, opts.programId),
      /Unresolved legacy graph relation/,
    );
    // Standalone ownership cannot override the selected program's owner.
    update(
      opts.candidatePath,
      "UPDATE paideuo_scheduled_sessions SET owner=? WHERE id=?",
      id(2),
      id(70),
    );
    update(
      opts.candidatePath,
      "UPDATE paideuo_scheduled_sessions SET schedule=? WHERE id=?",
      id(3),
      id(70),
    );
    const reassigned = inspectSessionEvidenceGraph(opts.candidatePath, opts.programId);
    assert.equal(reassigned.inventory.targetSessions, 5);
    assert.notEqual(reassigned.graphHash, source.graphHash);
  });
});

test("declared JSON inventory preserves raw numeric tokens and distinguishes absent, null and ambiguous values", async () => {
  const { inspectDeclaredJson } = await import("./pmv2-candidate-json-cue-parity.mjs");
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      "CREATE TABLE _collections(name TEXT,fields TEXT); CREATE TABLE paideuo_example(id TEXT,value TEXT)",
    );
    db.prepare("INSERT INTO _collections VALUES (?,?)").run(
      "paideuo_example",
      JSON.stringify([{ name: "value", type: "json" }]),
    );
    for (const [i, value] of [
      null,
      "",
      "null",
      "{}",
      "[]",
      '{"a":1,"a":2}',
      '{"value":9007199254740993}',
      "invalid",
    ].entries())
      db.prepare("INSERT INTO paideuo_example VALUES (?,?)").run(String(i), value);
    const report = inspectDeclaredJson(db);
    assert.equal(report.totals.cells, 8);
    assert.equal(report.totals.absent, 2);
    assert.equal(report.totals.nullValues, 1);
    assert.equal(report.totals.duplicateKeyCells, 1);
    assert.equal(report.totals.unsafeNumericCells, 1);
    assert.equal(report.totals.invalidCells, 1);
    db.prepare("UPDATE paideuo_example SET value=? WHERE id='6'").run('{"value":9007199254740992}');
    assert.notEqual(inspectDeclaredJson(db).jsonInventoryHash, report.jsonInventoryHash);
  } finally {
    db.close();
  }
});

test("historical cue audit preserves zero, reached timing, unavailable and unknown states", async () => {
  const { evaluateCueEvidence, parseArgs: cueArgs } =
    await import("./pmv2-candidate-json-cue-parity.mjs");
  const prescription = {
    sessionType: "conditioning",
    requiredMeasurements: ["heart_rate"],
    components: [
      {
        key: "bike",
        name: "Bike",
        classification: "aerobic",
        samplingProtocol: {
          kind: "cycling_continuous",
          requiredCueMeasurements: ["watts", "talk"],
        },
      },
    ],
  };
  const completion = {
    timing: {
      sections: [
        {
          target: { kind: "component", key: "bike" },
          startedAt: 1000,
          stoppedAt: 901000,
          activeDurationMs: 600000,
        },
      ],
    },
    aerobicMeasurements: [
      {
        componentKey: "bike",
        protocol: { kind: "cycling_continuous" },
        samples: [{ elapsedSeconds: 310, cueSeconds: 300, watts: 0, talk: "POS" }],
      },
    ],
    unavailableMeasurements: [
      {
        measurement: { scope: "cue", componentKey: "bike", cueKey: "elapsed:600", field: "talk" },
        reason: "Unavailable",
      },
    ],
  };
  const input = { prescription, status: "completed", completion, componentResults: [] };
  const report = evaluateCueEvidence(input);
  assert.deepEqual(report.diagnostics, {});
  assert.equal(report.totals.reachedCues, 4);
  assert.equal(report.totals.recordedCues, 2);
  assert.equal(report.totals.missingCues, 1);
  assert.equal(report.totals.unavailableCues, 1);
  assert.equal(report.totals.unknownRequiredMeasurements, 1);
  const changed = structuredClone(input);
  changed.completion.aerobicMeasurements[0].samples[0].watts = null;
  assert.notEqual(evaluateCueEvidence(changed).outcomeHash, report.outcomeHash);
  changed.completion.unavailableMeasurements[0].measurement.cueKey = "elapsed:900";
  assert.equal(evaluateCueEvidence(changed).diagnostics.unresolved_unavailable_measurement, 1);
  const unknown = evaluateCueEvidence({ ...input, completion: null });
  assert.equal(unknown.totals.indeterminateComponents, 1);
  assert.equal(unknown.totals.reachedCues, 0);
  assert.throws(() => cueArgs([]), /runtime parity hash required/);
});
