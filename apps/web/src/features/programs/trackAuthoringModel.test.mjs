import test from "node:test";
import assert from "node:assert/strict";
import { inspectTrackDraft, normalizeTracks, inspectTrackPreview } from "./trackAuthoringModel.ts";
const a = {
  key: "session-00000000-0000-4000-8000-000000000001",
  type: "workout",
  title: "Climb",
  notes: "",
};
const b = {
  key: "session-00000000-0000-4000-8000-000000000002",
  type: "workout",
  title: "Strength",
  notes: "",
};
const key = "track-00000000-0000-4000-8000-000000000001";
const command = { cycleKey: "micro", tracks: [{ key, name: "Climbing", workoutKeys: [a.key] }] };
const days = [
  {
    cycleKey: "micro",
    dayIndex: 2,
    kind: "training",
    prescriptions: [{ ...a, binding: { trackKey: key, ruleKey: a.key } }, b],
  },
];
const raw = [
  {
    key,
    name: "Climbing",
    temporalBasis: "cycle_relative",
    scopeCycleKey: "micro",
    range: { mode: "inherit" },
    recurrence: { kind: "each_cycle_instance", dayIndices: [2] },
    prescriptionRules: [
      {
        key: a.key,
        version: 1,
        when: { dayIndex: 2 },
        snapshot: { title: a.title, notes: a.notes },
      },
    ],
  },
];
test("track draft preserves workout identity and verifies explicit source rules", () => {
  const result = inspectTrackDraft(raw, days, "micro");
  assert.deepEqual(result.tracks, command.tracks);
  assert.equal(result.workouts.length, 2);
  assert.throws(() => inspectTrackDraft([], days, "micro"));
  assert.throws(() =>
    inspectTrackDraft(
      [{ ...raw[0], recurrence: { kind: "each_cycle_instance", dayIndices: [3] } }],
      days,
      "micro",
    ),
  );
  assert.throws(() =>
    normalizeTracks([{ ...command.tracks[0], workoutKeys: [a.key, a.key] }], result.workouts),
  );
});
test("review rejects stale or forged bindings and mismatched counts", () => {
  const { workouts } = inspectTrackDraft(raw, days, "micro");
  const valid = {
    programId: "p",
    command,
    previewHash: "a".repeat(64),
    before: [],
    after: command.tracks,
    boundWorkouts: 1,
    unboundWorkouts: 1,
    repeatCount: 2,
  };
  assert.equal(inspectTrackPreview(valid, "p", command, [], workouts).repeatCount, 2);
  for (const bad of [
    { ...valid, programId: "foreign" },
    { ...valid, boundWorkouts: 2 },
    { ...valid, after: [] },
    { ...valid, repeatCount: 0 },
  ])
    assert.throws(() => inspectTrackPreview(bad, "p", command, [], workouts));
});

test("ordinal selections round-trip, reject inconsistent rules and preserve selection when moving tracks", async () => {
  const { toggleWorkoutRepeat, moveWorkout, workoutOrdinals } =
    await import("./trackAuthoringModel.ts");
  const restricted = toggleWorkoutRepeat(command.tracks, a.key, 2, 2);
  assert.deepEqual(restricted[0].repeatAssignments, [{ workoutKey: a.key, ordinals: [1] }]);
  assert.deepEqual(toggleWorkoutRepeat(restricted, a.key, 1, 2), restricted);
  assert.deepEqual(toggleWorkoutRepeat(restricted, a.key, 2, 2), command.tracks);
  const second = {
    key: "track-00000000-0000-4000-8000-000000000002",
    name: "Other",
    workoutKeys: [b.key],
  };
  const moved = moveWorkout([...restricted, second], a.key, second.key);
  assert.deepEqual(workoutOrdinals(moved[1], a.key, 2), [1]);
  const selectedDays = [
    {
      ...days[0],
      prescriptions: [{ ...a, binding: { trackKey: key, ruleKey: a.key, activeOrdinals: [1] } }, b],
    },
  ];
  const selectedRaw = [
    {
      ...raw[0],
      prescriptionRules: [{ ...raw[0].prescriptionRules[0], when: { dayIndex: 2, ordinals: [1] } }],
    },
  ];
  assert.deepEqual(inspectTrackDraft(selectedRaw, selectedDays, "micro").tracks, restricted);
  assert.throws(() => inspectTrackDraft(raw, selectedDays, "micro"), /Track rules/);
  assert.throws(() =>
    normalizeTracks(
      [{ ...restricted[0], repeatAssignments: [{ workoutKey: a.key, ordinals: [3] }] }],
      [{ ...a, dayIndex: 2 }],
      2,
    ),
  );
  const preview = {
    programId: "p",
    command: { cycleKey: "micro", tracks: restricted },
    previewHash: "a".repeat(64),
    before: command.tracks,
    after: restricted,
    boundWorkouts: 1,
    unboundWorkouts: 1,
    repeatCount: 2,
  };
  assert.equal(
    inspectTrackPreview(
      preview,
      "p",
      preview.command,
      command.tracks,
      [
        { ...a, dayIndex: 2 },
        { ...b, dayIndex: 2 },
      ],
      2,
    ).repeatCount,
    2,
  );
  assert.throws(() =>
    inspectTrackPreview(
      { ...preview, after: command.tracks },
      "p",
      preview.command,
      command.tracks,
      [
        { ...a, dayIndex: 2 },
        { ...b, dayIndex: 2 },
      ],
      2,
    ),
  );
});

test("empty categories and atomic session changes are verified against the before and after catalogs", () => {
  const empty = { key, name: "Climbing", workoutKeys: [] };
  assert.deepEqual(normalizeTracks([empty], []), [empty]);
  const cmd = { ...command, dayEdit: { dayIndex: 2, workouts: [a] } };
  const preview = {
    programId: "p",
    command: cmd,
    previewHash: "a".repeat(64),
    before: [empty],
    after: cmd.tracks,
    boundWorkouts: 1,
    unboundWorkouts: 0,
    repeatCount: 2,
    beforeWorkouts: [],
    afterWorkouts: [a],
  };
  assert.equal(inspectTrackPreview(preview, "p", cmd, [empty], [], 2).boundWorkouts, 1);
  assert.throws(() =>
    inspectTrackPreview({ ...preview, afterWorkouts: [b] }, "p", cmd, [empty], [], 2),
  );
});
