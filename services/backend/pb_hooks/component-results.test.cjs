/* oxlint-disable import/no-commonjs */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");

global.BadRequestError = class BadRequestError extends Error {};
global.$security = {
  randomString: () => "generated-component-key",
};
global.__hooks = __dirname;

const compile = (filename, replacements = {}) => {
  const result = new Module(filename);
  result.filename = filename;
  result.paths = Module._nodeModulePaths(path.dirname(filename));
  const nativeRequire = Module.prototype.require.bind(result);
  result.require = (id) => replacements[id] ?? nativeRequire(id);
  result._compile(fs.readFileSync(filename, "utf8"), filename);
  return result.exports;
};
const { parseResults, resultData } = compile(path.join(__dirname, "component-results.js"), {
  [path.join(__dirname, "import-schemas.js")]: compile(path.join(__dirname, "import-schemas.js")),
});
const componentTargets = compile(path.join(__dirname, "component-targets.js"));
const prescriptionComponents = compile(path.join(__dirname, "prescription-components.js"), {
  [path.join(__dirname, "component-targets.js")]: componentTargets,
});
const parsePrescription = compile(path.join(__dirname, "workout-prescriptions.js"), {
  [path.join(__dirname, "prescription-components.js")]: prescriptionComponents,
});

const snapshot = {
  components: [
    { key: "front-squat", name: "Front squat" },
    { key: "row", name: "Row" },
  ],
};

test("component results preserve optional values independently", () => {
  assert.deepEqual(
    parseResults(
      [
        {
          componentKey: "front-squat",
          load: { value: 60, unit: "kg" },
          sets: 3,
          reps: "5",
          rpe: 6,
          notes: "Solid",
          observation: {
            category: "knee_tracking",
            severity: "mild",
            context: "At the bottom",
            notes: "Left knee",
          },
        },
      ],
      snapshot,
    ),
    [
      {
        componentKey: "front-squat",
        load: { value: 60, unit: "kg" },
        sets: 3,
        reps: "5",
        rpe: 6,
        durationMin: null,
        rounds: null,
        runningMin: null,
        walkingMin: null,
        continuousBoutMin: null,
        aerobicModality: null,
        notes: "Solid",
        observation: {
          category: "knee_tracking",
          severity: "mild",
          context: "At the bottom",
          notes: "Left knee",
        },
      },
    ],
  );
});

test("per-set notes round-trip, retain set identity, and reject oversized content", () => {
  const input = [
    {
      componentKey: "front-squat",
      sets: 2,
      strengthSets: [
        {
          setNumber: 1,
          load: { value: 60, unit: "kg" },
          reps: "5",
          rpe: 7,
          recordedAt: 1796900000000,
          notes: "Knees tracked well",
        },
        { setNumber: 3, load: null, reps: "3", rpe: null, recordedAt: null },
      ],
    },
  ];
  const result = parseResults(input, snapshot)[0];
  assert.deepEqual(
    result.strengthSets.map((set) => [set.setNumber, set.notes]),
    [
      [1, "Knees tracked well"],
      [3, ""],
    ],
  );
  const stored = {
    getString: (name) =>
      ({
        component_key: "front-squat",
        strength_sets: JSON.stringify(result.strengthSets),
      })[name] ?? "",
  };
  assert.equal(resultData(stored).strengthSets[0].notes, "Knees tracked well");
  assert.throws(
    () =>
      parseResults(
        [
          {
            componentKey: "front-squat",
            strengthSets: [{ setNumber: 1, notes: "x".repeat(10001) }],
          },
        ],
        snapshot,
      ),
    /Set note must be/,
  );
  assert.throws(
    () =>
      parseResults(
        [
          {
            componentKey: "front-squat",
            strengthSets: [{ setNumber: 1, notes: 42 }],
          },
        ],
        snapshot,
      ),
    /Set note must be/,
  );
});

test("web completion edits preserve Android set notes when strengthSets are omitted", () => {
  const previouslySaved = [
    {
      componentKey: "front-squat",
      strengthSets: [
        { setNumber: 2, notes: "From Android", load: null, reps: "4", rpe: null, recordedAt: null },
      ],
    },
  ];
  const edited = parseResults(
    [{ componentKey: "front-squat", notes: "Session edited on web" }],
    snapshot,
    previouslySaved,
  );
  assert.deepEqual(edited[0].strengthSets, previouslySaved[0].strengthSets);
  assert.equal(edited[0].notes, "Session edited on web");
});

test("component results must reference unique snapshot components", () => {
  assert.throws(
    () => parseResults([{ componentKey: "missing", notes: "" }], snapshot),
    /unique components in this workout/,
  );
  assert.throws(
    () =>
      parseResults([{ componentKey: "front-squat" }, { componentKey: "front-squat" }], snapshot),
    /unique components in this workout/,
  );
});

test("component result validation rejects invalid or partial values", () => {
  assert.throws(
    () => parseResults([{ componentKey: "front-squat", load: { value: 60, unit: "" } }], snapshot),
    /load and a unit/,
  );
  assert.throws(
    () => parseResults([{ componentKey: "front-squat", rpe: 11 }], snapshot),
    /RPE from 1 to 10/,
  );
  assert.throws(
    () =>
      parseResults(
        [
          {
            componentKey: "front-squat",
            observation: { category: "knee_tracking", severity: "severe" },
          },
        ],
        snapshot,
      ),
    /valid component observation severity/,
  );
});

test("result records expose missing values as null", () => {
  const record = {
    getString: (field) =>
      ({
        component_key: "front-squat",
        actual_load: "null",
        sets_completed: "null",
        reps_completed: "",
        rpe: "null",
        actual_duration_min: "null",
        rounds: "null",
        running_min: "null",
        walking_min: "null",
        continuous_bout_min: "null",
        aerobic_modality: "",
        notes: "",
        observation: "null",
      })[field] ?? "",
  };
  assert.deepEqual(resultData(record), {
    componentKey: "front-squat",
    load: null,
    sets: null,
    reps: null,
    rpe: null,
    durationMin: null,
    rounds: null,
    runningMin: null,
    walkingMin: null,
    continuousBoutMin: null,
    aerobicModality: null,
    notes: "",
    observation: null,
  });
});

test("snapshot component keys are generated and preserved", () => {
  const fields = {
    title: "Strength",
    sessionType: "strength",
    components: [{ name: "Squat", instructions: "" }],
  };
  assert.equal(parsePrescription(fields).components[0].key, "generated-component-key");
  assert.equal(
    parsePrescription({
      ...fields,
      components: [{ ...fields.components[0], key: "existing-component-key" }],
    }).components[0].key,
    "existing-component-key",
  );
});

test("snapshot component identifiers are unique", () => {
  assert.throws(
    () =>
      parsePrescription({
        title: "Strength",
        sessionType: "strength",
        components: [
          { key: "same", name: "Squat" },
          { key: "same", name: "Press" },
        ],
      }),
    /unique identifiers/,
  );
});

test("explicit measurement requirements survive prescription target validation", () => {
  const targets = { sets: 3, requiredMeasurements: ["sets", "rpe", "load"] };
  assert.deepEqual(componentTargets(targets, 1), targets);
  for (const value of [["hr"], ["sets", "sets"], "sets", null]) {
    assert.throws(() => componentTargets({ requiredMeasurements: value }, 1), /invalid/);
  }
});
