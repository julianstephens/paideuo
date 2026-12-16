/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { composeProjectedWorkouts } = require("./program-model-v2-composition.cjs");
const availability = {
  timezone: "America/New_York",
  weekly: [
    {
      weekday: 6,
      windows: [
        {
          key: "sat",
          start: "10:00",
          end: "13:00",
          capacityMinutes: 150,
          equipment: ["wall", "weights"],
        },
      ],
    },
  ],
  exceptions: [],
};
const c = (identity, date = "2027-01-02") => ({
  identity,
  plannedLocalDate: date,
  trackKey: identity.split(":")[0],
  sourceRuleKey: identity.split(":")[1],
  prescriptionVersion: 1,
  prescriptionSnapshot: { title: identity },
});
const b = (contributionIdentity, mode, options = {}) => ({
  contributionIdentity,
  mode,
  ...options,
});
const resolve = (contributions, bindings, options = {}) =>
  composeProjectedWorkouts({
    contributions,
    bindings,
    availability,
    ...options,
  });
test("a declared Saturday host composes independent supplemental prescriptions", () => {
  const contributions = [c("primary:climb:1"), c("sat:strength:1"), c("sat:mobility:1")];
  const bindings = [
    b("primary:climb:1", "host", {
      windowKey: "sat",
      order: 0,
      durationMinutes: 70,
      equipment: ["wall"],
    }),
    b("sat:strength:1", "attach", {
      hostIdentity: "primary:climb:1",
      order: 1,
      durationMinutes: 40,
      equipment: ["weights"],
    }),
    b("sat:mobility:1", "attach", {
      hostIdentity: "primary:climb:1",
      order: 2,
      durationMinutes: 20,
      equipment: [],
    }),
  ];
  const result = resolve(contributions, bindings);
  assert.equal(result.ready, true, JSON.stringify(result));
  assert.equal(result.workouts.length, 1);
  assert.deepEqual(
    result.workouts[0].members.map((x) => x.contributionIdentity),
    contributions.map((x) => x.identity),
  );
  assert.equal(result.workouts[0].members[1].prescriptionSnapshot.title, "sat:strength:1");
  assert.deepEqual(result.conflicts, []);
});
test("same-date contributions never merge without an explicit binding", () => {
  const results = resolve(
    [c("primary:climb:1"), c("sat:strength:1")],
    [
      b("primary:climb:1", "standalone", {
        windowKey: "sat",
        durationMinutes: 70,
        equipment: ["wall"],
      }),
    ],
  );
  assert.equal(results.workouts.length, 1);
  assert.equal(results.unknown[0].code, "composition_binding_unverified");
  assert.equal(results.ready, false);
});
test("missing host, standalone attachment and changed dates are hard conflicts", () => {
  const a = c("primary:climb:1"),
    b1 = c("sat:strength:1");
  assert.ok(
    resolve(
      [a, b1],
      [
        b(a.identity, "standalone", { windowKey: "sat", durationMinutes: 60, equipment: ["wall"] }),
        b(b1.identity, "attach", {
          hostIdentity: a.identity,
          order: 1,
          durationMinutes: 30,
          equipment: ["weights"],
        }),
      ],
    ).conflicts.some((x) => x.code === "attachment_requires_host"),
  );
  assert.ok(
    resolve(
      [b1],
      [
        b(b1.identity, "attach", {
          hostIdentity: "absent:climb:1",
        }),
      ],
    ).conflicts.some((x) => x.code === "missing_explicit_host"),
  );
  assert.ok(
    resolve(
      [a, c("sat:strength:1", "2027-01-09")],
      [
        b(a.identity, "host", { windowKey: "sat", durationMinutes: 70, equipment: ["wall"] }),
        b(b1.identity, "attach", { hostIdentity: a.identity, order: 1 }),
      ],
    ).conflicts.some((x) => x.code === "host_date_mismatch"),
  );
});
test("over-capacity, missing equipment and protected rest block readiness", () => {
  const contributions = [c("primary:climb:1"), c("sat:strength:1")];
  const bindings = [
    b("primary:climb:1", "host", {
      windowKey: "sat",
      order: 0,
      durationMinutes: 110,
      equipment: ["wall"],
    }),
    b("sat:strength:1", "attach", {
      hostIdentity: "primary:climb:1",
      order: 1,
      durationMinutes: 60,
      equipment: ["hangboard"],
    }),
  ];
  const r = resolve(contributions, bindings, { protectedDates: ["2027-01-02"] });
  assert.ok(r.conflicts.some((x) => x.code === "capacity_exceeded"));
  assert.ok(r.conflicts.some((x) => x.code === "equipment_mismatch"));
  assert.ok(r.conflicts.some((x) => x.code === "protected_rest"));
});
test("unknown timing, equipment or window assignment cannot certify readiness", () => {
  const r = resolve([c("primary:climb:1")], [b("primary:climb:1", "standalone")]);
  assert.ok(r.unknown.some((x) => x.code === "window_assignment_unverified"));
  assert.equal(r.ready, false);
  assert.ok(r.workouts[0].members[0].prescriptionSnapshot);
});
test("duplicate claims and ambiguous component order are not silently accepted", () => {
  const inputs = [c("primary:climb:1"), c("sat:strength:1")];
  assert.throws(
    () => resolve(inputs, [b(inputs[0].identity, "host"), b(inputs[0].identity, "standalone")]),
    /Invalid composition binding/,
  );
  const result = resolve(inputs, [
    b(inputs[0].identity, "host", { windowKey: "sat", durationMinutes: 60, equipment: [] }),
    b(inputs[1].identity, "attach", {
      hostIdentity: inputs[0].identity,
      durationMinutes: 60,
      equipment: [],
    }),
  ]);
  assert.ok(result.conflicts.some((x) => x.code === "component_order_ambiguous"));
});
test("fixed Saturday supplemental source identity never changes with host placement", () => {
  const primary = c("primary:climb:1", "2027-01-09");
  const supplement = c("sat:strength:1", "2027-01-02");
  const r = resolve(
    [primary, supplement],
    [
      b(primary.identity, "host", { windowKey: "sat", durationMinutes: 70, equipment: ["wall"] }),
      b(supplement.identity, "attach", {
        hostIdentity: primary.identity,
        order: 1,
        durationMinutes: 40,
        equipment: ["weights"],
      }),
    ],
  );
  assert.ok(r.conflicts.some((x) => x.code === "host_date_mismatch"));
  assert.equal(supplement.plannedLocalDate, "2027-01-02");
  assert.equal(supplement.identity, "sat:strength:1");
});

test("separate hosts sharing a window cannot each claim the full capacity", () => {
  const contributions = [c("primary:climb:1"), c("sat:strength:1")];
  const bindings = [
    b("primary:climb:1", "standalone", {
      windowKey: "sat",
      durationMinutes: 90,
      equipment: ["wall"],
    }),
    b("sat:strength:1", "standalone", {
      windowKey: "sat",
      durationMinutes: 90,
      equipment: ["weights"],
    }),
  ];
  const result = resolve(contributions, bindings);
  assert.equal(result.workouts.length, 2);
  assert.ok(
    result.conflicts.some(
      (x) => x.code === "capacity_exceeded" && x.demandMinutes === 180 && x.capacityMinutes === 150,
    ),
  );
  assert.equal(result.ready, false);
});

test("independent hosts share one capacity budget without duplicate demand", () => {
  const contributions = [c("primary:climb:1"), c("sat:strength:1")];
  const bindings = [
    b("primary:climb:1", "standalone", {
      windowKey: "sat",
      order: 0,
      durationMinutes: 90,
      equipment: ["wall"],
    }),
    b("sat:strength:1", "standalone", {
      windowKey: "sat",
      order: 0,
      durationMinutes: 60,
      equipment: ["weights"],
    }),
  ];
  const result = resolve(contributions, bindings);
  assert.equal(result.ready, true, JSON.stringify(result));
  assert.equal(result.workouts.length, 2);
  assert.deepEqual(result.conflicts, []);
});
test("unknown duration on one host blocks aggregate capacity certification", () => {
  const contributions = [c("primary:climb:1"), c("sat:strength:1")];
  const bindings = [
    b("primary:climb:1", "standalone", {
      windowKey: "sat",
      durationMinutes: 90,
      equipment: ["wall"],
    }),
    b("sat:strength:1", "standalone", {
      windowKey: "sat",
      durationMinutes: null,
      equipment: ["weights"],
    }),
  ];
  const result = resolve(contributions, bindings);
  assert.ok(result.unknown.some((x) => x.code === "shared_window_capacity_unverified"));
  assert.equal(result.ready, false);
});
test("shared capacity soft preference stays a warning rather than permission", () => {
  const withSoft = structuredClone(availability);
  withSoft.weekly[0].windows[0].hardness = "soft";
  const contributions = [c("primary:climb:1"), c("sat:strength:1")];
  const bindings = [
    b("primary:climb:1", "standalone", {
      windowKey: "sat",
      durationMinutes: 90,
      equipment: ["wall"],
    }),
    b("sat:strength:1", "standalone", {
      windowKey: "sat",
      durationMinutes: 90,
      equipment: ["weights"],
    }),
  ];
  const r = resolve(contributions, bindings, { availability: withSoft });
  assert.ok(r.warnings.some((x) => x.code === "capacity_exceeded" && x.demandMinutes === 180));
  assert.equal(r.conflicts.length, 0);
});
