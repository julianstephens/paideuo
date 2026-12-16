/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { resolveEffectivePolicy, assessSequentialMove } = require("./program-model-v2-policy.cjs");

const hierarchy = [
  { key: "macro", kind: "macro", schedulingPolicy: "hybrid" },
  { key: "meso", kind: "meso", parentKey: "macro", schedulingPolicy: "sequential" },
  { key: "micro", kind: "micro", parentKey: "meso" },
];
const context = (track, occurrence) =>
  resolveEffectivePolicy({
    program: { schedulingPolicy: "fixed" },
    cycles: hierarchy,
    track,
    occurrence,
  });

test("program -> macro -> meso -> micro -> track -> occurrence inheritance", () => {
  assert.deepEqual(context({ key: "climb", scopeCycleKey: "micro" }), {
    policy: "sequential",
    source: "cycle:meso",
  });
  hierarchy[2].schedulingPolicy = "fixed";
  assert.deepEqual(context({ key: "climb", scopeCycleKey: "micro" }), {
    policy: "fixed",
    source: "cycle:micro",
  });
  assert.deepEqual(context({ key: "climb", scopeCycleKey: "micro", schedulingPolicy: "hybrid" }), {
    policy: "hybrid",
    source: "track:climb",
  });
  assert.deepEqual(
    context(
      { key: "climb", scopeCycleKey: "micro", schedulingPolicy: "fixed" },
      { identity: "day4", schedulingPolicy: "sequential" },
    ),
    { policy: "sequential", source: "occurrence:day4" },
  );
  delete hierarchy[2].schedulingPolicy;
  assert.deepEqual(context({ key: "sat" }), { policy: "fixed", source: "program" });
});
test("missing ancestors, cycles and invalid policies are rejected", () => {
  assert.throws(() => context({ key: "x", scopeCycleKey: "unknown" }), /Missing policy ancestor/);
  assert.throws(() => context({ key: "x", schedulingPolicy: "invented" }), /Invalid track/);
});
const sessions = () => [
  {
    identity: "day1",
    trackKey: "climb",
    schedulingPolicy: "sequential",
    originalLocalDate: "2027-01-01",
    plannedLocalDate: "2027-01-01",
  },
  {
    identity: "day4",
    trackKey: "climb",
    schedulingPolicy: "sequential",
    originalLocalDate: "2027-01-04",
    plannedLocalDate: "2027-01-04",
  },
  {
    identity: "day7",
    trackKey: "climb",
    schedulingPolicy: "sequential",
    originalLocalDate: "2027-01-07",
    plannedLocalDate: "2027-01-07",
  },
  {
    identity: "sat",
    trackKey: "sat",
    schedulingPolicy: "fixed",
    originalLocalDate: "2027-01-09",
    plannedLocalDate: "2027-01-09",
  },
];
test("decision B: moving day4 does not move day7 without explicit dependency", () => {
  const result = assessSequentialMove({
    occurrences: sessions(),
    move: { identity: "day4", toLocalDate: "2027-01-06" },
  });
  assert.equal(result.proposals.length, 0);
  assert.equal(result.conflicts.length, 0);
});
test("sequential chronology is diagnosed, not used as implicit movement edge", () => {
  const result = assessSequentialMove({
    occurrences: sessions(),
    move: { identity: "day4", toLocalDate: "2027-01-08" },
  });
  assert.equal(result.proposals.length, 0);
  assert.deepEqual(
    result.conflicts.map((c) => c.code),
    ["sequential_order_conflict"],
  );
});
test("explicit violated recovery requirement moves only dependency-closed work", () => {
  const result = assessSequentialMove({
    occurrences: sessions(),
    move: { identity: "day4", toLocalDate: "2027-01-06" },
    dependencies: [{ before: "day4", after: "day7", minSeparationDays: 3 }],
  });
  assert.deepEqual(
    result.proposals.map((p) => [p.identity, p.toLocalDate]),
    [["day7", "2027-01-09"]],
  );
});
test("transitive dependencies move only violated links, not unrelated Saturday tracks", () => {
  const result = assessSequentialMove({
    occurrences: sessions(),
    move: { identity: "day1", toLocalDate: "2027-01-04" },
    dependencies: [
      { before: "day1", after: "day4", minSeparationDays: 2 },
      { before: "day4", after: "day7", minSeparationDays: 2 },
    ],
  });
  assert.deepEqual(
    result.proposals.map((p) => [p.identity, p.toLocalDate]),
    [
      ["day4", "2027-01-06"],
      ["day7", "2027-01-08"],
    ],
  );
  assert.ok(result.proposals.every((p) => p.trackKey === "climb"));
});
test("independent calendar-anchored tracks require explicit scope", () => {
  const options = {
    occurrences: sessions(),
    move: { identity: "day7", toLocalDate: "2027-01-09" },
    dependencies: [{ before: "day7", after: "sat", minSeparationDays: 1 }],
  };
  const blocked = assessSequentialMove(options);
  assert.deepEqual(
    blocked.conflicts.map((c) => c.code),
    ["dependent_track_outside_scope"],
  );
  assert.equal(blocked.proposals.length, 0);
  const accepted = assessSequentialMove({ ...options, includedTrackKeys: ["climb", "sat"] });
  assert.equal(accepted.proposals[0].toLocalDate, "2027-01-10");
});
test("cycles and dangling explicit dependencies fail closed", () => {
  const base = { occurrences: sessions(), move: { identity: "day4", toLocalDate: "2027-01-06" } };
  assert.throws(
    () =>
      assessSequentialMove({
        ...base,
        dependencies: [
          { before: "day4", after: "day7" },
          { before: "day7", after: "day4" },
        ],
      }),
    /Cyclic/,
  );
  assert.throws(
    () => assessSequentialMove({ ...base, dependencies: [{ before: "missing", after: "day7" }] }),
    /missing/,
  );
});

test("moving an explicitly constrained successor too early reports predecessor violation", () => {
  const result = assessSequentialMove({
    occurrences: sessions(),
    move: { identity: "day7", toLocalDate: "2027-01-05" },
    dependencies: [{ before: "day4", after: "day7", minSeparationDays: 3 }],
  });
  assert.deepEqual(result.proposals, []);
  assert.ok(
    result.conflicts.some(
      (c) => c.code === "dependency_predecessor_conflict" && c.earliestLocalDate === "2027-01-07",
    ),
  );
});
test("diamond dependency has one final move per occurrence, not intermediate duplicates", () => {
  const occurrences = [
    ...sessions(),
    {
      identity: "extra",
      trackKey: "climb",
      schedulingPolicy: "sequential",
      originalLocalDate: "2027-01-12",
      plannedLocalDate: "2027-01-12",
    },
  ];
  const result = assessSequentialMove({
    occurrences,
    move: { identity: "day1", toLocalDate: "2027-01-08" },
    dependencies: [
      { before: "day1", after: "day4", minSeparationDays: 1 },
      { before: "day1", after: "day7", minSeparationDays: 1 },
      { before: "day4", after: "extra", minSeparationDays: 4 },
      { before: "day7", after: "extra", minSeparationDays: 5 },
    ],
  });
  assert.equal(result.proposals.filter((x) => x.identity === "extra").length, 1);
  assert.equal(result.proposals.find((x) => x.identity === "extra").toLocalDate, "2027-01-14");
});
