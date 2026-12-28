import test from "node:test";
import assert from "node:assert/strict";
import {
  inspectV2PublishedPlan,
  publishedPlanPage,
  publishedWorkspaceIdentity,
  PUBLISHED_PAGE_SIZE,
  publishedWorkoutPeriod,
  publishedPlannedMinutes,
  canAdjustPublishedOccurrence,
  publishedCivilToday,
} from "./v2PublishedPlanModel.ts";

const sample = () => ({
  schemaVersion: 2,
  kind: "v2_published_execution_collection",
  programId: "p",
  executionEnabled: false,
  completionEnabled: false,
  offlineSyncAuthority: "unverified",
  seals: [{ executionId: "e", snapshotHash: "a".repeat(64) }],
  items: [
    {
      schemaVersion: 2,
      kind: "v2_published_execution",
      programId: "p",
      state: "published",
      executionId: "e",
      stagingId: "s",
      logicalKey: "l",
      hostIdentity: "h",
      revision: 1,
      plannedLocalDate: "2027-01-09",
      timezone: "America/New_York",
      executionEnabled: false,
      completionEnabled: false,
      offlineSyncAuthority: "unverified",
      members: [
        {
          contributionIdentity: "c2",
          componentKey: "m2",
          trackKey: "recovery",
          sourceRuleKey: "r2",
          recurrenceOrdinal: 1,
          prescriptionVersion: 3,
          order: 1,
          required: false,
          prescriptionSnapshot: {
            title: "Mobility",
            type: "recovery",
            recoveryAssignment: { kind: "one_off" },
          },
        },
        {
          contributionIdentity: "c1",
          componentKey: "m1",
          trackKey: "main",
          sourceRuleKey: "r1",
          recurrenceOrdinal: 1,
          prescriptionVersion: 2,
          order: 0,
          required: true,
          prescriptionSnapshot: { title: "Rest day" },
        },
      ],
    },
  ],
});
test("published plans retain ordered identity and classify only explicit recovery evidence", () => {
  const [item] = inspectV2PublishedPlan(sample(), "p");
  assert.equal(item.snapshotHash, "a".repeat(64));
  assert.deepEqual(
    item.members.map((m) => m.componentKey),
    ["m1", "m2"],
  );
  assert.equal(item.members[0].activity, "unclassified");
  assert.equal(item.members[1].activity, "recovery");
  assert.equal(item.members[1].recoveryAssignment, "one_off");
});
test("published plans reject missing seals, forged authority and duplicate identities", () => {
  const data = sample();
  assert.throws(() => inspectV2PublishedPlan({ ...data, seals: [] }, "p"));
  assert.throws(() => inspectV2PublishedPlan(data, "foreign"));
  assert.throws(() => inspectV2PublishedPlan({ ...data, completionEnabled: true }, "p"));
  assert.throws(() =>
    inspectV2PublishedPlan(
      { ...data, items: [{ ...data.items[0], plannedLocalDate: "2027-02-30" }] },
      "p",
    ),
  );
  assert.throws(() =>
    inspectV2PublishedPlan(
      {
        ...data,
        items: [
          { ...data.items[0], members: [data.items[0].members[0], data.items[0].members[0]] },
        ],
      },
      "p",
    ),
  );
});

test("workspace identity survives identical reads but changes with publication evidence", () => {
  const [first] = inspectV2PublishedPlan(sample(), "p");
  const second = {
    ...first,
    executionId: "other",
    members: first.members.map((m) => ({
      ...m,
      contributionIdentity: m.contributionIdentity + "-other",
    })),
  };
  const workouts = [first, second];
  const identity = publishedWorkspaceIdentity(workouts, 1);
  const refreshed = structuredClone(workouts).reverse();
  refreshed[0].members.reverse();
  assert.deepEqual(publishedWorkspaceIdentity(refreshed, 1), identity);
  assert.notDeepEqual(publishedWorkspaceIdentity(workouts, 2), identity);
  assert.notDeepEqual(publishedWorkspaceIdentity([first], 1), identity);
  assert.notDeepEqual(publishedWorkspaceIdentity(workouts, undefined), identity);
  for (const change of [
    { executionId: "different-execution" },
    { revision: 2 },
    { snapshotHash: "b".repeat(64) },
    { plannedLocalDate: "2027-01-10" },
    { timezone: "UTC" },
    { members: first.members.slice(1) },
    { members: [{ ...first.members[0], trackKey: "different-track" }, first.members[1]] },
    { members: [{ ...first.members[0], contributionIdentity: "changed" }, first.members[1]] },
  ]) {
    assert.notDeepEqual(publishedWorkspaceIdentity([{ ...first, ...change }, second], 1), identity);
  }
});

test("migrated sessionType is explicit activity evidence without changing the sealed snapshot", () => {
  const cases = [
    ...["climbing", "strength", "conditioning", "mobility", "other"].map((sessionType) => [
      { sessionType },
      "workout",
    ]),
    [{ sessionType: "rest" }, "rest"],
    [{ sessionType: "unknown" }, "unclassified"],
    [{ title: "Rest day" }, "unclassified"],
    [{ sessionType: "mobility", type: "recovery" }, "recovery"],
    [{ sessionType: "strength", type: "unknown" }, "unclassified"],
  ];
  for (const [snapshot, activity] of cases) {
    const data = sample();
    data.items[0].members[0].prescriptionSnapshot = snapshot;
    const member = inspectV2PublishedPlan(data, "p")[0].members.find(
      (m) => m.componentKey === "m2",
    );
    assert.equal(member.activity, activity);
    assert.deepEqual(member.prescriptionSnapshot, snapshot);
    assert.equal(member.recoveryAssignment, null);
  }
});

test("long published plans show a bounded current/upcoming page and retain all execution IDs across pages", () => {
  const first = inspectV2PublishedPlan(sample(), "p")[0];
  const sessions = Array.from({ length: 75 }, (_, i) => ({
    ...first,
    executionId: "execution-" + i,
    logicalKey: "logical-" + i,
    plannedLocalDate: new Date(Date.UTC(2027, 0, i + 1)).toISOString().slice(0, 10),
  })).reverse();
  const original = sessions.map((w) => w.executionId);
  const view = publishedPlanPage(sessions, "2027-02-01", undefined, 0);
  assert.equal(view.filter, "upcoming");
  assert.equal(view.total, 75);
  assert.equal(view.historyCount, 31);
  assert.equal(view.upcomingCount, 44);
  assert.equal(view.items.length, PUBLISHED_PAGE_SIZE);
  assert.equal(view.items[0].plannedLocalDate, "2027-02-01");
  const history = publishedPlanPage(sessions, "2027-02-01", "history", 0);
  assert.equal(history.items[0].plannedLocalDate, "2027-01-31");
  const all = publishedPlanPage(sessions, "2027-02-01", "all", 0);
  const ids = Array.from({ length: all.pageCount }, (_, i) =>
    publishedPlanPage(sessions, "2027-02-01", "all", i).items.map((w) => w.executionId),
  ).flat();
  assert.equal(ids.length, 75);
  assert.deepEqual(new Set(ids), new Set(original));
  assert.deepEqual(
    sessions.map((w) => w.executionId),
    original,
  );
  assert.equal(publishedPlanPage(sessions, "2027-05-01", undefined, 0).filter, "history");
  assert.equal(publishedPlanPage(sessions, "2027-02-01", "all", 999).page, all.pageCount - 1);
  assert.equal(publishedPlanPage(sessions, "2027-05-01", "upcoming", 9).items.length, 0);
});

test("published day preserves unknown durations and only groups a composed workout by an agreed period", () => {
  const [workout] = inspectV2PublishedPlan(sample(), "p");
  assert.equal(publishedWorkoutPeriod(workout), "flexible");
  assert.equal(publishedPlannedMinutes([workout]), null);
  for (const member of workout.members)
    member.prescriptionSnapshot = {
      ...member.prescriptionSnapshot,
      trainingPeriod: "am",
      plannedDurationMin: 20,
    };
  assert.equal(publishedWorkoutPeriod(workout), "am");
  for (const member of workout.members) member.prescriptionSnapshot.trainingPeriod = "midday";
  assert.equal(publishedWorkoutPeriod(workout), "midday");
  assert.equal(publishedPlannedMinutes([workout]), 40);
  workout.members[1].prescriptionSnapshot.trainingPeriod = "pm";
  assert.equal(publishedWorkoutPeriod(workout), "flexible");
  workout.members[1].prescriptionSnapshot.plannedDurationMin = null;
  assert.equal(publishedPlannedMinutes([workout]), null);
});
test("targeted changes require active future authority and cannot adjust completed or closed occurrences", () => {
  const [workout] = inspectV2PublishedPlan(sample(), "p");
  const state = {
    canAdjust: true,
    readOnly: false,
    enabled: true,
    completed: new Set(),
    today: "2027-01-09",
  };
  assert.equal(canAdjustPublishedOccurrence(workout, state), true);
  for (const override of [
    { canAdjust: false },
    { readOnly: true },
    { enabled: false },
    { today: "2027-01-10" },
    { completed: new Set([workout.executionId]) },
  ]) {
    assert.equal(canAdjustPublishedOccurrence(workout, { ...state, ...override }), false);
  }
});

test("published day authoring uses the program civil date, and fails closed for invalid zones", () => {
  const instant = new Date("2027-01-09T01:30:00Z");
  assert.equal(publishedCivilToday("America/New_York", instant), "2027-01-08");
  assert.equal(publishedCivilToday("UTC", instant), "2027-01-09");
  assert.equal(publishedCivilToday("Invalid/Zone", instant), undefined);
  assert.equal(publishedCivilToday(undefined, instant), undefined);
});
