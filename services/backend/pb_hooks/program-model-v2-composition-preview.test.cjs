/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  previewComposition,
  protectedRestDates,
} = require("./program-model-v2-composition-preview.cjs");
const model = {
  relativeDays: [{ cycleKey: "micro", dayIndex: 3, protectedRest: true }],
  instances: [
    { cycleKey: "micro", startRelativeDay: 1 },
    { cycleKey: "micro", startRelativeDay: 10 },
  ],
};
const spec = {
  timezone: "America/New_York",
  weekly: [
    {
      weekday: 3,
      windows: [
        {
          key: "wed",
          start: "17:00",
          end: "20:00",
          capacityMinutes: 150,
          equipment: ["wall", "weights"],
        },
      ],
    },
  ],
  exceptions: [],
};
const contribution = (identity, date = "2027-01-06") => ({
  identity,
  trackKey: identity.split(":")[0],
  sourceRuleKey: identity.split(":")[1],
  plannedLocalDate: date,
  originalLocalDate: date,
  prescriptionVersion: 1,
  prescriptionSnapshot: { title: identity },
});
const plan = (contributions) => ({
  range: { start: "2027-01-01", end: "2027-01-18" },
  prescriptionContributions: contributions,
  conflicts: [],
  unknown: [],
});
const bindings = [
  {
    contributionIdentity: "primary:climb:1",
    mode: "host",
    windowKey: "wed",
    order: 0,
    durationMinutes: 70,
    equipment: ["wall"],
  },
  {
    contributionIdentity: "sat:strength:1",
    mode: "attach",
    hostIdentity: "primary:climb:1",
    order: 1,
    durationMinutes: 40,
    equipment: ["weights"],
  },
];
const run = (p, options = {}) =>
  previewComposition({
    model,
    plan: p,
    programStartLocalDate: "2027-01-01",
    availability: spec,
    storedBindings: bindings,
    revision: 2,
    ...options,
  });
test("composes typed persisted bindings into a deterministic read-only workout", () => {
  const p = plan([contribution("primary:climb:1"), contribution("sat:strength:1")]);
  const before = JSON.stringify(p);
  const r = run(p);
  assert.equal(r.status, "configured");
  assert.equal(r.revision, 2);
  assert.equal(r.ready, true, JSON.stringify(r));
  assert.equal(r.publishEnabled, false);
  assert.equal(r.workouts.length, 1);
  assert.deepEqual(r.windowUtilization, [
    {
      date: "2027-01-06",
      windowKey: "wed",
      hostIdentities: ["primary:climb:1"],
      demandMinutes: 110,
      capacityMinutes: 150,
      remainingMinutes: 40,
      status: "within_capacity",
    },
  ]);
  assert.equal(r.workouts[0].hostIdentity, "primary:climb:1");
  assert.deepEqual(
    r.workouts[0].members.map((m) => m.contributionIdentity),
    ["primary:climb:1", "sat:strength:1"],
  );
  assert.equal(r.workouts[0].members[1].prescriptionSnapshot.title, "sat:strength:1");
  assert.equal(JSON.stringify(p), before);
  assert.deepEqual(run(p), r);
});
test("missing bindings remain unverified and do not implicitly merge co-dated work", () => {
  const r = run(plan([contribution("primary:climb:1"), contribution("sat:strength:1")]), {
    storedBindings: null,
    revision: null,
  });
  assert.equal(r.status, "unconfigured");
  assert.equal(r.workouts.length, 0);
  assert.equal(r.unknown.filter((x) => x.code === "composition_binding_unverified").length, 2);
  assert.equal(r.ready, false);
});
test("a stale host relationship surfaces date mismatch after a draft move", () => {
  const c = contribution("primary:climb:1");
  c.persistedPlannedLocalDate = "2027-01-07";
  const r = run(plan([c, contribution("sat:strength:1")]));
  assert.ok(r.conflicts.some((x) => x.code === "host_date_mismatch"));
  assert.equal(r.workouts[0].plannedLocalDate, "2027-01-07");
  assert.equal(r.ready, false);
});
test("protected rest is resolved from cycle-relative days, not weekdays", () => {
  const rest = protectedRestDates({
    model,
    programStartLocalDate: "2027-01-01",
    range: { start: "2027-01-01", end: "2027-01-18" },
  });
  assert.deepEqual(rest, ["2027-01-03", "2027-01-12"]);
  const entries = [
    contribution("primary:climb:1", "2027-01-03"),
    contribution("sat:strength:1", "2027-01-03"),
  ];
  const r = run(plan(entries));
  assert.ok(r.conflicts.some((x) => x.code === "protected_rest"));
});
test("projection warnings do not authorize publication or erase unresolved source evidence", () => {
  const p = plan([contribution("primary:climb:1"), contribution("sat:strength:1")]);
  p.unknown = [{ code: "unattributed_recurrence" }];
  assert.equal(run(p).ready, false);
  p.unknown = [];
  p.conflicts = [{ code: "dependency_cycle" }];
  assert.equal(run(p).ready, false);
});

test("separate hosts consume one aggregate window rather than duplicate its budget", () => {
  const contributions = [contribution("primary:climb:1"), contribution("sat:strength:1")];
  const separate = [
    {
      contributionIdentity: "primary:climb:1",
      mode: "standalone",
      order: 0,
      windowKey: "wed",
      durationMinutes: 90,
      equipment: ["wall"],
    },
    {
      contributionIdentity: "sat:strength:1",
      mode: "standalone",
      order: 0,
      windowKey: "wed",
      durationMinutes: 80,
      equipment: ["weights"],
    },
  ];
  const result = run(plan(contributions), { storedBindings: separate });
  assert.equal(result.workouts.length, 2);
  assert.equal(result.windowUtilization[0].demandMinutes, 170);
  assert.equal(result.windowUtilization[0].capacityMinutes, 150);
  assert.equal(result.windowUtilization[0].remainingMinutes, -20);
  assert.equal(result.windowUtilization[0].status, "exceeded");
  assert.ok(result.conflicts.some((x) => x.code === "capacity_exceeded"));
  assert.equal(result.ready, false);
});
test("incomplete duration preserves unknown rather than inventing available capacity", () => {
  const incomplete = [bindings[0], { ...bindings[1], durationMinutes: null }];
  const r = run(plan([contribution("primary:climb:1"), contribution("sat:strength:1")]), {
    storedBindings: incomplete,
  });
  assert.equal(r.windowUtilization[0].status, "unverified");
  assert.equal(r.windowUtilization[0].demandMinutes, null);
  assert.equal(r.windowUtilization[0].remainingMinutes, null);
  assert.equal(r.ready, false);
});
