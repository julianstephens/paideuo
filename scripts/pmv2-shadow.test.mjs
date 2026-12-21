import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildShadow, inspectShadow, parseShadowArgs } from "./pmv2-shadow.mjs";
import domain from "../services/backend/pb_hooks/program-model-v2-domain.cjs";

const id = (n) => String(n).padStart(15, "0");
const fixture = () => {
  const program = { id: id(1), owner: id(2), name: "GPP" };
  const schedule = {
    id: id(3),
    program: program.id,
    start_date: "2026-11-30",
    timezone: "America/New_York",
  };
  const blocks = [
    { id: id(4), program: program.id, position: 1, duration_weeks: 2 },
    { id: id(5), program: program.id, position: 2, duration_weeks: 1 },
  ];
  const weeks = [
    { id: id(6), block: id(4), position: 1, week_type: "normal" },
    { id: id(7), block: id(4), position: 2, week_type: "recovery" },
    { id: id(8), block: id(5), position: 1, week_type: "normal" },
  ];
  const slots = [{ id: id(9), block: id(4), weekday: 1, position: 1 }];
  const prescriptions = [
    { id: id(10), program_week: id(6), slot: id(9), session_type: "strength" },
    { id: id(11), program_week: id(7), slot: id(9), session_type: "rest" },
  ];
  const components = [{ id: id(12), prescription: id(10), position: 1, targets: '{"sets":3}' }];
  const base = {
    schedule: schedule.id,
    source_prescription_id: id(10),
    source_attribution: JSON.stringify({ weekId: id(6), blockId: id(4), weekPosition: 1 }),
    original_date: "2026-11-30",
    program_date: "2026-12-01",
    scheduled_date: "2026-12-02",
    slot_position: 1,
    prescription_snapshot: JSON.stringify({
      title: "Squat",
      sessionType: "strength",
      components: [{ id: id(12), targets: { sets: 3 } }],
    }),
    status: "completed",
    deleted: 0,
    manually_moved: 1,
    manually_edited: 1,
    source_removal_acknowledged: 0,
  };
  const sessions = [
    { ...base, id: id(13) },
    {
      ...base,
      id: id(14),
      source_prescription_id: id(11),
      original_date: "2026-12-07",
      program_date: "2026-12-07",
      scheduled_date: "2026-12-07",
      status: "planned",
      source_attribution: JSON.stringify({ weekId: id(7), blockId: id(4) }),
      prescription_snapshot: '{"title":"Rest","sessionType":"rest"}',
    },
    {
      ...base,
      id: id(15),
      source_prescription_id: id(99),
      status: "skipped",
      source_removal_acknowledged: 1,
    },
    { ...base, id: id(16), source_prescription_id: id(98), status: "planned", deleted: 1 },
    // Extant occurrence whose source was removed and explicitly retained.
    {
      ...base,
      id: id(17),
      source_prescription_id: id(97),
      status: "planned",
      source_removal_acknowledged: 1,
    },
  ];
  return { program, schedule, blocks, weeks, slots, prescriptions, components, sessions };
};

test("canonical shadow preserves block/week boundaries and every dated identity", () => {
  const f = fixture(),
    result = buildShadow(f);
  assert.equal(domain.validateModelGraph(result.model), true);
  assert.equal(result.model.cycles[0].durationDays, 21);
  assert.deepEqual(
    result.model.instances
      .filter((i) => i.cycleKey.startsWith("legacy-week"))
      .map((i) => [i.startRelativeDay, i.endRelativeDayExclusive]),
    [
      [1, 8],
      [8, 15],
      [15, 22],
    ],
  );
  assert.equal(result.sourceSessionCount, 5);
  assert.equal(result.mappedSessionCount, 5);
  assert.deepEqual(
    result.mappings.sessions.map((m) => m.executionId),
    f.sessions.map((r) => r.id),
  );
  assert.deepEqual(
    result.mappings.sessions.map((m) => m.disposition),
    [
      "historical_snapshot",
      "dated_snapshot",
      "retained_skipped",
      "retained_tombstone",
      "dated_snapshot",
    ],
  );
  assert.equal(result.model.contributions.length, 3);
  const completed = result.model.contributions[0];
  assert.equal(completed.originalLocalDate, "2026-11-30");
  assert.equal(completed.plannedLocalDate, "2026-12-02");
  assert.equal(result.mappings.sessions[0].programLocalDate, "2026-12-01");
  assert.deepEqual(completed.prescriptionSnapshot, JSON.parse(f.sessions[0].prescription_snapshot));
  assert.deepEqual(result.source.sessions[0].row, f.sessions[0]);
  assert.equal(result.model.relativeDays.length, 0);
  assert.deepEqual(result.conflicts, []);
  for (const flag of [
    "importable",
    "executionEnabled",
    "completionEnabled",
    "parityVerified",
    "productionCutoverAllowed",
  ])
    assert.equal(result[flag], false);
});
test("data changes affect the shadow hash; stable row identities and row order do not", () => {
  const f = fixture(),
    a = buildShadow(f);
  assert.deepEqual(
    buildShadow({ ...f, sessions: [...f.sessions].reverse(), blocks: [...f.blocks].reverse() }),
    a,
  );
  const changed = buildShadow({
    ...f,
    sessions: f.sessions.map((r) => (r.id === id(13) ? { ...r, scheduled_date: "2026-12-03" } : r)),
  });
  assert.notEqual(changed.shadowHash, a.shadowHash);
  assert.equal(changed.mappings.sessions[0].executionId, a.mappings.sessions[0].executionId);
  assert.equal(
    changed.mappings.sessions[0].contributionIdentity,
    a.mappings.sessions[0].contributionIdentity,
  );
  const added = buildShadow({
    ...f,
    sessions: [
      ...f.sessions,
      {
        ...f.sessions[0],
        id: id(50),
        source_prescription_id: id(51),
        source_removal_acknowledged: 1,
        original_date: "2026-11-29",
      },
    ],
  });
  assert.equal(
    added.mappings.sessions.find((m) => m.sourceId === id(13)).contributionIdentity,
    a.mappings.sessions[0].contributionIdentity,
  );
});
test("unresolved source, malformed snapshots and out-of-bounds definitions remain visible", () => {
  const f = fixture();
  f.sessions[0].prescription_snapshot = "{";
  f.sessions[4].source_removal_acknowledged = 0;
  f.weeks.push({ id: id(30), block: id(4), position: 3, week_type: "normal" });
  const result = buildShadow(f);
  assert.equal(result.mappedSessionCount, 5);
  assert.equal(result.mappings.sessions[0].disposition, "unresolved");
  assert.equal(result.source.sessions[0].row.prescription_snapshot, "{");
  assert.ok(result.conflicts.some((c) => c.code === "week_outside_current_block"));
  assert.ok(result.conflicts.some((c) => c.code === "missing_unacknowledged_source_prescription"));
  assert.ok(result.conflicts.some((c) => c.code === "invalid_dated_session"));
  assert.equal(result.productionCutoverAllowed, false);
});
test("read-only SQLite conversion scopes source records and leaves copied bytes unchanged", () => {
  const dir = mkdtempSync(join(tmpdir(), "pmv2-shadow-")),
    path = join(dir, "copy.db");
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
    for (const [table, rows] of Object.entries(tables)) {
      const names = Object.keys(rows[0]);
      db.exec(
        `CREATE TABLE paideuo_${table} (${names.map((k) => (k === "id" ? "id TEXT PRIMARY KEY" : k)).join(",")})`,
      );
      const insert = db.prepare(
        `INSERT INTO paideuo_${table} VALUES (${names.map(() => "?").join(",")})`,
      );
      for (const row of rows) insert.run(...names.map((k) => row[k]));
    }
    db.prepare("INSERT INTO paideuo_programs VALUES (?,?,?)").run(id(40), id(41), "Foreign");
    db.prepare("INSERT INTO paideuo_blocks VALUES (?,?,?,?)").run(id(42), id(40), 1, 1);
    db.prepare(
      "INSERT INTO paideuo_scheduled_sessions VALUES (" +
        Object.keys(f.sessions[0])
          .map(() => "?")
          .join(",") +
        ")",
    ).run(...Object.values({ ...f.sessions[0], id: id(43), schedule: id(44) }));
    db.close();
    const before = readFileSync(path);
    const result = inspectShadow(path, f.program.id);
    assert.equal(result.source.blocks.length, 2);
    assert.equal(result.source.sessions.length, 5);
    assert.deepEqual(readFileSync(path), before);
    assert.equal(result.shadowHash, inspectShadow(path, f.program.id).shadowHash);
    assert.throws(() => inspectShadow(path, id(40)), /one owned program and schedule/);
    assert.throws(() => inspectShadow(path + "-missing", f.program.id));
    assert.throws(() => parseShadowArgs(["--snapshot", path]), /Usage/);
  } finally {
    if (db.isOpen) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
