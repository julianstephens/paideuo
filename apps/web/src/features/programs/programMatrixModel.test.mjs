import test from "node:test";
import assert from "node:assert/strict";
import { inspectV2PlanState } from "./v2PlanModel.ts";
import { buildProgramMatrix, matrixWindow } from "./programMatrixModel.ts";

const anchor = {
  programId: "program",
  startLocalDate: "2027-03-10",
  endLocalDate: "2027-03-25",
  timezone: "America/New_York",
  revision: 1,
};
const workout = (n) => ({
  key: "session-00000000-0000-4000-8000-00000000000" + n,
  type: "workout",
  title: "Strength",
  notes: "",
});
const track = "track-00000000-0000-4000-8000-000000000001";
const state = () => ({
  schemaVersion: 2,
  kind: "v2_program_revision_state",
  programId: "program",
  importable: false,
  executionEnabled: false,
  completionEnabled: false,
  offlineSyncAuthority: "unverified",
  revisionCount: 2,
  receipts: [{}],
  stateHash: "a".repeat(64),
  tracksEditable: true,
  model: {
    modelVersion: 2,
    programKey: "program",
    cycles: [
      { key: "season", kind: "macro", durationDays: 16 },
      { key: "capacity", kind: "meso", parentKey: "season", durationDays: 16 },
      { key: "pattern", kind: "micro", parentKey: "capacity", durationDays: 8 },
    ],
    instances: [
      {
        key: "season-1",
        cycleKey: "season",
        ordinal: 1,
        startRelativeDay: 1,
        endRelativeDayExclusive: 17,
      },
      {
        key: "capacity-1",
        cycleKey: "capacity",
        parentKey: "season-1",
        ordinal: 1,
        startRelativeDay: 1,
        endRelativeDayExclusive: 17,
      },
      {
        key: "pattern-2",
        cycleKey: "pattern",
        parentKey: "capacity-1",
        ordinal: 2,
        startRelativeDay: 9,
        endRelativeDayExclusive: 17,
      },
      {
        key: "pattern-1",
        cycleKey: "pattern",
        parentKey: "capacity-1",
        ordinal: 1,
        startRelativeDay: 1,
        endRelativeDayExclusive: 9,
      },
    ],
    tracks: [
      {
        key: track,
        name: "Strength track",
        scopeCycleKey: "pattern",
        temporalBasis: "cycle_relative",
        range: { mode: "inherit" },
        recurrence: { kind: "each_cycle_instance", dayIndices: [1] },
        prescriptionRules: [
          {
            key: workout(1).key,
            version: 1,
            when: { dayIndex: 1 },
            snapshot: { title: "Strength", notes: "" },
          },
        ],
      },
    ],
    relativeDays: [
      {
        cycleKey: "pattern",
        dayIndex: 1,
        kind: "training",
        prescriptions: [
          { ...workout(1), binding: { ruleKey: workout(1).key, trackKey: track } },
          workout(2),
        ],
      },
      { cycleKey: "pattern", dayIndex: 3, kind: "rest", protectedRest: true },
    ],
    contributions: [],
  },
});
const matrix = (source) => buildProgramMatrix(inspectV2PlanState(source, "program"), anchor);
test("matrix uses actual repeat identities and inclusive civil dates across a DST change", () => {
  const result = matrix(state());
  assert.deepEqual(result.columns, [
    {
      key: "pattern-1",
      ordinal: 1,
      start: "2027-03-10",
      end: "2027-03-17",
      mesocycle: "capacity",
      macrocycle: "season",
      mesocycleInstance: { key: "capacity-1", ordinal: 1 },
      macrocycleInstance: { key: "season-1", ordinal: 1 },
    },
    {
      key: "pattern-2",
      ordinal: 2,
      start: "2027-03-18",
      end: "2027-03-25",
      mesocycle: "capacity",
      macrocycle: "season",
      mesocycleInstance: { key: "capacity-1", ordinal: 1 },
      macrocycleInstance: { key: "season-1", ordinal: 1 },
    },
  ]);
  assert.equal(result.daysPerCycle, 8);
  assert.equal(result.assignedPerCycle, 1);
  assert.equal(result.unassignedPerCycle, 1);
  assert.deepEqual(
    result.groups.map((g) => g.rows.map((r) => [r.key, r.assigned])),
    [[[workout(1).key, true]], [[workout(2).key, false]]],
  );
});
test("matrix refuses to fabricate instances or accept conflicting anchors, parents or ordinals", () => {
  for (const change of [
    (s) => delete s.model.instances,
    (s) => s.model.instances.pop(),
    (s) => (s.model.instances[2].parentKey = "missing"),
    (s) => (s.model.instances[2].ordinal = 1),
    (s) => (s.model.instances[2].startRelativeDay = 8),
    (s) => (s.model.instances[2].key = "pattern-1"),
  ]) {
    const source = state();
    change(source);
    assert.throws(() => matrix(source), /saved cycle instances/);
  }
  assert.throws(
    () =>
      buildProgramMatrix(inspectV2PlanState(state(), "program"), {
        ...anchor,
        endLocalDate: "2027-03-26",
      }),
    /saved cycle instances/,
  );
});
test("unverified recurrence or materialized contribution data cannot produce assignment totals", () => {
  const source = state();
  source.model.tracks[0].recurrence.kind = "custom";
  assert.throws(() => matrix(source), /Track rules/);
  const materialized = state();
  materialized.model.contributions.push({
    trackKey: track,
    ruleKey: workout(1).key,
    ordinal: 1,
    plannedLocalDate: "2027-03-10",
  });
  assert.equal(matrix(materialized), null);
});
test("bounded matrix windows preserve the final partial page", () => {
  assert.deepEqual(matrixWindow(520, 512), { start: 512, end: 520 });
  assert.deepEqual(matrixWindow(17, 16), { start: 16, end: 17 });
  assert.deepEqual(matrixWindow(2, 8), { start: 1, end: 2 });
});

test("adjacent mesocycles of the same definition retain distinct phase instances", () => {
  const source = state();
  source.model.cycles.find((c) => c.key === "capacity").durationDays = 8;
  source.model.instances.find((i) => i.key === "capacity-1").endRelativeDayExclusive = 9;
  source.model.instances.push({
    key: "capacity-2",
    cycleKey: "capacity",
    parentKey: "season-1",
    ordinal: 2,
    startRelativeDay: 9,
    endRelativeDayExclusive: 17,
  });
  source.model.instances.find((i) => i.key === "pattern-2").parentKey = "capacity-2";
  assert.deepEqual(
    matrix(source).columns.map((c) => c.mesocycleInstance),
    [
      { key: "capacity-1", ordinal: 1 },
      { key: "capacity-2", ordinal: 2 },
    ],
  );
  source.model.instances.find((i) => i.key === "capacity-2").ordinal = 1;
  assert.throws(() => matrix(source), /saved cycle instances/);
});

test("matrix counts only included repeat assignments and distinguishes omission from unassigned", () => {
  const source = state();
  const workout = source.model.relativeDays.find((d) => d.prescriptions?.length).prescriptions[0];
  workout.binding.activeOrdinals = [1];
  source.model.tracks[0].prescriptionRules[0].when.ordinals = [1];
  const result = matrix(source);
  assert.deepEqual(result.counts, [1, 0]);
  assert.equal(result.totalAssignments, 1);
  assert.equal(result.unassignedPerCycle, 1);
  assert.deepEqual(result.groups[0].rows[0].ordinals, [1]);
  workout.binding.activeOrdinals = [3];
  source.model.tracks[0].prescriptionRules[0].when.ordinals = [3];
  assert.throws(() => matrix(source), /saved cycle instances/);
});
