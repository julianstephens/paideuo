/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { project } = require("./program-model-v2-annual-plan.cjs");
test("annual projection retains arbitrary cross-year cycles, original ordinal, rest and unique executions", () => {
  const make = (key, startLocalDate, endLocalDate, length) => ({
    key,
    phaseKey: "base",
    phaseName: "Base",
    startLocalDate,
    endLocalDate,
    days: Array.from({ length }, (_, i) => ({ protectedRest: i === 2 })),
    assignments: [
      { executionId: key + "-workout", trackName: "Strength" },
      { executionId: key + "-workout", trackName: "Climbing" },
    ],
  });
  const workspace = {
    programId: "program",
    anchor: { startLocalDate: "2026-12-18", endLocalDate: "2027-01-04" },
    cycles: [
      make("one", "2026-12-18", "2026-12-26", 9),
      make("two", "2026-12-27", "2027-01-04", 9),
    ],
  };
  const result = project(workspace, "Capacity", "2027-01-01", "2027-12-31");
  assert.deepEqual(result.cycles, [
    {
      id: "two",
      phaseId: "base",
      phaseName: "Base",
      ordinal: 2,
      start: "2026-12-27",
      end: "2027-01-04",
      dayCount: 9,
      protectedRestDays: 1,
      trackNames: ["Climbing", "Strength"],
      executionCount: 1,
    },
  ]);
  assert.equal(project(workspace, "Capacity", "2028-01-01", "2028-12-31"), null);
});

test("annual planning audits the native selection once and only retains workload sessions when requested", (t) => {
  const calendar = require("./program-model-v2-native-calendar.cjs");
  const matrix = require("./program-model-v2-published-workspace.cjs");
  const { read } = require("./program-model-v2-annual-plan.cjs");
  const db = {};
  const owner = "athlete";
  const start = "2027-01-01",
    end = "2027-12-31";
  const selection = { basis: { programId: "program", ownerId: owner } };
  const workspace = {
    programId: "program",
    anchor: { startLocalDate: "2026-12-26", endLocalDate: "2027-01-04" },
    cycles: [
      {
        key: "cycle",
        phaseKey: "phase",
        phaseName: "Build",
        startLocalDate: "2026-12-26",
        endLocalDate: "2027-01-04",
        days: [{ protectedRest: true }],
        assignments: [{ executionId: "one", trackName: "Strength" }],
      },
    ],
  };
  const sessions = [{ id: "one", scheduledDate: "2027-01-02" }];
  const inspect = t.mock.method(calendar, "inspect", (tx, options) => {
    assert.equal(tx, db);
    assert.deepEqual(
      { owner: options.owner, start: options.start, end: options.end },
      { owner, start, end },
    );
    return {
      represented: new Map([["program", selection]]),
      programNames: new Map([["program", "Build"]]),
      sessions: options.includeSessions ? sessions : [],
    };
  });
  const reread = t.mock.method(calendar, "read", () => assert.fail("Full calendar reread"));
  const reverify = t.mock.method(matrix, "workspace", () =>
    assert.fail("Repeated selection verification"),
  );
  const reuse = t.mock.method(
    matrix,
    "fromVerifiedSelection",
    (tx, id, requestedOwner, existing) => {
      assert.equal(tx, db);
      assert.equal(id, "program");
      assert.equal(requestedOwner, owner);
      assert.equal(existing, selection);
      return workspace;
    },
  );
  const geometry = read(db, owner, start, end, [], { includeSessions: false });
  assert.equal(inspect.mock.callCount(), 1);
  assert.equal(reuse.mock.callCount(), 1);
  assert.equal(reread.mock.callCount(), 0);
  assert.equal(reverify.mock.callCount(), 0);
  assert.deepEqual(geometry.sessions, []);
  const workload = read(db, owner, start, end);
  assert.deepEqual(workload.programs, geometry.programs);
  assert.deepEqual(workload.sessions, sessions);
  assert.equal(inspect.mock.callCount(), 2);
  assert.equal(reuse.mock.callCount(), 2);
});
