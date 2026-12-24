/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
global.$security = { sha256: (v) => createHash("sha256").update(v).digest("hex") };
global.ApiError = class extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
};
global.__hooks = __dirname;
const { makePatterns, parity } = require("./program-model-v2-record-conversion.cjs");
const evidence = require("./program-model-v2-recorded-workouts.cjs");
const p = {
  title: "Strength",
  sessionType: "strength",
  description: "Description",
  notes: "",
  plannedDurationMin: 20,
  plannedDurationMax: null,
  plannedIntensity: null,
  components: [
    {
      key: "source",
      name: "Pull-up",
      instructions: "",
      durationMin: null,
      classification: "strength",
      targets: { sets: 3, reps: "5" },
    },
  ],
};
test("native recording retains observed completion and does not invent timing or expose evidence", () => {
  const value = {
    id: "workout",
    programId: "program",
    owner: "owner",
    timezone: "America/New_York",
    scheduledDate: "2026-12-14",
    originalDate: "2026-12-14",
    manuallyMoved: false,
    status: "completed",
    prescription: p,
    completion: {
      completedDate: "2026-12-14",
      actualDurationMin: null,
      sessionRpe: null,
      notes: "Actual notes",
    },
    componentResults: [],
    evidence: { privateField: "not a device attempt" },
  };
  const fields = {
    record: JSON.stringify(value),
    owner: "owner",
    record_hash: evidence.digest(value),
  };
  const row = { id: value.id, getString: (k) => fields[k] };
  const db = { hasTable: () => true, findRecordsByFilter: () => [row] };
  const [result] = evidence.read(db, "program", "owner", "GPP");
  assert.equal(result.id, "v2-runtime:workout");
  assert.deepEqual(result.completion, value.completion);
  assert.equal(result.evidence, undefined);
  assert.throws(() => evidence.read(db, "program", "other", "GPP"), /reconciliation/);
  assert.throws(
    () => evidence.read(db, "program", "owner", "GPP", new Set(["workout"])),
    /reconciliation/,
  );
  // Independent historical observations remain visible when the selected
  // plan is valid but its future execution contract is unsupported.
  const reader = require("./program-model-v2-native-read.cjs");
  const calendar = require("./program-model-v2-native-calendar.cjs");
  const priorRead = reader.read;
  const priorReady = reader.ready;
  const program = {
    id: "program",
    getString: (k) => ({ name: "GPP", owner: "owner" })[k] ?? "",
  };
  const authority = { getString: (k) => (k === "program" ? "program" : "") };
  const calendarDb = {
    hasTable: (table) => table === evidence.table,
    findCollectionByNameOrId: (name) => ({ name }),
    findRecordsByFilter: (table) =>
      table === evidence.table ? [row] : table === "paideuo_programs" ? [program] : [authority],
  };
  try {
    reader.read = () => ({ plan: { items: [{ executionId: "future" }] } });
    reader.ready = () => null;
    assert.deepEqual(calendar.read(calendarDb, { owner: "owner" }), [result]);
    fields.record_hash = "tampered";
    assert.throws(() => calendar.read(calendarDb, { owner: "owner" }), /reconciliation/);
  } finally {
    reader.read = priorRead;
    reader.ready = priorReady;
  }
  fields.record_hash = "tampered";
  assert.throws(() => evidence.read(db, "program", "owner", "GPP"), /reconciliation/);
});
test("rest conversion protects all seven days and refuses completion deletion", () => {
  const days = Array.from({ length: 7 }, (_, i) => ({
    date: "2026-12-" + (21 + i),
    kind: "training",
  }));
  const ws = {
    cycles: [
      {
        phaseKey: "phase",
        cycleName: "Cycle",
        days,
        startLocalDate: days[0].date,
        endLocalDate: days[6].date,
      },
    ],
  };
  const args = [ws, [], [], "2026-12-21", "2026-12-27"];
  const [phase] = makePatterns(...args);
  assert.equal(phase.days.length, 7);
  assert.ok(phase.days.every((d) => d.kind === "rest" && d.protectedRest && !d.workouts.length));
  assert.throws(
    () =>
      makePatterns(
        ws,
        [],
        [{ scheduledDate: days[0].date, status: "completed" }],
        ...args.slice(3),
      ),
    /completed evidence/,
  );
});
test("prescription parity ignores regenerated identity but detects changed targets and dates", () => {
  const planned = [{ date: "2026-12-14", prescription: p }];
  const candidate = {
    plannedLocalDate: "2026-12-14",
    members: [{ prescriptionSnapshot: { ...p, components: [{ ...p.components[0], key: "new" }] } }],
  };
  parity(planned, [candidate]);
  assert.throws(
    () => parity(planned, [{ ...candidate, plannedLocalDate: "2026-12-15" }]),
    /parity/,
  );
  candidate.members[0].prescriptionSnapshot.components[0].targets = { sets: 1, reps: "5" };
  assert.throws(() => parity(planned, [candidate]), /parity/);
});
