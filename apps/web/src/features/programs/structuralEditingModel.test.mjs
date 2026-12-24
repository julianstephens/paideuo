import assert from "node:assert/strict";
import test from "node:test";
import domain from "../../../../../services/backend/pb_hooks/program-model-v2-domain.cjs";
import scheduler from "../../../../../services/backend/pb_hooks/program-model-v2-projection.cjs";
import { blankPrescription, editStructuralModel } from "./structuralEditingModel.ts";
import { microcycles, sourceDays } from "./structuralWorkspaceModel.ts";

let counter = 0;
const keys = (p) => p + "-00000000-0000-4000-8000-" + String(++counter).padStart(12, "0");
const basis = { startLocalDate: "2027-01-01", effectiveLocalDate: "2027-01-01", published: false };
const snapshot = (title) => ({
  ...blankPrescription(),
  title,
  sessionType: "climbing",
  components: [
    {
      key: "existing",
      name: "Board",
      instructions: "Limit",
      durationMin: 20,
      durationMax: 30,
      classification: "movement",
      targets: { sets: 3 },
    },
  ],
});
const empty = () => ({
  modelVersion: 2,
  programKey: "program",
  timezone: "America/New_York",
  cycles: [],
  instances: [],
  relativeDays: [],
  tracks: [],
  contributions: [],
});
const apply = (m, command, b = basis) => {
  const after = editStructuralModel(m, b, command, keys);
  assert.equal(domain.validateModelGraph(after), true);
  return after;
};
const project = (m) => {
  const end = Math.max(...microcycles(m).map((i) => i.endRelativeDayExclusive)) - 2;
  const value = scheduler.projectSchedule({
    program: {
      key: m.programKey,
      timezone: m.timezone,
      startLocalDate: basis.startLocalDate,
      endLocalDate: new Date(Date.UTC(2027, 0, 1 + end)).toISOString().slice(0, 10),
    },
    model: m,
  });
  assert.deepEqual(value.conflicts, []);
  assert.deepEqual(value.unknown, []);
  assert.equal(value.relativeDayBindings.length, value.prescriptionContributions.length);
  return value.prescriptionContributions;
};
const fixture = () => {
  let m = apply(empty(), { kind: "appendPhase", name: "Base", days: 9, repeats: 3 });
  const instance = microcycles(m)[0].key;
  m = apply(m, { kind: "addTrack", instance, name: "Climbing" });
  const track = m.tracks[0].key;
  m = apply(m, {
    kind: "addSession",
    instance,
    day: 1,
    track,
    snapshot: snapshot("Volume"),
    scope: "pattern",
  });
  return { m, instance, track, assignment: m.relativeDays[0].prescriptions[0].key };
};
test("empty canonical draft supports independent mesocycles, repeat length, reordering, and new pattern", () => {
  let m = apply(empty(), { kind: "appendPhase", name: "Base", days: 9, repeats: 2 });
  const [first, second] = microcycles(m);
  const phase = first.parentKey;
  m = apply(m, { kind: "appendIndependent", instance: phase, days: 5 });
  m = apply(m, { kind: "appendPhase", name: "Peak", days: 4, repeats: 1 });
  m = apply(m, { kind: "resizePattern", instance: first.key, days: 8 });
  m = apply(m, { kind: "moveCycle", instance: second.key, direction: -1 });
  assert.deepEqual(
    microcycles(m).map((i) => [i.startRelativeDay, i.endRelativeDayExclusive]),
    [
      [1, 9],
      [9, 17],
      [17, 22],
      [22, 26],
    ],
  );
  assert.equal(microcycles(m)[0].key, second.key);
  assert.equal(microcycles(m)[1].key, first.key);
  m = apply(m, { kind: "removeCycle", instance: first.key });
  assert.equal(microcycles(m).length, 3);
});
test("one-instance content change leaves prior and other contribution identity, version and full component data unchanged", () => {
  const { m, assignment } = fixture();
  const before = structuredClone(m);
  const original = project(m);
  const second = microcycles(m)[1];
  const published = { ...basis, effectiveLocalDate: "2027-01-10", published: true };
  const after = apply(
    m,
    {
      kind: "editSession",
      instance: second.key,
      day: 1,
      assignment,
      scope: "instance",
      snapshot: snapshot("Limit"),
    },
    published,
  );
  assert.deepEqual(m, before);
  const contributions = project(after);
  assert.deepEqual(
    contributions.filter((c) => c.recurrenceOrdinal !== 2),
    original.filter((c) => c.recurrenceOrdinal !== 2),
  );
  assert.equal(
    contributions.find((c) => c.recurrenceOrdinal === 2).prescriptionSnapshot.title,
    "Limit",
  );
  assert.equal(sourceDays(after, second)[0].sessions[0].prescription.components[0].targets.sets, 3);
  assert.throws(
    () =>
      apply(
        m,
        {
          kind: "editSession",
          instance: second.key,
          day: 1,
          assignment,
          scope: "pattern",
          snapshot: snapshot("Unsafe"),
        },
        published,
      ),
    /protected earlier/,
  );
});
test("single-repeat move and deletion preserve other repeat identities; protected rest blocks atomic bulk paste", () => {
  let { m, instance, assignment } = fixture();
  const original = project(m);
  const cycle = microcycles(m)[1];
  m = apply(m, {
    kind: "moveSession",
    instance: cycle.key,
    day: 1,
    toDay: 4,
    assignment,
    scope: "instance",
  });
  assert.deepEqual(
    project(m).filter((c) => c.recurrenceOrdinal !== 2),
    original.filter((c) => c.recurrenceOrdinal !== 2),
  );
  const moved = sourceDays(m, cycle)[3].sessions[0];
  assert.equal(sourceDays(m, cycle)[0].sessions.length, 0);
  m = apply(m, {
    kind: "removeSession",
    instance: cycle.key,
    day: 4,
    assignment: moved.key,
    scope: "instance",
  });
  assert.equal(project(m).length, 2);
  m = apply(m, { kind: "dayKind", instance, days: [5], dayKind: "rest", protectedRest: true });
  const before = structuredClone(m);
  assert.throws(
    () => apply(m, { kind: "copyDays", instance, from: 1, to: [2, 5], scope: "pattern" }),
    /rest/,
  );
  assert.deepEqual(m, before);
  m = apply(m, { kind: "copyDays", instance, from: 1, to: [2, 3], scope: "pattern" });
  assert.equal(project(m).length, 8);
  m = apply(m, { kind: "clearDays", instance, days: [2, 3], scope: "pattern" });
  assert.equal(project(m).length, 2);
  assert.throws(() => apply(m, { kind: "resizePattern", instance, days: 3 }), /Clear assignments/);
});
test("pinned prescriptions and explicit placements cannot disappear or be replaced by structural edits", () => {
  const { m, instance, track, assignment } = fixture();
  m.planning = {
    prescriptionLinks: [
      { trackKey: track, ruleKey: assignment, prescription: { key: "immutable", revision: 1 } },
    ],
    placements: [{ cycleKey: microcycles(m)[0].cycleKey, dayIndex: 1, assignmentKey: assignment }],
  };
  const before = structuredClone(m);
  assert.throws(
    () =>
      editStructuralModel(m, basis, {
        kind: "editSession",
        instance,
        day: 1,
        assignment,
        scope: "pattern",
        snapshot: snapshot("Changed"),
      }),
    /pinned/,
  );
  assert.throws(
    () =>
      editStructuralModel(m, basis, {
        kind: "removeSession",
        instance,
        day: 1,
        assignment,
        scope: "pattern",
      }),
    /placement/,
  );
  assert.deepEqual(m, before);
  const next = editStructuralModel(
    m,
    basis,
    { kind: "appendPhase", name: "Peak", days: 4, repeats: 1 },
    keys,
  );
  assert.deepEqual(next.planning, m.planning);
});
test("append repeat inherits base assignments but not individual additions; identity survives reflow", () => {
  let { m, instance, track } = fixture();
  const last = microcycles(m).at(-1);
  m = apply(m, {
    kind: "addSession",
    instance: last.key,
    day: 2,
    track,
    snapshot: snapshot("Once"),
    scope: "instance",
  });
  m = apply(m, { kind: "appendRepeat", instance: last.key });
  const fourth = microcycles(m).at(-1);
  assert.deepEqual(
    sourceDays(m, fourth).flatMap((d) => d.sessions.map((s) => s.prescription.title)),
    ["Volume"],
  );
  assert.equal(project(m).length, 5);
  assert.throws(
    () => apply(m, { kind: "dayKind", instance, days: [1], dayKind: "rest", protectedRest: true }),
    /Clear training/,
  );
});

test("macrocycle creation and inserting an independent mesocycle reflow the hierarchy without replacing existing instance keys", () => {
  let m = apply(empty(), {
    kind: "appendMacro",
    name: "Season",
    phaseName: "Base",
    days: 9,
    repeats: 2,
    preset: "two-on-v1",
  });
  const original = microcycles(m).map((i) => i.key);
  const macro = m.instances.find(
    (i) => m.cycles.find((c) => c.key === i.cycleKey).kind === "macro",
  );
  assert.equal(sourceDays(m, microcycles(m)[0])[2].kind, "rest");
  m = apply(m, { kind: "appendPhase", name: "Standalone", days: 4, repeats: 1 });
  const standalone = microcycles(m).at(-1).key;
  m = apply(m, { kind: "appendPhase", name: "Peak", days: 5, repeats: 1, macro: macro.key });
  assert.deepEqual(
    microcycles(m)
      .slice(0, 2)
      .map((i) => i.key),
    original,
  );
  assert.equal(microcycles(m).at(-1).key, standalone);
  assert.equal(microcycles(m).at(-1).startRelativeDay, 24);
  const season = m.instances.find((i) => i.key === macro.key);
  assert.equal(season.endRelativeDayExclusive, 24);
  m = apply(m, { kind: "renameMacro", instance: season.key, name: "Season 2027" });
  assert.equal(m.cycles.find((c) => c.key === season.cycleKey).objectives[0], "Season 2027");
});

test("unpublished one-cycle structural override preserves other shared repeats and copies the selected prescription", () => {
  const { m, assignment } = fixture();
  const [first, second, third] = microcycles(m);
  const variant = apply(m, {
    kind: "editSession",
    instance: second.key,
    day: 1,
    assignment,
    scope: "instance",
    snapshot: snapshot("Limit"),
  });
  const next = apply(variant, {
    kind: "resizePattern",
    instance: second.key,
    days: 10,
    scope: "instance",
  });
  const [a, b, c] = microcycles(next);
  assert.deepEqual([a.key, b.key, c.key], [first.key, second.key, third.key]);
  assert.deepEqual([a.cycleKey, c.cycleKey], [first.cycleKey, third.cycleKey]);
  assert.notEqual(b.cycleKey, second.cycleKey);
  assert.deepEqual(
    [
      a.endRelativeDayExclusive - a.startRelativeDay,
      b.endRelativeDayExclusive - b.startRelativeDay,
      c.endRelativeDayExclusive - c.startRelativeDay,
    ],
    [9, 10, 9],
  );
  assert.deepEqual(
    [a, b, c].map((i) => sourceDays(next, i)[0].sessions[0].prescription.title),
    ["Volume", "Limit", "Volume"],
  );
  assert.equal(project(next).length, 3);
  const rest = apply(next, {
    kind: "dayKind",
    instance: b.key,
    scope: "instance",
    days: [4],
    dayKind: "rest",
    protectedRest: true,
  });
  assert.equal(sourceDays(rest, b)[3].protectedRest, true);
  assert.equal(sourceDays(rest, a)[3].protectedRest, false);
  assert.throws(
    () =>
      apply(
        m,
        { kind: "resizePattern", instance: second.key, days: 10, scope: "instance" },
        { ...basis, published: true },
      ),
    /unpublished/,
  );
});

test("matrix copy appends only to the explicit destination occurrence and retains original prescriptions", () => {
  let { m, track, assignment } = fixture();
  const [first, second, third] = microcycles(m);
  m = apply(m, {
    kind: "copySession",
    instance: second.key,
    source: first.key,
    day: 1,
    assignment,
    track,
    scope: "instance",
  });
  assert.deepEqual(
    [first, second, third].map((i) => sourceDays(m, i)[0].sessions.length),
    [1, 2, 1],
  );
  assert.equal(project(m).length, 4);
  assert.throws(
    () =>
      apply(m, {
        kind: "copySession",
        instance: third.key,
        source: first.key,
        day: 1,
        assignment,
        track: "missing",
        scope: "instance",
      }),
    /track/i,
  );
});
