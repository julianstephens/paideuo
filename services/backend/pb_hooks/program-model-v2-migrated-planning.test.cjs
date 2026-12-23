/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");

// PocketBase loads .js hooks as CommonJS, unlike Node in this ESM package.
// Compile the actual hook using the same approach as the imports tests.
const filename = path.join(__dirname, "metrics.js");
const metricsModule = new Module(filename);
metricsModule.filename = filename;
metricsModule.paths = Module._nodeModulePaths(__dirname);
metricsModule._compile(fs.readFileSync(filename, "utf8"), filename);
const { migratedSourceGroups } = metricsModule.exports;
const { reader } = require("./program-model-v2-calendar-read.cjs");
const row = (id, fields) => ({
  id,
  getString: (key) => fields[key] ?? "",
  getInt: (key) => fields[key] ?? 0,
});

test("migrated reports assign sealed workouts by V2 cycle while retaining historical source links", () => {
  const db = {
    findRecordsByFilter(table) {
      if (table === "paideuo_blocks") return [row("b", { name: "Base", duration_weeks: 2 })];
      return [row("w1", { block: "b", position: 1 }), row("w2", { block: "b", position: 2 })];
    },
  };
  const workspace = {
    anchor: { startLocalDate: "2026-12-01", endLocalDate: "2026-12-14" },
    cycles: [
      {
        key: "legacy-week-w1-instance",
        phaseKey: "legacy-block-b-instance",
        startLocalDate: "2026-12-01",
        endLocalDate: "2026-12-07",
        assignments: [],
      },
      {
        key: "legacy-week-w2-instance",
        phaseKey: "legacy-block-b-instance",
        startLocalDate: "2026-12-08",
        endLocalDate: "2026-12-14",
        assignments: [{ executionId: "live" }],
      },
    ],
  };
  const history = {
    id: "v2-history:old",
    scheduledDate: "2026-12-08",
    source: { blockId: "b", weekId: "w1" },
  };
  const runtime = {
    id: "v2-runtime:live",
    scheduledDate: "2026-12-08",
    source: { blockId: "b", weekId: "w1" },
  };
  const result = migratedSourceGroups(db, "program", workspace, [history, runtime]);
  const block = result.blocks.get("b");
  assert.deepEqual(block.weeks.get("w1").sessions, [history]);
  assert.deepEqual(block.weeks.get("w2").sessions, [runtime]);
  assert.equal(block.sessions.length, 2);
  assert.deepEqual(result.window, { start: "2026-12-01", end: "2026-12-14" });
});

test("pre-cutover schemas expose no migrated planning and preserve V1 projection", () => {
  const db = {
    findCollectionByNameOrId() {
      throw new Error("not installed");
    },
  };
  const migration = reader(db, "owner");
  assert.deepEqual(migration.planning(), []);
  assert.equal(migration.activated("program"), false);
  const base = { id: "original" };
  assert.equal(migration.project({}, base), base);
});

test("annual read includes an audited migrated lane even without a native calendar execution", () => {
  const { read } = require("./program-model-v2-annual-plan.cjs");
  const db = {
    findCollectionByNameOrId() {
      throw new Error("native schema not installed");
    },
  };
  const workspace = {
    programId: "migrated",
    anchor: { startLocalDate: "2026-12-01", endLocalDate: "2026-12-07" },
    cycles: [
      {
        key: "week",
        phaseKey: "block",
        phaseName: "Base",
        startLocalDate: "2026-12-01",
        endLocalDate: "2026-12-07",
        days: Array.from({ length: 7 }, (_, index) => ({ protectedRest: index === 2 })),
        assignments: [{ executionId: "live", trackName: "Strength" }],
      },
    ],
  };
  const annual = read(db, "owner", "2026-01-01", "2026-12-31", [
    { programId: "migrated", name: "GPP", workspace },
  ]);
  assert.equal(annual.programs.length, 1);
  assert.equal(annual.programs[0].cycles[0].executionCount, 1);
  assert.equal(annual.programs[0].cycles[0].protectedRestDays, 1);
  // Migrated workload is read from the retained partition, not emitted again as native sessions.
  assert.deepEqual(annual.sessions, []);
});
