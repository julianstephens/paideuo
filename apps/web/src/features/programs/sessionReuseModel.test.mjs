import assert from "node:assert/strict";
import test from "node:test";
import planning from "../../../../../services/backend/pb_hooks/program-model-v2-athlete-planning.cjs";
import scheduler from "../../../../../services/backend/pb_hooks/program-model-v2-projection.cjs";
import { blankPrescription, editStructuralModel } from "./structuralEditingModel.ts";
import { microcycles, sourceDays } from "./structuralWorkspaceModel.ts";
import {
  copySessionContent,
  prescriptionContent,
  pinForSession,
  routineContent,
  parseSessionLibrary,
} from "./sessionReuseModel.ts";

const basis = { startLocalDate: "2027-01-01", effectiveLocalDate: "2027-01-01", published: false };
const published = { ...basis, effectiveLocalDate: "2027-01-09", published: true };
const v1 = { key: "reusable", version: 1, contentHash: "a".repeat(64) },
  v2 = { ...v1, version: 2, contentHash: "b".repeat(64) };
const snapshot = {
  ...blankPrescription(),
  title: "Limit bouldering",
  sessionType: "climbing",
  plannedDurationMin: 30,
  plannedDurationMax: 30,
  components: [
    {
      key: "component-original",
      name: "Board",
      instructions: "Rest fully",
      classification: "movement",
      durationMin: 30,
      durationMax: 30,
      targets: { climbing: { problemCount: 4, maxAttemptsPerProblem: 3, restSeconds: 180 } },
    },
  ],
};
const fixture = () => {
  let m = editStructuralModel(
    {
      modelVersion: 2,
      programKey: "program",
      timezone: "UTC",
      cycles: [],
      instances: [],
      relativeDays: [],
      tracks: [],
      contributions: [],
    },
    basis,
    { kind: "appendPhase", name: "Foundation", days: 8, repeats: 3 },
  );
  const cycle = microcycles(m)[0];
  m = editStructuralModel(m, basis, { kind: "addTrack", instance: cycle.key, name: "Climbing" });
  m = editStructuralModel(m, basis, {
    kind: "addSession",
    instance: cycle.key,
    day: 1,
    track: m.tracks[0].key,
    snapshot,
    scope: "pattern",
    reuse: v1,
  });
  planning.validate(m);
  return m;
};
const projection = (m) =>
  scheduler.projectSchedule({
    program: {
      key: m.programKey,
      timezone: m.timezone,
      startLocalDate: basis.startLocalDate,
      endLocalDate: "2027-01-24",
    },
    model: m,
  }).prescriptionContributions;
const first = (m, i, n = 1) => sourceDays(m, microcycles(m)[i])[n - 1].sessions[0];
test("shared session pins an exact version and one future update retains earlier occurrence data", () => {
  const m = fixture(),
    c = microcycles(m)[1],
    s = first(m, 1);
  assert.deepEqual(pinForSession(m, c, 1, s.key), v1);
  const other = structuredClone(snapshot);
  other.title = "New board";
  const next = editStructuralModel(m, published, {
    kind: "editSession",
    instance: c.key,
    day: 1,
    assignment: s.key,
    snapshot: other,
    scope: "instance",
    reuse: v2,
  });
  planning.validate(next);
  assert.deepEqual(pinForSession(next, c, 1, first(next, 1).key), v2);
  assert.deepEqual(first(next, 1).prescription, other);
  for (const n of [0, 2]) {
    const cyc = microcycles(next)[n];
    assert.deepEqual(pinForSession(next, cyc, 1, first(next, n).key), v1);
    assert.deepEqual(first(next, n).prescription, snapshot);
  }
  assert.deepEqual(
    projection(next).filter((c) => c.recurrenceOrdinal !== 2),
    projection(m).filter((c) => c.recurrenceOrdinal !== 2),
  );
  assert.throws(
    () =>
      editStructuralModel(m, published, {
        kind: "editSession",
        instance: c.key,
        day: 1,
        assignment: s.key,
        snapshot: other,
        scope: "pattern",
        reuse: v2,
      }),
    /protected earlier/,
  );
});
test("explicit detachment advances rule version and preserves independent content", () => {
  const m = fixture(),
    c = microcycles(m)[0],
    s = first(m, 0);
  const next = editStructuralModel(m, basis, {
    kind: "editSession",
    instance: c.key,
    day: 1,
    assignment: s.key,
    snapshot,
    scope: "pattern",
    reuse: null,
  });
  assert.equal(next.planning.prescriptionLinks.length, 0);
  assert.equal(
    next.tracks[0].prescriptionRules[0].version,
    m.tracks[0].prescriptionRules[0].version + 1,
  );
  assert.deepEqual(first(next, 0).prescription, snapshot);
  assert.equal(m.planning.prescriptionLinks.length, 1);
});
test("reviewed copy, move and removal keep pins on surviving rules without touching library", () => {
  const m = fixture(),
    c = microcycles(m)[1],
    s = first(m, 1);
  let next = editStructuralModel(m, basis, {
    kind: "copyDays",
    instance: c.key,
    from: 1,
    to: [2],
    scope: "instance",
    preserveReuse: true,
  });
  assert.deepEqual(pinForSession(next, c, 2, first(next, 1, 2).key), v1);
  next = editStructuralModel(next, basis, {
    kind: "moveSession",
    instance: c.key,
    day: 1,
    assignment: s.key,
    toDay: 3,
    scope: "instance",
    preserveReuse: true,
  });
  planning.validate(next);
  assert.equal(first(next, 1), undefined);
  assert.deepEqual(pinForSession(next, c, 3, first(next, 1, 3).key), v1);
  next = editStructuralModel(next, basis, {
    kind: "removeSession",
    instance: c.key,
    day: 3,
    assignment: first(next, 1, 3).key,
    scope: "instance",
    preserveReuse: true,
  });
  planning.validate(next);
  assert.equal(next.planning.prescriptionLinks.length, 2);
  assert.deepEqual(first(next, 0).prescription, snapshot);
});
test("copy strips only AM/PM from shared content and creates independent component/routine identities", () => {
  const components = routineContent(
    [
      {
        title: "Pull",
        instructions: "",
        classification: "strength",
        targets: { sets: 2, reps: "5" },
      },
    ],
    "Pulling",
    2,
    24,
  );
  const original = { ...snapshot, trainingPeriod: "pm", components };
  const copy = copySessionContent(original);
  assert.equal(prescriptionContent(original).trainingPeriod, undefined);
  assert.equal(copy.trainingPeriod, "pm");
  assert.notEqual(copy.components[0].key, components[0].key);
  assert.notEqual(copy.components[0].routine.id, components[0].routine.id);
  assert.equal(copy.components[0].routine.id, copy.components[1].routine.id);
  assert.deepEqual(
    copy.components.map((c) => c.routine.round),
    [1, 2],
  );
  assert.throws(() => routineContent([{ title: "Pull" }], "Pulling", 3, 2), /component limit/);
});
test("library rejects malformed chains and preserves old active versions when head is archived", () => {
  const version = {
    ...v1,
    kind: "sessionPrescription",
    payload: { title: snapshot.title, status: "active", prescription: snapshot },
  };
  const archive = { ...version, ...v2, payload: { ...version.payload, status: "archived" } };
  assert.deepEqual(
    parseSessionLibrary({
      sessionPrescription: [{ key: v1.key, latest: archive, versions: [version, archive] }],
    })[0].versions[0],
    version,
  );
  assert.throws(
    () =>
      parseSessionLibrary({
        sessionPrescription: [{ key: v1.key, latest: archive, versions: [archive] }],
      }),
    /verified/,
  );
});
