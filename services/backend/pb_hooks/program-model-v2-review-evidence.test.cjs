/* oxlint-disable import/no-commonjs */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { normalize, trackEvidence } = require("./program-model-v2-review-evidence.cjs");
test("five- and nine-day reports normalize calendar days, preserve zero and missingness", () => {
  const total = { compliance: { plannedMinutes: 90, actualMinutes: null }, load: 0 };
  assert.deepEqual(normalize(total, { start: "2027-03-13", end: "2027-03-17" }), {
    calendarDays: 5,
    plannedMinutesPerDay: 18,
    actualMinutesPerDay: null,
    sessionLoadPerDay: 0,
  });
  assert.equal(
    normalize(total, { start: "2027-03-13", end: "2027-03-21" }).plannedMinutesPerDay,
    10,
  );
  assert.equal(normalize(total, null).sessionLoadPerDay, null);
});
const plan = {
  items: [
    {
      executionId: "one",
      members: [
        { order: 0, trackKey: "a", prescriptionSnapshot: { components: [{ key: "same" }] } },
        {
          order: 1,
          trackKey: "b",
          prescriptionSnapshot: { components: [{ key: "same", routine: { id: "r" } }] },
        },
      ],
    },
  ],
};
const workspace = {
  cycles: [
    {
      assignments: [
        { trackKey: "a", trackName: "Primary" },
        { trackKey: "b", trackName: "Saturday" },
      ],
    },
  ],
};
const session = {
  id: "v2-runtime:one",
  scheduledDate: "2027-01-09",
  status: "completed",
  componentResults: [{ componentKey: "v2-component:0" }, { componentKey: "v2-component:1" }],
  completion: {
    timing: {
      startedAt: 1,
      stoppedAt: 600001,
      activeDurationMs: 540000,
      sections: [
        {
          target: { kind: "component", key: "v2-component:0" },
          startedAt: 1,
          stoppedAt: 180001,
          activeDurationMs: 120000,
        },
        {
          target: { kind: "routine", id: "v2-routine:1:r" },
          startedAt: 180001,
          stoppedAt: 480001,
          activeDurationMs: 300000,
        },
      ],
    },
  },
};
test("composed Saturday contributes once to session totals with distinct track intervals", () => {
  const result = trackEvidence(
    plan,
    workspace,
    [session, { id: "v2-history:old", status: "completed" }],
    { native: true },
  );
  assert.equal(result.sessionActiveMs, 540000);
  assert.equal(result.attributedActiveMs, 420000);
  assert.equal(result.unattributedActiveMs, 120000);
  assert.deepEqual(
    result.tracks.map((t) => [t.name, t.recordedComponents, t.timedActiveMs]),
    [
      ["Primary", 1, 120000],
      ["Saturday", 1, 300000],
    ],
  );
  assert.equal(result.tracks[0].sources[0].sessionId, session.id);
});
test("overlap, absent timer or wall time never invents active attribution", () => {
  const invalid = structuredClone(session);
  invalid.completion.timing.sections[1].startedAt = 2;
  const result = trackEvidence(plan, workspace, [invalid], { native: true });
  assert.equal(result.attributedActiveMs, null);
  assert.equal(result.unattributedActiveMs, 540000);
  delete invalid.completion.timing;
  const missing = trackEvidence(plan, workspace, [invalid], { native: true });
  assert.equal(missing.unattributedActiveMs, null);
  assert.equal(missing.unknownSessions, 1);
});
test("cycle review IDs distinguish new boundaries while retaining old links", () => {
  const { createHash } = require("node:crypto");
  global.$security = { sha256: (value) => createHash("sha256").update(value).digest("hex") };
  const { reviewId } = require("./program-model-v2-review-evidence.cjs");
  const first = { start: "2027-01-01", end: "2027-01-09" };
  assert.equal(reviewId("cycle", first), reviewId("cycle", { ...first }));
  assert.notEqual(reviewId("cycle", first), reviewId("cycle", { ...first, end: "2027-01-10" }));
  assert.match(reviewId("cycle", first), /^v2-cycle:[a-f0-9]{64}$/);
});
test("authored protected rest counts unique civil dates without assuming that empty days are rest", () => {
  const { protectedRestDays } = require("./program-model-v2-review-evidence.cjs");
  const workspace = {
    cycles: [
      {
        days: [
          { date: "2027-01-01", protectedRest: true },
          { date: "2027-01-02", protectedRest: false },
        ],
      },
      {
        days: [
          { date: "2027-01-01", protectedRest: true },
          { date: "2027-01-03", protectedRest: true },
        ],
      },
    ],
  };
  assert.equal(protectedRestDays(workspace, { start: "2027-01-01", end: "2027-01-02" }), 1);
  assert.equal(protectedRestDays(workspace, null), null);
});
