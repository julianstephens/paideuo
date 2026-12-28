import assert from "node:assert/strict";
import test from "node:test";
import domain from "../../../../../services/backend/pb_hooks/program-model-v2-domain.cjs";
import scheduler from "../../../../../services/backend/pb_hooks/program-model-v2-projection.cjs";
import planning from "../../../../../services/backend/pb_hooks/program-model-v2-athlete-planning.cjs";
import { blankPrescription, editStructuralModel } from "./structuralEditingModel.ts";
import { canonicalTrackColor, trackColorMap } from "./phaseTrackColors.ts";
import { microcycles, sourceDays, trackDisplayName } from "./structuralWorkspaceModel.ts";
import {
  saveProgramTrack,
  defaultTrackPriority,
  saveDayPolicy,
  planSessionPlacement,
  placementIssues,
} from "./programPlanningModel.ts";

let counter = 0;
const keys = (prefix) => prefix + "-00000000-0000-4000-8000-" + String(++counter).padStart(12, "0");
const basis = { startLocalDate: "2027-01-01", effectiveLocalDate: "2027-01-01", published: false };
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
const edit = (m, cmd) => editStructuralModel(m, basis, cmd, keys);
const validate = (m) => {
  assert.equal(domain.validateModelGraph(m), true);
  assert.doesNotThrow(() => planning.validate(m));
};
const snapshot = (title) => ({
  ...blankPrescription(),
  title,
  sessionType: "climbing",
  plannedDurationMin: 20,
  plannedDurationMax: 30,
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
const fixture = (trainingPeriod) => {
  let m = edit(empty(), { kind: "appendPhase", name: "Base", days: 9, repeats: 3 });
  const [first, second, third] = microcycles(m);
  m = saveProgramTrack(
    m,
    basis,
    { name: "Climbing", objective: "Volume", bind: [], createPatterns: [first.cycleKey] },
    keys,
  );
  const track = m.tracks[0].key;
  m = edit(m, {
    kind: "addSession",
    instance: first.key,
    day: 1,
    track,
    snapshot: { ...snapshot("Volume"), ...(trainingPeriod ? { trainingPeriod } : {}) },
    scope: "pattern",
  });
  validate(m);
  return { m, first, second, third, track, assignment: sourceDays(m, first)[0].sessions[0].key };
};
const policy = (cycleKey, dayIndex, overrides = {}) => ({
  cycleKey,
  dayIndex,
  flexibility: "movable",
  maxDurationMinutes: 90,
  windows: [
    {
      key: "morning",
      startLocalTime: "07:00",
      endLocalTime: "10:00",
      location: "Gym",
      equipment: ["Board"],
    },
  ],
  ...overrides,
});
const placement = (startLocalTime = "07:00", overrides = {}) => ({
  windowKey: "morning",
  startLocalTime,
  durationMinutes: 30,
  flexibility: "movable",
  location: "Gym",
  equipment: ["Board"],
  ...overrides,
});
const project = (m) =>
  scheduler.projectSchedule({
    program: {
      key: m.programKey,
      timezone: m.timezone,
      startLocalDate: basis.startLocalDate,
      endLocalDate: new Date(
        Date.UTC(2027, 0, Math.max(...microcycles(m).map((c) => c.endRelativeDayExclusive)) - 1),
      )
        .toISOString()
        .slice(0, 10),
    },
    model: m,
  });
const assess = (m, cycleKey, dayIndex) => {
  validate(m);
  const backend = planning
    .assess(m, project(m))
    .map((x) => x.code)
    .sort();
  const client = placementIssues(m, basis, cycleKey, dayIndex)
    .map((x) => x.code)
    .sort();
  assert.deepEqual(client, backend);
  return backend;
};

test("program track identity is explicit across phases; renaming does not rewrite local assignments or history", () => {
  const { m, first, second, track } = fixture();
  let next = edit(m, { kind: "appendPhase", name: "Peak", days: 5, repeats: 1 });
  const peak = microcycles(next).at(-1);
  next = edit(next, { kind: "addTrack", instance: peak.key, name: "Climbing" });
  const local = next.tracks.at(-1).key,
    global = next.planning.trainingTracks[0].key;
  assert.equal(next.planning.trackPhaseBindings.length, 1);
  next = saveProgramTrack(
    next,
    basis,
    { key: global, name: "Board climbing", objective: "Power", bind: [local], createPatterns: [] },
    keys,
  );
  validate(next);
  assert.equal(next.planning.trackPhaseBindings.length, 2);
  assert.equal(trackDisplayName(next, track), "Board climbing");
  assert.equal(trackDisplayName(next, local), "Board climbing");
  assert.deepEqual(
    next.tracks.find((t) => t.key === track),
    m.tracks[0],
  );
  assert.throws(
    () =>
      saveProgramTrack(
        next,
        { ...basis, published: true, effectiveLocalDate: "2027-01-10" },
        { key: global, name: "Changed", objective: "", bind: [], createPatterns: [] },
        keys,
      ),
    /protected/,
  );
  const fork = edit(next, {
    kind: "resizePattern",
    instance: second.key,
    days: 8,
    scope: "instance",
  });
  validate(fork);
  const clonedTrack = fork.tracks.find(
    (t) => t.scopeCycleKey === microcycles(fork).find((c) => c.key === second.key).cycleKey,
  );
  assert.equal(trackDisplayName(fork, clonedTrack.key), "Board climbing");
  assert.equal(microcycles(fork).find((c) => c.key === first.key).cycleKey, first.cycleKey);
});

test("day policies and explicit recovery pins respect constraints and historical boundary", () => {
  const { m, first } = fixture();
  const p = policy(first.cycleKey, 1);
  assert.throws(
    () =>
      saveDayPolicy(
        m,
        basis,
        first.key,
        { ...p, windows: [...p.windows, { ...p.windows[0], key: "overlap" }] },
        1,
      ),
    /overlap/,
  );
  let next = saveDayPolicy(m, basis, first.key, p, 1);
  assert.deepEqual(assess(next, first.cycleKey, 1), Array(3).fill("missing_session_placement"));
  next = edit(next, {
    kind: "dayKind",
    instance: first.key,
    days: [2],
    dayKind: "rest",
    protectedRest: true,
    scope: "pattern",
  });
  const recovery = { key: "recovery", version: 1, contentHash: "a".repeat(64) };
  assert.throws(
    () => saveDayPolicy(next, basis, first.key, policy(first.cycleKey, 2), 2),
    /Protected rest/,
  );
  next = saveDayPolicy(
    next,
    basis,
    first.key,
    policy(first.cycleKey, 2, {
      flexibility: "fixed",
      windows: [],
      maxDurationMinutes: 0,
      recoveryProtocol: recovery,
    }),
    2,
  );
  validate(next);
  assert.deepEqual(next.planning.dayPolicies[1].recoveryProtocol, recovery);
  assert.throws(
    () =>
      saveDayPolicy(
        next,
        { ...basis, published: true, effectiveLocalDate: "2027-01-10" },
        microcycles(next)[1].key,
        p,
        1,
      ),
    /earlier protected cycle/,
  );
});

test("shared and one-occurrence placements match backend projection, preserve other repeats and reject rest", () => {
  const { m, first, second, third, assignment } = fixture();
  let next = saveDayPolicy(m, basis, first.key, policy(first.cycleKey, 1), 1);
  next = saveDayPolicy(next, basis, first.key, policy(first.cycleKey, 2), 2);
  next = planSessionPlacement(
    next,
    basis,
    {
      instance: first.key,
      day: 1,
      assignment,
      destination: 1,
      scope: "pattern",
      placement: placement(),
    },
    keys,
  ).model;
  assert.deepEqual(assess(next, first.cycleKey, 1), []);
  assert.throws(
    () => saveDayPolicy(next, basis, first.key, policy(first.cycleKey, 1, { windows: [] }), 1),
    /window/,
  );
  const baseline = structuredClone(next);
  const changed = planSessionPlacement(
    next,
    basis,
    {
      instance: second.key,
      day: 1,
      assignment,
      destination: 1,
      scope: "instance",
      placement: placement("08:00"),
    },
    keys,
  );
  next = changed.model;
  assert.deepEqual(assess(next, first.cycleKey, 1), []);
  assert.deepEqual(changed.dates, ["2027-01-10"]);
  for (const c of [first, second, third]) {
    const s = sourceDays(next, c)[0].sessions[0];
    assert.equal(
      next.planning.placements.find((p) => p.assignmentKey === s.key).startLocalTime,
      c.key === second.key ? "08:00" : "07:00",
    );
    assert.deepEqual(s.prescription, sourceDays(baseline, c)[0].sessions[0].prescription);
  }
  const moved = planSessionPlacement(
    next,
    basis,
    {
      instance: second.key,
      day: 1,
      assignment: changed.assignment,
      destination: 2,
      scope: "instance",
      placement: placement("08:30"),
    },
    keys,
  );
  next = moved.model;
  validate(next);
  assert.deepEqual(planning.assess(next, project(next)), []);
  assert.equal(sourceDays(next, second)[0].sessions.length, 0);
  assert.equal(sourceDays(next, second)[1].sessions.length, 1);
  assert.equal(sourceDays(next, first)[0].sessions.length, 1);
  next = edit(next, {
    kind: "dayKind",
    instance: first.key,
    days: [3],
    dayKind: "rest",
    protectedRest: true,
    scope: "pattern",
  });
  assert.throws(
    () =>
      planSessionPlacement(
        next,
        basis,
        {
          instance: first.key,
          day: 1,
          assignment: sourceDays(next, first)[0].sessions[0].key,
          destination: 3,
          scope: "instance",
          placement: null,
        },
        keys,
      ),
    /Protected rest/,
  );
  assert.throws(
    () =>
      planSessionPlacement(
        next,
        { ...basis, published: true, effectiveLocalDate: "2027-01-10" },
        {
          instance: second.key,
          day: 2,
          assignment: moved.assignment,
          destination: 2,
          scope: "instance",
          placement: null,
        },
        keys,
      ),
    /earlier protected cycle/,
  );
});

test("availability, duration, equipment, capacity and spacing conflicts agree with server assessment", () => {
  const { m, first, track, assignment } = fixture();
  let next = edit(m, {
    kind: "addSession",
    instance: first.key,
    day: 1,
    track,
    snapshot: snapshot("Limit"),
    scope: "pattern",
  });
  const other = sourceDays(next, first)[0].sessions.find((s) => s.key !== assignment).key;
  next = saveDayPolicy(
    next,
    basis,
    first.key,
    policy(first.cycleKey, 1, { maxDurationMinutes: 30 }),
    1,
  );
  next = planSessionPlacement(
    next,
    basis,
    {
      instance: first.key,
      day: 1,
      assignment,
      destination: 1,
      scope: "pattern",
      placement: placement("07:00", { equipment: ["Unavailable"] }),
    },
    keys,
  ).model;
  next = planSessionPlacement(
    next,
    basis,
    {
      instance: first.key,
      day: 1,
      assignment: other,
      destination: 1,
      scope: "pattern",
      placement: placement("07:10", { durationMinutes: 20 }),
    },
    keys,
  ).model;
  assert.deepEqual(
    new Set(assess(next, first.cycleKey, 1)),
    new Set(["placement_resources", "placement_duration", "day_capacity", "session_spacing"]),
  );
});

test("track appearance and default priority persist without rewriting appointments or protected history", () => {
  const { m, first, track } = fixture();
  const key = m.planning.trainingTracks[0].key;
  const settings = {
    key,
    name: "Climbing",
    objective: "Volume",
    color: "violet",
    defaultPriority: "optional",
    bind: [],
    createPatterns: [],
  };
  const next = saveProgramTrack(m, basis, settings, keys);
  validate(next);
  assert.equal(defaultTrackPriority(next, track), "optional");
  assert.equal(
    canonicalTrackColor(next, trackColorMap(["Climbing"]), track, "Climbing").id,
    "violet",
  );
  assert.deepEqual(sourceDays(next, first), sourceDays(m, first));
  assert.equal(next.planning.trainingTracks[0].color, "violet");
  assert.throws(
    () =>
      saveProgramTrack(
        next,
        { ...basis, published: true, effectiveLocalDate: "2027-01-10" },
        { ...settings, color: "green" },
        keys,
      ),
    /protected/,
  );
  assert.throws(
    () => saveProgramTrack(next, basis, { ...settings, color: "invalid" }, keys),
    /color/,
  );
  const invalid = structuredClone(next);
  invalid.planning.trainingTracks[0].defaultPriority = "mandatory";
  assert.throws(() => planning.validate(invalid));
});

test("Midday placement uses the reserved availability window and retains AM/PM checks", () => {
  for (const period of ["midday", "am", "pm"]) {
    const { m, first, assignment } = fixture(period);
    let next = saveDayPolicy(
      m,
      basis,
      first.key,
      policy(first.cycleKey, 1, {
        windows: [
          {
            key: "midday",
            startLocalTime: "11:30",
            endLocalTime: "14:00",
            location: "Gym",
            equipment: ["Board"],
          },
        ],
      }),
      1,
    );
    next = planSessionPlacement(
      next,
      basis,
      {
        instance: first.key,
        day: 1,
        assignment,
        destination: 1,
        scope: "pattern",
        placement: placement("12:00", { windowKey: "midday" }),
      },
      keys,
    ).model;
    const issues = assess(next, first.cycleKey, 1);
    assert.deepEqual(issues, period === "am" ? Array(3).fill("placement_period") : []);
  }
});
