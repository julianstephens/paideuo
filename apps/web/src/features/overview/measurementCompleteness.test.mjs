import assert from "node:assert/strict";
import test from "node:test";
import { missingRequiredMeasurements } from "./measurementCompleteness.ts";
import { planningDecisions } from "./attention.ts";

const component = (key, fields, extra = {}) => ({
  key,
  name: key,
  targets: { requiredMeasurements: fields },
  ...extra,
});
const session = (components, results = [], extra = {}) => ({
  id: "workout",
  programId: "program",
  scheduledDate: "2026-12-09",
  timezone: "America/New_York",
  status: "completed",
  prescription: { title: "Training", sessionType: "strength", components },
  completion: { completedDate: "2026-12-09" },
  componentResults: results,
  ...extra,
});
const fields = (workout) => missingRequiredMeasurements(workout).map((item) => item.field);
test("legacy targets and optional components never imply required measurement", () => {
  assert.deepEqual(
    fields(
      session([
        { key: "legacy", name: "Legacy", targets: { sets: 3, reps: "5" } },
        component("optional", ["duration"], { optional: true }),
      ]),
    ),
    [],
  );
});
test("missing values differ from explicit zero and lower-than-target outcomes", () => {
  const c = component("squat", ["sets", "load", "reps", "rpe", "duration"]);
  assert.deepEqual(fields(session([c])), ["sets", "load", "reps", "rpe", "duration"]);
  assert.deepEqual(fields(session([c], [{ componentKey: "squat", sets: 0, durationMin: 0 }])), []);
  assert.deepEqual(
    fields(
      session(
        [c],
        [
          {
            componentKey: "squat",
            sets: 1,
            load: { value: 0, unit: "kg" },
            reps: "3",
            rpe: 6,
            durationMin: 1,
          },
        ],
      ),
    ),
    [],
  );
});
test("complete per-set evidence accepted; partial evidence remains missing", () => {
  const c = component("squat", ["sets", "load", "reps", "rpe"]);
  const set = { load: { value: 20, unit: "kg" }, reps: "3", rpe: 6 };
  assert.deepEqual(fields(session([c], [{ componentKey: "squat", strengthSets: [set] }])), []);
  assert.deepEqual(
    fields(session([c], [{ componentKey: "squat", sets: 2, strengthSets: [set] }])),
    ["load", "reps", "rpe"],
  );
});
test("aerobic measurements require matching protocol and actual observation", () => {
  const protocol = { kind: "cycling_4x4" };
  const c = component("bike", ["aerobicWatts", "aerobicTalk"], { samplingProtocol: protocol });
  const logged = (log) =>
    session([c], [], {
      completion: {
        aerobicMeasurements: [{ componentKey: "bike", protocol, samples: [], ...log }],
      },
    });
  assert.deepEqual(fields(logged({})), ["aerobicWatts", "aerobicTalk"]);
  assert.deepEqual(fields(logged({ consoleWatts: 0, samples: [{ talk: "EQ" }] })), []);
  assert.deepEqual(fields(logged({ protocol: { kind: "walking" }, consoleWatts: 10 })), [
    "aerobicWatts",
    "aerobicTalk",
  ]);
});
test("one contextual decision per completed required workout; clears with results", () => {
  const derive = (sessions) =>
    planningDecisions({
      sessions,
      programId: "program",
      pendingRevisions: false,
      now: new Date("2026-12-10"),
    });
  const components = [component("a", ["sets", "rpe"]), component("b", ["duration"])];
  const incomplete = session(components);
  const [item] = derive([incomplete, incomplete]);
  assert.equal(derive([incomplete, incomplete]).length, 1);
  assert.equal(item.kind, "incomplete-required-record");
  assert.equal(item.evidence.length, 3);
  assert.equal(item.to, "/schedule?view=week&date=2026-12-09&session=workout&log=true");
  assert.deepEqual(
    derive([
      session(components, [
        { componentKey: "a", sets: 1, rpe: 5 },
        { componentKey: "b", durationMin: 0 },
      ]),
    ]),
    [],
  );
  assert.deepEqual(fields({ ...incomplete, status: "skipped" }), []);
  assert.deepEqual(
    fields({ ...incomplete, prescription: { ...incomplete.prescription, optional: true } }),
    [],
  );
});

test("unavailable evidence resolves attention without becoming a recorded value", () => {
  const c = component("squat", ["rpe"]);
  const workout = session([c], [], {
    completion: {
      unavailableMeasurements: [
        {
          measurement: { scope: "component", componentKey: "squat", field: "rpe" },
          reason: "not recorded",
        },
      ],
    },
  });
  assert.deepEqual(fields(workout), []);
  assert.equal(missingRequiredMeasurements(workout, true).length, 1);
});
test("interval requirements count reached slots only and acknowledge individually", () => {
  const protocol = { kind: "cycling_4x4", requiredCueMeasurements: ["watts"] };
  const c = component("bike", [], {
    samplingProtocol: protocol,
    targets: { repetitions: 1, work_seconds: 240 },
  });
  const workout = session([c], [{ componentKey: "bike", durationMin: 2 }], {
    completion: {
      aerobicMeasurements: [
        { componentKey: "bike", protocol, samples: [{ bout: 1, minute: 1, watts: 0 }] },
      ],
    },
  });
  const [missing] = missingRequiredMeasurements(workout);
  assert.equal(missing.measurement.cueKey, "bout:1:minute:2");
  workout.completion.unavailableMeasurements = [
    { measurement: missing.measurement, reason: "Not recorded" },
  ];
  assert.deepEqual(fields(workout), []);
  assert.equal(missingRequiredMeasurements(workout, true).length, 1);
});
test("continuous and walking cues respect actual duration and field identity", () => {
  for (const [kind, requiredCueMeasurements, durationMin, expected] of [
    ["cycling_continuous", ["watts", "talk"], 11, 4],
    ["cycling_endurance", ["watts", "talk"], 25, 4],
    ["cycling_benchmark", ["watts", "talk"], 10, 5],
    ["walking", ["talk"], 21, 2],
    ["walking_intervals", ["talk"], 3, 2],
    ["run_walk", [], 30, 0],
  ]) {
    const c = component("a", [], {
      samplingProtocol: { kind, requiredCueMeasurements },
      targets: { repetitions: 2, work_seconds: 120, rest_seconds: 60 },
    });
    assert.equal(fields(session([c], [{ componentKey: "a", durationMin }])).length, expected, kind);
    assert.equal(fields(session([c])).length, 0, "Unknown execution duration");
  }
});

test("componentless workouts support independent session requirements", () => {
  const workout = session([], [], {
    prescription: {
      title: "Climb",
      sessionType: "climbing",
      components: [],
      requiredMeasurements: ["duration", "rpe"],
    },
  });
  assert.deepEqual(fields(workout), ["duration", "rpe"]);
  workout.completion.unavailableMeasurements = [
    { measurement: { scope: "session", field: "rpe" }, reason: "not recorded" },
  ];
  assert.deepEqual(fields(workout), ["duration"]);
  workout.completion.actualDurationMin = 0;
  assert.deepEqual(fields(workout), []);
  assert.equal(missingRequiredMeasurements(workout, true).length, 1);
});
