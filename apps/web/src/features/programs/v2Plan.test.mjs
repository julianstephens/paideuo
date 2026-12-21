import test from "node:test";
import assert from "node:assert/strict";
import { inspectV2PlanState } from "./v2PlanModel.ts";

const sample = () => ({
  schemaVersion: 2,
  kind: "v2_program_revision_state",
  programId: "program-1",
  importable: false,
  executionEnabled: false,
  completionEnabled: false,
  offlineSyncAuthority: "unverified",
  revisionCount: 2,
  receipts: [{ operationId: "move-one" }],
  stateHash: "a".repeat(64),
  model: {
    modelVersion: 2,
    programKey: "program-1",
    cycles: [{ key: "nine-day", kind: "micro", durationDays: 9, position: 1 }],
    tracks: [{ key: "climb" }, { key: "strength" }],
    relativeDays: [
      { cycleKey: "nine-day", dayIndex: 3, kind: "rest", protectedRest: true },
      { cycleKey: "nine-day", dayIndex: 6, kind: "training", protectedRest: false },
    ],
    contributions: [
      {
        trackKey: "climb",
        ruleKey: "hard",
        ordinal: 1,
        plannedLocalDate: "2027-01-08",
        prescriptionSnapshot: { title: "Bouldering" },
      },
      {
        trackKey: "strength",
        ruleKey: "squat",
        ordinal: 1,
        plannedLocalDate: "2027-01-09",
        prescriptionSnapshot: { title: "Strength" },
      },
    ],
  },
});

test("web V2 plan preserves nonweekly cycles, protected rest, independent tracks and moves", () => {
  const result = inspectV2PlanState(sample(), "program-1");
  assert.deepEqual(
    result.cycles.map((c) => c.durationDays),
    [9],
  );
  assert.deepEqual(result.tracks, ["climb", "strength"]);
  assert.deepEqual(result.protectedDays, [{ cycleKey: "nine-day", dayIndex: 3 }]);
  assert.equal(result.contributions[0].plannedLocalDate, "2027-01-08");
  assert.equal(result.contributions[0].title, "Bouldering");
  assert.equal(result.revisionCount, 2);
  assert.equal(result.executable, false);
});

test("web V2 plan rejects forged authority, foreign identity and incomplete receipts", () => {
  assert.throws(
    () => inspectV2PlanState({ ...sample(), executionEnabled: true }, "program-1"),
    /authority/,
  );
  assert.throws(() => inspectV2PlanState(sample(), "foreign"), /authority/);
  assert.throws(() => inspectV2PlanState({ ...sample(), receipts: [] }, "program-1"), /revision/);
  assert.throws(
    () =>
      inspectV2PlanState(
        {
          ...sample(),
          model: {
            ...sample().model,
            contributions: [{ ...sample().model.contributions[0], plannedLocalDate: "2027-02-30" }],
          },
        },
        "program-1",
      ),
    /civil date/,
  );
});

test("web V2 plan rejects duplicate contributions and protected days outside cycle", () => {
  const source = sample();
  assert.throws(
    () =>
      inspectV2PlanState(
        {
          ...source,
          model: {
            ...source.model,
            contributions: [source.model.contributions[0], source.model.contributions[0]],
          },
        },
        "program-1",
      ),
    /Duplicate V2 contribution/,
  );
  assert.throws(
    () =>
      inspectV2PlanState(
        {
          ...source,
          model: {
            ...source.model,
            relativeDays: [
              { cycleKey: "nine-day", dayIndex: 10, kind: "rest", protectedRest: true },
            ],
          },
        },
        "program-1",
      ),
    /Protected rest day/,
  );
});

test("the hierarchy editor is exposed only for an eligible initial empty draft", () => {
  const base = sample();
  assert.equal(
    inspectV2PlanState({ ...base, hierarchyEditable: true }, "program-1").hierarchyEditable,
    false,
  );
  assert.equal(
    inspectV2PlanState(
      {
        ...base,
        hierarchyEditable: true,
        revisionCount: 1,
        receipts: [],
        model: { ...base.model, tracks: [], contributions: [], relativeDays: [] },
      },
      "program-1",
    ).hierarchyEditable,
    true,
  );
});

test("relative-day authoring requires an eligible draft without contributions or prescriptions", () => {
  const source = sample();
  assert.equal(
    inspectV2PlanState({ ...source, relativeDaysEditable: true }, "program-1").relativeDaysEditable,
    false,
  );
  const draft = {
    ...source,
    relativeDaysEditable: true,
    model: { ...source.model, tracks: [], contributions: [] },
  };
  assert.equal(inspectV2PlanState(draft, "program-1").relativeDaysEditable, true);
  assert.deepEqual(
    inspectV2PlanState(draft, "program-1").relativeDays.map((d) => d.kind),
    ["rest", "training"],
  );
  assert.throws(
    () =>
      inspectV2PlanState(
        {
          ...draft,
          model: {
            ...draft.model,
            relativeDays: [draft.model.relativeDays[0], draft.model.relativeDays[0]],
          },
        },
        "program-1",
      ),
    /Duplicate relative day/,
  );
});

test("workout editor is eligible only for supported native-intention days", () => {
  const base = sample();
  const workout = {
    key: "session-00000000-0000-4000-8000-000000000001",
    type: "workout",
    title: "Strength",
    notes: "",
  };
  const state = {
    ...base,
    workoutsEditable: true,
    model: {
      ...base.model,
      tracks: [],
      contributions: [],
      relativeDays: [
        { ...base.model.relativeDays[0], prescriptions: [] },
        { ...base.model.relativeDays[1], prescriptions: [workout] },
      ],
    },
  };
  const result = inspectV2PlanState(state, "program-1");
  assert.equal(result.workoutsEditable, true);
  assert.deepEqual(result.workoutDays, [{ dayIndex: 6, kind: "training", workouts: [workout] }]);
  assert.equal(
    inspectV2PlanState({ ...base, workoutsEditable: true }, "program-1").workoutsEditable,
    false,
  );
  assert.throws(
    () =>
      inspectV2PlanState(
        {
          ...state,
          model: {
            ...state.model,
            relativeDays: [{ ...state.model.relativeDays[0], prescriptions: [workout] }],
          },
        },
        "program-1",
      ),
    /Rest days/,
  );
});

test("native track editor accepts only verified cycle-relative draft source", () => {
  const base = sample();
  const workout = {
    key: "session-00000000-0000-4000-8000-000000000001",
    type: "workout",
    title: "Strength",
    notes: "",
  };
  const key = "track-00000000-0000-4000-8000-000000000001";
  const state = {
    ...base,
    tracksEditable: true,
    workoutsEditable: false,
    model: {
      ...base.model,
      contributions: [],
      tracks: [
        {
          key,
          name: "Strength",
          scopeCycleKey: "nine-day",
          temporalBasis: "cycle_relative",
          range: { mode: "inherit" },
          recurrence: { kind: "each_cycle_instance", dayIndices: [6] },
          prescriptionRules: [
            {
              key: workout.key,
              version: 1,
              when: { dayIndex: 6 },
              snapshot: { title: workout.title, notes: "" },
            },
          ],
        },
      ],
      relativeDays: [
        { ...base.model.relativeDays[0], prescriptions: [] },
        {
          ...base.model.relativeDays[1],
          prescriptions: [{ ...workout, binding: { trackKey: key, ruleKey: workout.key } }],
        },
      ],
    },
  };
  const result = inspectV2PlanState(state, "program-1");
  assert.equal(result.tracksEditable, true);
  assert.equal(result.workoutsEditable, false);
  assert.equal(result.trackDraft.tracks[0].name, "Strength");
  assert.equal(result.trackDraft.workouts[0].dayIndex, 6);
  assert.throws(() =>
    inspectV2PlanState({ ...state, model: { ...state.model, tracks: [] } }, "program-1"),
  );
});
