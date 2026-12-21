import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, readFileSync, statSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import domain from "../services/backend/pb_hooks/program-model-v2-domain.cjs";
import { buildShadow, inspectShadow } from "./pmv2-shadow.mjs";
import { buildAuthoringShadow, currentPrescriptionSnapshot } from "./pmv2-shadow-authoring.mjs";
import {
  compareShadow,
  buildIdentityLedger,
  persistIdentityLedger,
  verifyIdentityLedger,
  parseArgs,
} from "./pmv2-shadow-reconcile.mjs";

import { id, fixture } from "./pmv2-shadow-test-fixture.mjs";
const hash = (x) => createHash("sha256").update(domain.serialize(x)).digest("hex");
test("current authoring uses canonical week-relative bindings and preserves historical snapshots separately", () => {
  const f = fixture(),
    shadow = buildShadow(f),
    a = buildAuthoringShadow(shadow);
  assert.equal(domain.validateModelGraph(a.model), true);
  assert.deepEqual(a.conflicts, []);
  assert.equal(a.model.tracks.length, 1);
  assert.equal(a.model.tracks[0].temporalBasis, "cycle_relative");
  assert.equal(a.model.relativeDays.length, 2);
  assert.equal(a.model.relativeDays.find((d) => d.dayIndex === 3).kind, "rest");
  assert.equal(a.model.relativeDays.find((d) => d.dayIndex === 3).protectedRest, false);
  assert.equal(a.model.relativeDays.find((d) => d.dayIndex === 1).prescriptions.length, 2);
  assert.equal(a.model.contributions.length, 0);
  assert.equal(a.sourceMappings[0].componentKeys[0].sourceComponentId, id(10));
  assert.equal(a.sourceMappings[0].componentKeys[0].componentKey, "squat");
  assert.equal(a.model.tracks[0].prescriptionRules[0].snapshot.plannedDurationMin, 0);
  assert.equal(shadow.model.contributions[0].prescriptionSnapshot.title, "Historical squat");
  assert.equal(a.relations.find((x) => x.executionId === id(11)).snapshotEqual, false);
  assert.equal(
    a.relations.find((x) => x.executionId === id(16)).disposition,
    "historical_or_tombstone",
  );
  assert.equal(compareShadow(shadow, shadow).report.identityLedgerEligible, true);
});
test("resealed artifacts, omitted records and source field drift cannot pass reconciliation", () => {
  const f = fixture(),
    fresh = buildShadow(f);
  const forged = structuredClone(fresh);
  forged.mappings.sessions[0].executionId = id(99);
  const { shadowHash: _, ...body } = forged;
  forged.shadowHash = hash(body);
  assert.equal(compareShadow(fresh, forged).report.artifactMatches, false);
  assert.throws(() => buildIdentityLedger(fresh, forged), /prohibit/);
  const missing = structuredClone(fresh);
  missing.source.sessions.pop();
  assert.equal(compareShadow(fresh, missing).report.differences[0].code, "missing_source_row");
  const changed = buildShadow({
    ...f,
    sessions: f.sessions.map((r) => (r.id === id(11) ? { ...r, scheduled_date: "2026-12-03" } : r)),
  });
  const report = compareShadow(changed, fresh).report;
  assert.equal(report.sourceRowParity, false);
  assert.deepEqual(report.differences.find((d) => d.identity === id(11)).fields, [
    "scheduled_date",
  ]);
});
test("unexplained current planned drift and missing authored occurrences block persistence", () => {
  const f = fixture();
  f.sessions[1].prescription_snapshot = '{"title":"Unacknowledged edit"}';
  let shadow = buildShadow(f),
    report = compareShadow(shadow, shadow).report;
  assert.ok(report.conflicts.some((c) => c.code === "planned_source_snapshot_drift"));
  assert.equal(report.identityLedgerEligible, false);
  f.sessions[1].manually_edited = 1;
  shadow = buildShadow(f);
  assert.equal(compareShadow(shadow, shadow).report.identityLedgerEligible, true);
  f.sessions.pop();
  f.sessions.pop(); // remove the current mobility row, leaving its source
  shadow = buildShadow(f);
  report = compareShadow(shadow, shadow).report;
  assert.ok(report.conflicts.some((c) => c.code === "current_prescription_without_dated_row"));
  assert.equal(report.identityLedgerEligible, false);
});
test("separate SQLite ledger persists exact identities, is immutable by default and fails reread on tampering", () => {
  const dir = mkdtempSync(join(tmpdir(), "pmv2-ledger-")),
    path = join(dir, "ledger.db");
  try {
    const f = fixture(),
      shadow = buildShadow(f),
      expected = buildIdentityLedger(shadow, shadow);
    const written = persistIdentityLedger(path, expected);
    assert.equal(written.ledgerVerified, true);
    assert.equal(written.productionCutoverAllowed, false);
    if (process.platform !== "win32") assert.equal(statSync(path).mode & 0o777, 0o600);
    const before = readFileSync(path);
    assert.throws(() => persistIdentityLedger(path, expected), /EEXIST/);
    assert.deepEqual(readFileSync(path), before);
    if (process.platform !== "win32") {
      const link = join(dir, "link.db");
      symlinkSync(path, link);
      assert.throws(() => persistIdentityLedger(link, expected), /EEXIST/);
    }
    assert.deepEqual(verifyIdentityLedger(path, expected), written);
    const db = new DatabaseSync(path);
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM ledger_records WHERE kind='session_mapping'").get().n,
      f.sessions.length,
    );
    const tombstone = JSON.parse(
      db
        .prepare("SELECT payload FROM ledger_records WHERE kind='session_mapping' AND identity=?")
        .get(id(16)).payload,
    );
    assert.equal(tombstone.executionId, id(16));
    assert.equal(tombstone.contributionIdentity, null);
    db.prepare("DELETE FROM ledger_records WHERE kind='session_mapping' AND identity=?").run(
      id(16),
    );
    db.close();
    assert.throws(() => verifyIdentityLedger(path, expected), /record set/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("full disposable source-to-ledger rehearsal preserves source bytes and rejects stale copies", () => {
  const dir = mkdtempSync(join(tmpdir(), "pmv2-reconcile-")),
    path = join(dir, "source.db"),
    ledger = join(dir, "ledger.db");
  const f = fixture(),
    db = new DatabaseSync(path);
  try {
    const tables = {
      programs: [f.program],
      program_schedules: [f.schedule],
      blocks: f.blocks,
      program_weeks: f.weeks,
      session_slots: f.slots,
      session_prescriptions: f.prescriptions,
      training_components: f.components,
      scheduled_sessions: f.sessions,
    };
    for (const [table, records] of Object.entries(tables)) {
      const keys = Object.keys(records[0]);
      db.exec(
        `CREATE TABLE paideuo_${table} (${keys.map((k) => (k === "id" ? "id TEXT PRIMARY KEY" : k)).join(",")})`,
      );
      const insert = db.prepare(
        `INSERT INTO paideuo_${table} VALUES (${keys.map(() => "?").join(",")})`,
      );
      for (const row of records) insert.run(...keys.map((k) => row[k]));
    }
    db.close();
    const before = readFileSync(path),
      fresh = inspectShadow(path, id(1));
    const expected = buildIdentityLedger(fresh, fresh);
    assert.throws(() => persistIdentityLedger(path, expected), /EEXIST/);
    persistIdentityLedger(ledger, expected);
    assert.deepEqual(readFileSync(path), before);
    const changedDb = new DatabaseSync(path);
    changedDb
      .prepare("UPDATE paideuo_scheduled_sessions SET scheduled_date=? WHERE id=?")
      .run("2026-12-03", id(11));
    changedDb.close();
    const changed = inspectShadow(path, id(1));
    assert.equal(compareShadow(changed, fresh).report.identityLedgerEligible, false);
    assert.throws(
      () => verifyIdentityLedger(ledger, buildIdentityLedger(changed, changed)),
      /manifest mismatch/,
    );
    assert.throws(
      () =>
        parseArgs([
          "--snapshot",
          path,
          "--program",
          id(1),
          "--shadow",
          "shadow.json",
          "--write-ledger",
          ledger,
          "--verify-ledger",
          ledger,
        ]),
      /Usage/,
    );
  } finally {
    if (db.isOpen) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sparse historical maximum and RPE fields retain V1 unspecified semantics", () => {
  const f = fixture(),
    p = { ...f.prescriptions[0] },
    c = { ...f.components[0] };
  delete p.duration_max_specified;
  delete p.planned_duration_max;
  delete p.planned_rpe_min;
  delete p.planned_rpe_max;
  delete c.duration_max_specified;
  delete c.duration_max;
  const snapshot = currentPrescriptionSnapshot(p, [c]);
  assert.equal(snapshot.plannedDurationMax, null);
  assert.equal(snapshot.plannedRpeMin, null);
  assert.equal(snapshot.plannedRpeMax, null);
  assert.equal(snapshot.components[0].durationMax, null);
  assert.equal(
    currentPrescriptionSnapshot({ ...p, duration_max_specified: 0, planned_duration_max: null }, [])
      .plannedDurationMax,
    null,
  );
  assert.equal(
    currentPrescriptionSnapshot({ ...p, duration_max_specified: 1, planned_duration_max: 0 }, [])
      .plannedDurationMax,
    0,
  );
  assert.throws(
    () => currentPrescriptionSnapshot({ ...p, duration_max_specified: 1 }, []),
    /planned_duration_max/,
  );
  assert.throws(
    () => currentPrescriptionSnapshot({ ...p, planned_duration_max: 60 }, []),
    /duration_max_specified/,
  );
  assert.throws(
    () => currentPrescriptionSnapshot({ ...p, planned_rpe_min: "8" }, []),
    /planned_rpe_min/,
  );
  assert.throws(
    () => currentPrescriptionSnapshot({ ...p, planned_rpe_max: -1 }, []),
    /planned_rpe_max/,
  );
  assert.throws(
    () => currentPrescriptionSnapshot(p, [{ ...c, duration_max_specified: 1 }]),
    /duration_max/,
  );
});
