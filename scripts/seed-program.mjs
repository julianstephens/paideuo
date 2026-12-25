import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";
import { ClientResponseError } from "pocketbase";
import domain from "../services/backend/pb_hooks/program-model-v2-domain.cjs";
import { authenticateSeed } from "./seed-auth.mjs";
import { nutritionPost } from "./seed-nutrition.mjs";

const program = {
  name: "Climbing Performance · 8-Week Project Cycle (V2)",
  objective: "Build repeatable climbing volume, then turn it into higher-quality project attempts.",
  description:
    "For an intermediate climber training three days a week. Keep the days between sessions free of hard climbing. Use familiar terrain and end a session early if movement quality drops or pain develops.",
};

const templates = [
  {
    name: "Project Cycle · Technique and Volume",
    description: "Use familiar climbs to practice precise movement at a sustainable effort.",
    sessionType: "climbing",
    plannedDurationMin: 70,
    components: [
      {
        name: "Progressive warm-up",
        instructions: "Start on easy terrain and build gradually.",
        durationMin: 15,
      },
      {
        name: "Technique mileage",
        instructions:
          "Alternate quiet feet and deliberate hip turns on submaximal climbs. Rest until breathing settles.",
        durationMin: 45,
      },
      {
        name: "Cool-down and log",
        instructions: "Climb easily and record which movement cues helped.",
        durationMin: 10,
      },
    ],
  },
  {
    name: "Project Cycle · Strength and Stability",
    description: "Build pulling strength and balance it with pushing and shoulder stability work.",
    sessionType: "strength",
    plannedDurationMin: 45,
    components: [
      {
        name: "Warm-up",
        instructions: "Use easy rows, shoulder circles and light presses.",
        durationMin: 10,
      },
      {
        name: "Pull and push",
        instructions: "Pair controlled rows with push-ups. Keep at least two reps in reserve.",
        durationMin: 25,
      },
      {
        name: "Shoulder and trunk stability",
        instructions: "Alternate light external rotations and side planks.",
        durationMin: 10,
      },
    ],
  },
  {
    name: "Project Cycle · Project Practice",
    description: "Rehearse hard sequences with long rests and track the quality of each attempt.",
    sessionType: "climbing",
    plannedDurationMin: 90,
    components: [
      {
        name: "Progressive warm-up",
        instructions: "Build from easy movement to a few moderately hard moves.",
        durationMin: 25,
      },
      {
        name: "Project attempts",
        instructions:
          "Rest 3–5 minutes between hard efforts and stop when contact or footwork starts to fade.",
        durationMin: 55,
      },
      {
        name: "Cool-down and log",
        instructions: "Climb easily and write down one cue to try next time.",
        durationMin: 10,
      },
    ],
  },
];

const slots = [
  { weekday: 2, label: "Technique and volume" },
  { weekday: 4, label: "Strength and stability" },
  { weekday: 6, label: "Project practice" },
];

const blocks = [
  {
    name: "Movement and Work Capacity",
    objective: "Establish a repeatable training rhythm and improve movement efficiency.",
    weeks: [
      [
        "Set a baseline",
        "Record a comfortable training load.",
        [
          "6 easy climbs, emphasizing quiet feet.",
          "2 sets of 8 per movement.",
          "Try 3 familiar problems and note the hardest move on each.",
        ],
      ],
      [
        "Build volume",
        "Add work while keeping the same effort.",
        [
          "8 easy climbs, emphasizing hip position.",
          "3 sets of 8 per movement.",
          "Rehearse 2 cruxes with 3 attempts each.",
        ],
      ],
      [
        "Consolidate",
        "Repeat the workload with cleaner execution.",
        [
          "8 easy climbs, repeating any with sloppy footwork.",
          "3 sets of 8 with controlled lowering.",
          "Try to link the crux into the next two moves.",
        ],
      ],
      [
        "Deload",
        "Reduce work and finish each session feeling fresh.",
        [
          "4 easy climbs with generous rests.",
          "1–2 light sets of 6 per movement.",
          "Climb familiar easy problems and skip hard attempts.",
        ],
      ],
    ],
  },
  {
    name: "Project Specificity and Performance",
    objective: "Practice the target sequences, then reduce volume for a fresh performance attempt.",
    weeks: [
      [
        "Choose a project",
        "Pick a challenging climb and map its sequences.",
        [
          "6 easy climbs that share the project angle or holds.",
          "2 sets of 8 per movement.",
          "Identify a sequence for each crux and rehearse it in isolation.",
        ],
      ],
      [
        "Link sections",
        "Practice getting into and out of the crux.",
        [
          "6 easy climbs with deliberate pacing.",
          "2 sets of 6 per movement.",
          "Make up to 5 high-quality linking attempts.",
        ],
      ],
      [
        "Rehearse full attempts",
        "Dial in pacing, rests and sequence cues.",
        [
          "5 easy climbs and two movement drills.",
          "2 sets of 6 per movement.",
          "Make up to 4 full attempts with long rests.",
        ],
      ],
      [
        "Taper and try",
        "Arrive fresh for the final project session.",
        [
          "3 easy climbs and a short cool-down.",
          "1 light set of 6 per movement.",
          "After warming up, take 2–3 well-rested project attempts.",
        ],
      ],
    ],
  },
];

const historyProgram = {
  name: "Climbing Performance · Previous Foundation Cycle (V2)",
  objective: "Build a base of easy climbing mileage and establish a sustainable training rhythm.",
  description: "The training cycle leading into the current eight-week project cycle.",
};

const historyBlocks = [
  {
    name: "Base Mileage",
    objective: "Return to consistent climbing and build aerobic capacity on easy terrain.",
    weeks: [
      [
        "Ease back in",
        "Find a repeatable starting volume.",
        [
          "Climb 5 easy problems with quiet feet.",
          "Do two light sets per movement.",
          "Choose familiar problems and keep two attempts in reserve.",
        ],
      ],
      [
        "Add mileage",
        "Build volume at a steady pace.",
        [
          "Climb 7 easy problems and repeat the best sequence.",
          "Do two controlled sets of 8 per movement.",
          "Try three moderate problems with full rests.",
        ],
      ],
      [
        "Build consistency",
        "Repeat the workload across three days.",
        [
          "Climb 8 easy problems across two wall angles.",
          "Do three sets of 8 per movement.",
          "Make four quality efforts on a short crux.",
        ],
      ],
      [
        "Unload",
        "Reduce volume and let forearm fatigue settle.",
        ["Climb 4 easy problems.", "Do one light set per movement.", "Stick to easy traverses."],
      ],
    ],
  },
  {
    name: "Strength Foundation",
    objective: "Build pulling strength and practice harder movement with generous rests.",
    weeks: [
      [
        "Controlled effort",
        "Set a strength baseline without grinding reps.",
        [
          "Repeat 6 easy problems with deliberate hip turns.",
          "Do two sets of 8 with two reps in reserve.",
          "Pick one steep problem and rehearse its hardest move.",
        ],
      ],
      [
        "Increase load",
        "Make a small progression while keeping movement crisp.",
        [
          "Climb 7 problems at a conversational pace.",
          "Add a small amount of load to two sets of rows.",
          "Try two links into the crux.",
        ],
      ],
      [
        "Practice links",
        "Maintain strength work and prioritize quality attempts.",
        [
          "Repeat 5 problems on the project angle.",
          "Hold the previous week's load for two sets.",
          "Make up to 4 attempts with full rests.",
        ],
      ],
      [
        "Finish fresh",
        "Cut accessory work ahead of the next cycle.",
        [
          "Climb 3 easy problems and log a movement cue.",
          "Do one light set per movement.",
          "Take two well-rested attempts, then cool down.",
        ],
      ],
    ],
  },
];

const hybridTemplateName = "Project Cycle · Technique and Conditioning";

const rpe = (value) => ({ value, scale: "RPE" });

const stabilityRoutine = {
  id: "seed-project-cycle-stability",
  name: "Project Cycle · Shoulder and Trunk Stability",
  components: [
    {
      name: "Band external rotations",
      instructions: "Use a light band and keep your upper arm by your side.",
      durationMin: 3,
    },
    {
      name: "Side planks",
      instructions: "Hold a steady position on each side and stop before your hips drop.",
      durationMin: 2,
    },
  ],
};

const conditioningRoutine = {
  id: "seed-project-cycle-conditioning",
  name: "Project Cycle · Rows and Bike",
};

const conditioningComponents = (recovery) => [
  {
    name: "Dumbbell rows",
    instructions:
      "Use a load you can control without rotating. Adjust the example load to leave three reps in reserve.",
    durationMin: 5,
    targets: {
      sets: recovery ? 1 : 2,
      reps: "8 per side",
      load: { value: recovery ? 6 : 10, unit: "kg" },
    },
  },
  {
    name: "Easy bike intervals",
    instructions: "Pedal easily between steady efforts. Keep the pace conversational.",
    durationMin: 10,
    targets: { sets: recovery ? 3 : 5, work_seconds: 60, rest_seconds: 60 },
  },
];

const routineRounds = (routine, components, rounds) =>
  Array.from({ length: rounds }, (_, index) =>
    components.map((component) => ({
      ...component,
      routine: { id: routine.id, name: routine.name, round: index + 1 },
    })),
  ).flat();

const hybridComponents = (index, template, recovery, easy) => {
  const [warmUp, main, finish] = template.components;
  if (index === 0) {
    return [
      warmUp,
      {
        ...main,
        durationMin: recovery ? 25 : 35,
        targets: {
          grade: { min: "V0", max: recovery ? "V1" : "V3" },
          angle_degrees: 10,
          intensity: rpe(recovery ? 4 : 6),
        },
      },
      ...routineRounds(conditioningRoutine, conditioningComponents(recovery), 1),
      { name: finish.name, instructions: finish.instructions, durationMin: null },
    ];
  }
  if (index === 1) {
    return [
      warmUp,
      {
        ...main,
        durationMin: recovery ? 15 : 25,
        targets: { intensity: rpe(recovery ? 4 : 7), rest_seconds: 90 },
      },
      ...routineRounds(stabilityRoutine, stabilityRoutine.components, recovery ? 1 : 2),
    ];
  }
  return [
    warmUp,
    easy
      ? {
          name: "Easy movement mileage",
          instructions: "Stay on familiar climbs and stop before fatigue changes your movement.",
          durationMin: 20,
          targets: { grade: { max: "V2" }, intensity: rpe(4) },
        }
      : {
          ...main,
          durationMin: recovery ? 35 : 55,
          targets: { intensity: rpe(8), rest_seconds: 240 },
        },
    finish,
  ];
};

const templateDefaults = (template, index) => {
  const [, main] = hybridComponents(index, template, false, false);
  return {
    ...template,
    plannedIntensity: index === 2 ? "hard" : "moderate",
    components: template.components.map((component, position) =>
      position === 1 ? { ...component, targets: main.targets } : component,
    ),
  };
};

const seedRoutines = async (pb) => {
  const path = "/api/paideuo/routines";
  const existing = await pb.send(path);
  for (const { name, components } of [
    stabilityRoutine,
    { ...conditioningRoutine, components: conditioningComponents(false) },
  ]) {
    if (!existing.some((routine) => routine.name === name)) {
      await pb.send(path, { method: "POST", body: { name, components } });
    }
  }
};

const seedTemplates = async (pb) => {
  const path = "/api/paideuo/templates";
  const existing = await pb.send(path);
  const defaults = templates.map(templateDefaults);
  const [technique, strength] = defaults;
  strength.components = [
    ...strength.components.slice(0, -1),
    ...routineRounds(stabilityRoutine, stabilityRoutine.components, 2),
  ];
  const hybrid = hybridComponents(0, technique, false, false);
  for (const fields of [
    ...defaults,
    {
      ...technique,
      name: hybridTemplateName,
      components: hybrid,
      plannedDurationMin: hybrid.reduce(
        (total, component) => total + (component.durationMin ?? 0),
        0,
      ),
    },
  ]) {
    if (!existing.some(({ name }) => name === fields.name)) {
      await pb.send(path, { method: "POST", body: fields });
    }
  }
};

const localDate = (timezone) => {
  const formatter = new Intl.DateTimeFormat("en", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const { year, month, day } = Object.fromEntries(
    formatter.formatToParts(new Date()).map(({ type, value }) => [type, value]),
  );
  return `${year}-${month}-${day}`;
};

const dateValue = (date) => new Date(`${date}T00:00:00Z`);

const shiftDate = (key, days) => {
  const date = dateValue(key);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

const mondayOf = (date) => shiftDate(date, -((dateValue(date).getUTCDay() + 6) % 7));

const rangeQuery = async (pb, path, start, end, limit) => {
  const results = [];
  for (let first = start; first <= end; first = shiftDate(first, limit)) {
    const last = shiftDate(first, limit - 1);
    const params = new URLSearchParams({ start: first, end: last < end ? last : end });
    results.push(...(await pb.send(`${path}?${params}`)));
  }
  return results;
};

const completionNotes = [
  "",
  "Felt steady after the warm-up.",
  "Stopped when footwork started to slip.",
  "Added a few minutes of easy movement at the end.",
  "Longer rests helped keep the last attempts sharp.",
];

const recordHistory = async (pb, program, today) => {
  const path = `/api/paideuo/programs/${program.id}/v2`;
  const { completedExecutionIds } = await pb.send(path + "/runtime");
  const completed = new Set(completedExecutionIds);
  const { items, seals } = await pb.send(path + "/published-executions");
  const hashes = new Map(seals.map(({ executionId, snapshotHash }) => [executionId, snapshotHash]));

  for (const [index, execution] of items.entries()) {
    const { executionId, logicalKey, revision, plannedLocalDate, members } = execution;
    if (completed.has(executionId) || plannedLocalDate >= today || [5, 13, 20].includes(index)) {
      continue;
    }
    const prescription = members[0].prescriptionSnapshot;
    const minutes = Math.max(
      5,
      prescription.plannedDurationMin + [-10, 0, 5, -5, 10, 0, 5][index % 7],
    );
    const baseRpe = { easy: 3, moderate: 5, hard: 7 }[prescription.plannedIntensity];
    const elapsedMs = minutes * 60_000;
    const stoppedAt = Date.parse(plannedLocalDate + "T17:00:00Z");
    const attemptId = `seed-project-cycle:${executionId}`;
    const completion = {
      completedDate: plannedLocalDate,
      notes: completionNotes[index % completionNotes.length],
      sessionRpe: baseRpe + [-1, 0, 1, 0, 2, 0, -1][index % 7],
      aerobicMeasurements: [],
      timing: {
        startedAt: stoppedAt - elapsedMs,
        stoppedAt,
        activeDurationMs: elapsedMs,
        sections: [],
      },
    };
    const componentResults = members.map(
      ({ componentKey, contributionIdentity, prescriptionSnapshot }) => {
        const result = {
          kind: "v2_workout_member_result",
          components: prescriptionSnapshot.components.map(({ key, exerciseId, targets }) => ({
            componentKey: key,
            status: "completed",
            ...(exerciseId && targets?.load && targets?.sets
              ? {
                  actual: {
                    componentKey: key,
                    sets: targets.sets,
                    reps: targets.reps,
                    load: targets.load,
                    strengthSets: Array.from({ length: targets.sets }, (_, i) => ({
                      setNumber: i + 1,
                      reps: targets.reps,
                      load: targets.load,
                      rpe: 6,
                    })),
                  },
                }
              : {}),
          })),
          completion: {
            ...completion,
            timing: {
              ...completion.timing,
              sections: prescriptionSnapshot.components.slice(0, 1).map(({ key }) => ({
                target: { kind: "component", key },
                startedAt: stoppedAt - elapsedMs,
                stoppedAt: stoppedAt - elapsedMs + Math.floor(elapsedMs / 4),
                activeDurationMs: Math.floor(elapsedMs / 4),
              })),
            },
          },
        };
        return {
          componentKey,
          contributionIdentity,
          resultHash: createHash("sha256").update(domain.serialize(result)).digest("hex"),
          result,
        };
      },
    );
    await pb.send(`${path}/executions/${executionId}/completion`, {
      method: "POST",
      body: {
        schemaVersion: 2,
        kind: "v2_completion_attempt",
        programId: program.id,
        executionId,
        logicalKey,
        executionRevision: revision,
        state: "finished",
        snapshotHash: hashes.get(executionId),
        attemptId,
        operationId: `complete:${attemptId}`,
        finishedAt: new Date(stoppedAt).toISOString(),
        elapsedMs,
        componentResults,
      },
    });
  }
  const { startLocalDate, endLocalDate } = program.anchor;
  return (await rangeQuery(pb, "/api/paideuo/calendar", startLocalDate, endLocalDate, 42)).filter(
    ({ programId }) => programId === program.id,
  );
};

const seedCheckIns = async (pb, start, end, sessions) => {
  const path = "/api/paideuo/check-ins";
  const existing = new Set((await rangeQuery(pb, path, start, end, 56)).map(({ date }) => date));
  const completed = new Map(
    sessions
      .filter(({ completion }) => completion)
      .map((session) => [session.completion.completedDate, session]),
  );
  const unloggedDays = new Set(
    sessions.filter(({ status }) => status === "planned").map(({ scheduledDate }) => scheduledDate),
  );
  let created = 0;
  for (let date = start, index = 0; date <= end; date = shiftDate(date, 1), index++) {
    if (existing.has(date) || (date !== end && [4, 10].includes(index % 13))) continue;
    const workout = completed.get(date);
    const yesterday = completed.get(shiftDate(date, -1));
    const hardYesterday = (yesterday?.completion.sessionRpe ?? 0) >= 7;
    const shortSleep = index % 9 === 3 || index % 17 === 8;
    const fatigue =
      hardYesterday && shortSleep ? 5 : hardYesterday || shortSleep ? 4 : yesterday ? 3 : 2;
    const fueled = index % 11 !== 5;
    const result = await pb.send(`${path}/${date}`, {
      method: "PUT",
      body: {
        sleepHours: shortSleep ? 5.75 + (index % 3) * 0.25 : 7 + (index % 6) * 0.25,
        sleepQuality: shortSleep ? 2 : 3 + (index % 3),
        fatigue,
        soreness: hardYesterday ? 4 : yesterday ? 3 : 1 + (index % 2),
        readiness: 6 - fatigue,
        restingHeartRate: index % 6 === 2 ? null : 53 + (index % 5) + (shortSleep ? 4 : 0),
        notes: shortSleep
          ? "Short night. Taking the morning slowly."
          : hardYesterday
            ? "Forearms still tired after yesterday's climbing."
            : index % 8 === 0
              ? "Easy walk and a relaxed evening."
              : "",
        nutritionAdequacy:
          index % 11 === 5 ? "likely_insufficient" : index % 11 === 8 ? "unsure" : "adequate",
        trainingFueling: workout
          ? fueled
            ? "adequate"
            : "inadequate"
          : date === end || unloggedDays.has(date)
            ? null
            : "not_applicable",
        proteinGrams: index % 5 === 1 ? null : (fueled ? 100 : 76) + ((index * 7) % 29),
        nutritionNotes: workout && !fueled ? "Trained after work with only a small snack." : "",
      },
    });
    if (
      Object.entries(result).some(
        ([key, value]) => key !== "date" && value !== null && value !== "",
      )
    )
      created++;
  }
  return created;
};

const planDuration = (planBlocks) =>
  planBlocks.reduce((total, block) => total + block.weeks.length * 7, 0);

const hash = (value) => createHash("sha256").update(domain.serialize(value)).digest("hex");
const uuid = (value) => {
  const h = hash(value);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const ref = ({ key, version, contentHash }) => ({ key, version, contentHash });
const post = (pb, path, body) => pb.send(path, { method: "POST", body });

const trackDefinitions = [
  {
    key: "technique",
    name: "Technique and volume",
    objective: "Develop reliable movement.",
    color: "teal",
    defaultPriority: "required",
  },
  {
    key: "strength",
    name: "Strength and stability",
    objective: "Develop controlled pulling strength.",
    color: "indigo",
    defaultPriority: "required",
  },
  {
    key: "project",
    name: "Project practice",
    objective: "Improve the quality of hard attempts.",
    color: "amber",
    defaultPriority: "required",
  },
  {
    key: "mobility",
    name: "Mobility",
    objective: "Maintain comfortable ranges of movement.",
    color: "violet",
    defaultPriority: "optional",
  },
];
const mobilitySnapshot = {
  title: "Evening mobility",
  description: "A short optional evening session.",
  notes: "",
  sessionType: "mobility",
  plannedIntensity: "easy",
  optional: true,
  plannedDurationMin: 15,
  plannedDurationMax: 25,
  components: [
    {
      key: "mobility-1",
      name: "Hip and shoulder mobility",
      classification: "mobility",
      durationMin: 15,
      instructions: "Explore comfortable ranges without forcing them.",
    },
  ],
};
const sessionSnapshot = (index, recovery, easy, exerciseId) => {
  const template = templates[index];
  const components = hybridComponents(index, template, recovery, easy).map(
    ({ routine, ...component }, position) => ({
      ...component,
      key: `component-${position + 1}`,
      ...(routine ? { name: `${component.name} · Round ${routine.round}` } : {}),
      ...(index === 1 && position === 1
        ? {
            name: "Dumbbell row",
            classification: "strength",
            instructions: "Use controlled rows and record the performed sets.",
            exerciseId,
            targets: {
              sets: recovery ? 1 : 2,
              reps: "8",
              load: { value: recovery ? 6 : 10, unit: "kg" },
              rest_seconds: 90,
            },
          }
        : {}),
    }),
  );
  const duration = components.reduce((total, c) => total + (c.durationMin ?? 0), 0);
  return {
    title: slots[index].label + (recovery ? " · Recovery" : ""),
    description: template.description,
    notes: "",
    sessionType: template.sessionType,
    plannedIntensity: easy ? "easy" : index === 2 ? "hard" : "moderate",
    plannedDurationMin: duration,
    plannedDurationMax: duration + 10,
    components,
  };
};

// Reuse exact immutable seed versions, never update an athlete's newer versions.
const seedLibraryEntity = async (pb, kind, key, payload) => {
  const path = "/api/paideuo/v2/planning-workspace";
  const operationId = `seed-project-cycle:v3:${key}`;
  const workspace = await pb.send(path);
  const chain = workspace[kind].find((item) => item.key === key);
  if (chain) {
    const original = chain.versions.find((v) => v.operationId === operationId);
    if (!original || original.version !== 1)
      throw new Error(`Independent planning entity: ${key}.`);
    return original;
  }
  return post(pb, path + "/save", { kind, key, expectedVersion: 0, operationId, payload });
};

const seedPlanningLibrary = async (pb) => {
  const exercisePath = "/api/paideuo/exercises";
  const name = "Project Cycle · Dumbbell row";
  const matching = (await pb.send(exercisePath)).filter((e) => e.name === name);
  if (matching.length > 1 || matching.some((e) => !e.isLoaded))
    throw new Error("The seed row exercise is ambiguous or unloaded.");
  const exercise = matching[0] ?? (await post(pb, exercisePath, { name, isLoaded: true }));
  const prescriptions = {};
  const snapshots = {
    technique: sessionSnapshot(0, false, false, exercise.id),
    "technique-recovery": sessionSnapshot(0, true, true, exercise.id),
    strength: sessionSnapshot(1, false, false, exercise.id),
    "strength-recovery": sessionSnapshot(1, true, true, exercise.id),
    mobility: mobilitySnapshot,
  };
  for (const [key, prescription] of Object.entries(snapshots)) {
    prescriptions[key] = await seedLibraryEntity(pb, "sessionPrescription", `seed-project-${key}`, {
      title: prescription.title,
      status: "active",
      prescription,
      context: "Synthetic fixture for testing reusable session authoring.",
    });
  }
  const recovery = await seedLibraryEntity(pb, "recoveryProtocol", "seed-project-recovery", {
    title: "Protected recovery day",
    purpose: "Keep a day free of hard training.",
    status: "active",
    activities: [
      { title: "Easy walk", durationMinutes: 20, instructions: "Optional, comfortable pace." },
    ],
    assessments: ["Sleep quality", "Finger and shoulder soreness"],
  });
  return { exerciseId: exercise.id, prescriptions, recovery };
};

const seedGoal = (pb, id, fields, end) =>
  seedLibraryEntity(pb, "trainingGoal", `seed-project-${id}-goal`, {
    title: fields.name.includes("Previous")
      ? "Establish a repeatable foundation"
      : "Complete a quality project sequence",
    category: "climbing",
    targetDate: end,
    status: "active",
    evidenceReferences: [],
    target: { kind: "milestone", description: fields.objective },
    context: "Synthetic training goal for evaluating the planning and review workflow.",
  });

const buildModel = (programId, planBlocks, timezone, library, goal, variable = true) => {
  const planning = {
    trainingTracks: trackDefinitions,
    trackPhaseBindings: [],
    goalBindings: [{ goal: ref(goal) }, { goal: ref(goal), cycleKey: "block-2" }],
    dayPolicies: [],
    placements: [],
    prescriptionLinks: [],
  };
  const model = {
    modelVersion: 2,
    programKey: programId,
    timezone,
    cycles: [],
    instances: [],
    relativeDays: [],
    tracks: [],
    contributions: [],
    planning,
  };
  const addCycle = ({
    key,
    kind,
    position,
    durationDays,
    startOffsetDays,
    offset,
    parentKey,
    objectives,
  }) => {
    model.cycles.push({
      key,
      kind,
      position,
      durationDays,
      ...(parentKey ? { parentKey, startOffsetDays } : {}),
      ...(objectives ? { objectives } : {}),
    });
    model.instances.push({
      key: key + ":1",
      cycleKey: key,
      ordinal: 1,
      ...(parentKey ? { parentKey: parentKey + ":1" } : {}),
      startRelativeDay: offset + 1,
      endRelativeDayExclusive: offset + durationDays + 1,
    });
  };
  addCycle({
    key: "cycle",
    kind: "macro",
    position: 1,
    durationDays: planDuration(planBlocks),
    offset: 0,
  });
  let blockOffset = 0;
  for (const [blockIndex, { name, objective, weeks }] of planBlocks.entries()) {
    const blockKey = `block-${blockIndex + 1}`;
    const lengths =
      variable && weeks.length === 4
        ? blockIndex === 0
          ? [9, 7, 6, 6]
          : [6, 6, 7, 9]
        : weeks.map(() => 7);
    const blockDuration = lengths.reduce((sum, n) => sum + n, 0);
    addCycle({
      key: blockKey,
      kind: "meso",
      position: blockIndex + 1,
      durationDays: blockDuration,
      startOffsetDays: blockOffset,
      offset: blockOffset,
      parentKey: "cycle",
      objectives: [name, objective],
    });
    const bindings = trackDefinitions.map((t) => ({
      trainingTrackKey: t.key,
      phaseKey: blockKey,
      trackKeys: [],
    }));
    planning.trackPhaseBindings.push(...bindings);
    let weekOffset = 0;
    for (const [weekIndex, [label, focus, notes]] of weeks.entries()) {
      const key = `${blockKey}-cycle-${weekIndex + 1}`;
      const durationDays = lengths[weekIndex];
      addCycle({
        key,
        kind: "micro",
        position: weekIndex + 1,
        durationDays,
        startOffsetDays: weekOffset,
        offset: blockOffset + weekOffset,
        parentKey: blockKey,
        objectives: [label, focus, ...notes],
      });
      weekOffset += durationDays;
      const recovery = weekIndex === weeks.length - 1;
      for (let dayIndex = 1; dayIndex <= durationDays; dayIndex++) {
        const index = slots.findIndex((s) => s.weekday === dayIndex);
        if (index < 0) {
          model.relativeDays.push({ cycleKey: key, dayIndex, kind: "rest", protectedRest: true });
          planning.dayPolicies.push({
            cycleKey: key,
            dayIndex,
            flexibility: "fixed",
            windows: [],
            maxDurationMinutes: 0,
            recoveryProtocol: ref(library.recovery),
          });
          continue;
        }
        const windows = [
          {
            key: "am",
            startLocalTime: "07:00",
            endLocalTime: "09:00",
            location: "Climbing gym",
            equipment: index === 1 ? ["Dumbbell"] : ["Climbing wall"],
          },
        ];
        const day = { cycleKey: key, dayIndex, kind: "training", prescriptions: [] };
        const policy = {
          cycleKey: key,
          dayIndex,
          flexibility: "movable",
          windows,
          maxDurationMinutes: 145,
        };
        model.relativeDays.push(day);
        planning.dayPolicies.push(policy);
        const addSession = (trackIndex, snapshot, linked, period) => {
          const t = trackDefinitions[trackIndex],
            trackKey = `${key}-${t.key}`,
            ruleKey = "session";
          const assignmentKey = t.key;
          model.tracks.push({
            key: trackKey,
            name: t.name,
            scopeCycleKey: key,
            temporalBasis: "cycle_relative",
            recurrence: { kind: "each_cycle_instance", dayIndices: [dayIndex] },
            prescriptionRules: [
              {
                key: ruleKey,
                version: 1,
                when: { dayIndex },
                snapshot: { ...snapshot, trainingPeriod: period },
              },
            ],
          });
          bindings[trackIndex].trackKeys.push(trackKey);
          day.prescriptions.push({
            key: assignmentKey,
            type: "workout",
            binding: { trackKey, ruleKey },
          });
          planning.placements.push({
            cycleKey: key,
            dayIndex,
            assignmentKey,
            windowKey: period,
            startLocalTime: period === "am" ? "07:00" : "18:00",
            order: day.prescriptions.length,
            durationMinutes: snapshot.plannedDurationMax,
            flexibility: "movable",
            location: period === "am" ? "Climbing gym" : "Home",
            equipment: period === "pm" ? ["Mat"] : index === 1 ? ["Dumbbell"] : ["Climbing wall"],
            ...(index === 1 ? { minSpacingMinutes: 360 } : {}),
          });
          if (linked)
            planning.prescriptionLinks.push({ trackKey, ruleKey, prescription: ref(linked) });
        };
        const variant = trackDefinitions[index].key + (recovery ? "-recovery" : "");
        const linked = library.prescriptions[variant];
        const snapshot = linked?.payload.prescription ?? {
          ...sessionSnapshot(index, recovery, recovery && blockIndex === 0, library.exerciseId),
          notes: notes[index],
        };
        addSession(index, snapshot, linked, "am");
        if (index === 1) {
          windows.push({
            key: "pm",
            startLocalTime: "18:00",
            endLocalTime: "19:00",
            location: "Home",
            equipment: ["Mat"],
          });
          const mobility = library.prescriptions.mobility;
          addSession(3, mobility.payload.prescription, mobility, "pm");
        }
      }
    }
    blockOffset += blockDuration;
  }
  return model;
};

const seedProgram = async (
  pb,
  fields,
  planBlocks,
  startLocalDate,
  timezone,
  library,
  { variable = true, publish = true } = {},
) => {
  const programsPath = "/api/paideuo/programs";
  const matches = (await pb.send(programsPath)).filter(({ name }) => name === fields.name);
  if (matches.length > 1 || matches.some(({ scheduled }) => scheduled))
    throw new Error(`Multiple or legacy matches for ${fields.name}.`);
  const detailsId = uuid(["seed-project-cycle:v3", fields.name]);
  const { id } =
    matches[0] ??
    (await post(pb, "/api/paideuo/v2/programs/details", {
      name: fields.name,
      objective: fields.objective,
      startLocalDate,
      timezone,
      operationId: detailsId,
    }));
  const path = `${programsPath}/${id}/v2`;
  const get = (route = "") => pb.send(path + route);
  const write = (route, body) => post(pb, path + route, body);
  const graph = await get();
  const canonical = graph.revisions.some((r) => r.operation_id === "phase-details:" + detailsId);
  const legacy = graph.revisions.some(
    (r) => r.operation_id === `seed-project-cycle:v2:${id}:draft`,
  );
  if (!canonical && !legacy) throw new Error(`Independent program exists for ${fields.name}.`);
  const published = (await get("/published-executions")).items.length > 0;
  if (legacy && !published)
    throw new Error(
      `Old seed draft for ${fields.name} is incomplete. Finish it with the old seeder or use a fresh test account.`,
    );
  let anchor, goal;
  if (published && !publish)
    return { id, anchor: await get("/anchor"), canonical, published: true };
  if (published) {
    // Old seed graphs and any subsequent athlete revisions are immutable here.
    anchor = await get("/anchor");
  } else {
    const structural = await get("/structural-revision");
    anchor = structural.anchor;
    const operationId = `seed-project-cycle:v3:${id}:structure`;
    const saved = structural.drafts.find((d) => d.operationId === operationId);
    if (
      structural.drafts.some((d) => d.operationId !== operationId) ||
      structural.draftRevision > 1 ||
      (structural.draftRevision &&
        (!saved || !graph.revisions.some((r) => r.operation_id === operationId + ":commit")))
    )
      throw new Error(`Independent edits exist for ${fields.name}.`);
    goal = await seedGoal(
      pb,
      id,
      fields,
      shiftDate(anchor.startLocalDate, planDuration(planBlocks) - 1),
    );
    if (structural.draftRevision === 0) {
      const { draftId } =
        saved ??
        (await write("/structural-revision/save", {
          operationId,
          expectedPublicationVersion: 0,
          expectedAuthorityBasis: structural.authorityBasis,
          effectiveLocalDate: anchor.startLocalDate,
          model: buildModel(id, planBlocks, anchor.timezone, library, goal, variable),
        }));
      const preview = await write("/structural-revision/preview", { draftId });
      if (!preview.commitEnabled || preview.publicationBlockers?.length)
        throw new Error(
          `Seed structure blocked: ${JSON.stringify(preview.publicationBlockers ?? preview.conflicts)}`,
        );
      await write("/structural-revision/commit", {
        draftId,
        operationId: operationId + ":commit",
        previewId: preview.previewId,
        previewHash: preview.previewHash,
      });
      anchor = preview.anchor;
    }
    if (!publish) return { id, anchor, goal, canonical, published: false };
    const preview = await write("/phase-schedule/preview", { cycleIndex: 1 });
    if (!preview.publicationReady || !preview.publicationPreviewHash)
      throw new Error(`Publication blocked for ${fields.name}.`);
    await write("/phase-publication/confirm", {
      operationId: "phase-publish:" + uuid([id, "seed-publication"]),
      expectedPreviewHash: preview.publicationPreviewHash,
    });
    anchor = await get("/anchor");
  }
  const activation = await get("/activation/preview");
  if (activation.status === "ready" && activation.runtimeCompatible) {
    await write("/activation/confirm", {
      operationId: `seed-project-cycle:v3:${id}:activate`,
      expectedBasisHash: activation.basisHash,
      expectedAuthorityVersion: activation.authorityVersion,
    });
  }
  if (!(await get("/runtime")).enabled)
    throw new Error(`Native V2 runtime is unavailable for ${fields.name}.`);
  // Read the exact pinned goal on reruns; do not invent a new one for old fixtures.
  if (canonical && !goal) {
    const workspace = await pb.send("/api/paideuo/v2/planning-workspace");
    goal = workspace.trainingGoal.find((c) => c.key === `seed-project-${id}-goal`)?.versions[0];
  }
  return { id, anchor, canonical, published: true, goal };
};

// Seed season markers and evidence criteria, without changing an existing head.
const seedReviewLibrary = async (pb, fixture, library) => {
  if (!fixture.canonical || !fixture.goal) return;
  const { id, anchor, goal } = fixture;
  await seedLibraryEntity(pb, "seasonPlanEntry", `seed-project-${id}-benchmark`, {
    title: "Project sequence benchmark",
    kind: "benchmark",
    status: "tentative",
    startLocalDate: anchor.endLocalDate,
    endLocalDate: anchor.endLocalDate,
    programId: id,
    goalReferences: [ref(goal)],
    context: "Review the project sequence and movement quality.",
  });
  for (const [key, title, threshold, minimumSamples] of [
    ["row-ready", "Row load is repeatable", 8, 1],
    ["row-stretch", "Higher row load is established", 20, 1],
    ["row-consistency", "Row load is consistent across sessions", 8, 5],
  ]) {
    await seedLibraryEntity(pb, "progressionRule", `seed-project-${id}-${key}`, {
      title,
      programId: id,
      status: "active",
      metric: {
        kind: "component",
        exerciseId: library.exerciseId,
        field: "maxSetLoad",
        unit: "kg",
      },
      criterion: { comparison: "at_least", threshold, aggregation: "latest", minimumSamples },
      recommendation: {
        scope: "occurrence",
        action: "maintain",
        description: "Review the logged sets before changing the next session.",
      },
    });
  }
};

const seedReviews = async (pb, fixture, today, { propose = false } = {}) => {
  if (!fixture.canonical || !fixture.goal) return;
  const path = `/api/paideuo/programs/${fixture.id}/v2`;
  const workspace = await pb.send(path + "/period-reviews");
  if (workspace.publicationVersion !== 1) return; // Athlete has selected a successor.
  const completed = workspace.periods.filter((p) => p.window.end < today);
  const micro = completed.filter((p) => p.selector.kind === "microcycle");
  const selected = [
    micro[0],
    micro.at(-1),
    completed.find((p) => p.selector.kind === "mesocycle"),
  ].filter(Boolean);
  const fresh = [];
  for (const period of new Map(selected.map((p) => [p.key, p])).values()) {
    if (workspace.reviews.some((r) => r.key === period.key)) continue;
    const preview = await post(pb, path + "/period-reviews/preview", { period: period.selector });
    if (preview.version !== 0) continue;
    const review = await post(pb, path + "/period-reviews/save", {
      period: period.selector,
      expectedVersion: 0,
      expectedEvidenceHash: preview.evidenceHash,
      operationId: `seed-review:${fixture.id}:${hash(period.selector).slice(0, 24)}`,
      notes: {
        worked: "The planned movement and strength sessions established a useful baseline.",
        didNotWork: "Some sessions were missed; compare the actual effort and duration.",
        recoveryObservations:
          "Check the sleep and readiness entries against the completed sessions.",
        adjustments:
          "Keep the next quality session; consider reducing optional work if recovery slips.",
      },
    });
    fresh.push(review);
  }
  const assessmentPath = "/api/paideuo/v2/goal-assessments";
  if (
    fresh.length &&
    !(await pb.send(assessmentPath)).assessments.some((a) => a.key === fixture.goal.key)
  ) {
    const goal = ref(fixture.goal);
    const preview = await post(pb, assessmentPath + "/preview", { goal });
    if (preview.version === 0)
      await post(pb, assessmentPath + "/save", {
        goal,
        expectedVersion: 0,
        expectedEvidenceHash: preview.evidenceHash,
        operationId: `seed-goal-assessment:${fixture.id}`,
        attestation: "uncertain",
        interpretation:
          "The synthetic review gives a baseline, but does not establish that the milestone was achieved.",
        reviewReferences: [ref(fresh[0])],
      });
  }
  // Save a proposed decision, never apply it or publish a successor.
  if (!propose || !fresh.length || workspace.decisions.length) return;
  const { items } = await pb.send(path + "/published-executions");
  const optional = items.find(
    (i) =>
      i.plannedLocalDate > today &&
      i.members.length === 1 &&
      i.members[0].prescriptionSnapshot.optional,
  );
  if (!optional) return;
  const commands = [
    {
      commandId: "seed-recovery-adjustment",
      scope: "occurrence",
      kind: "skip",
      contributionIdentity: optional.members[0].contributionIdentity,
    },
  ];
  const preview = await post(pb, path + "/revisions/preview-successor", {
    commands,
    expectedPublicationVersion: workspace.publicationVersion,
    expectedAuthorityBasis: workspace.authorityBasis,
  });
  if (!preview.commitEnabled || preview.conflicts?.length) {
    console.log(
      "Optional recovery adjustment was blocked by the successor preview; no decision was saved.",
    );
    return;
  }
  const key = `seed-project-${fixture.id}-recovery-decision`;
  await post(pb, path + "/review-decisions/propose", {
    key,
    operationId: key,
    expectedVersion: 0,
    review: ref(fresh[0]),
    interpretation:
      "Try omitting one optional mobility session to protect recovery; review before applying.",
    proposal: { kind: "occurrence", commands },
  });
};

const seedMacroTargets = async (pb, program, macros) => {
  const { items } = await nutritionPost(pb, "plans/list", { programId: program.id, limit: 1 });
  if (items.length) return;
  const externalId = `seed-project-cycle:${program.id}:macros`;
  await nutritionPost(pb, "plans/create", {
    programId: program.id,
    externalId,
    operationId: externalId,
    data: { active: true, macros },
  });
};

const sampleMeals = [
  {
    meal: "Breakfast",
    food: {
      title: "Berry overnight oats",
      serving: { description: "one bowl", size: 1, unit: "bowl" },
      macros: { calories: 480, protein: 25, carbohydrate: 64, fat: 14 },
    },
  },
  {
    meal: "Dinner",
    food: {
      title: "Chicken and rice bowl",
      serving: { description: "one bowl", size: 1, unit: "bowl" },
      macros: { calories: 640, protein: 42, carbohydrate: 73, fat: 20 },
    },
  },
];

const sampleSubstitute = {
  title: "Lentil and roasted vegetable bowl",
  serving: { description: "one bowl", size: 1, unit: "bowl" },
  macros: { calories: 560, protein: 26, carbohydrate: 78, fat: 16 },
};

const daysBetween = (start, end) => {
  const days = [];
  for (let date = start; date <= end; date = shiftDate(date, 1)) days.push(date);
  return days;
};

// Cycle independently of weekdays so consecutive weeks show different comparisons.
const historicalMealPortions = [
  { planned: [0.9, 1.15], eaten: [0.92, 1.18] },
  { planned: [1.1, 0.95], eaten: [1.2, 1.05] },
  { planned: [1, 1.15], eaten: [0.8, 0.95] },
  { planned: [0.85, 1.05], eaten: [1.14, 1.22] },
  { planned: [1.2, 0.9], eaten: [1.07, 0.84] },
  { planned: [0.9, 1.2], eaten: [0.9, 1.2], substituteDinner: true },
  { planned: [1.15, 1], eaten: [1.37, 0.79] },
  { planned: [1.05, 1.1], eaten: [1.01, 1.17] },
  { planned: [1, 0.95], eaten: [1.23, 1.22] },
];

const createSeedMeal = async (pb, operation, id, data, previousData) => {
  const identity = { operationId: id, externalId: id };
  try {
    return await nutritionPost(pb, operation, { ...identity, data });
  } catch (error) {
    if (
      !(error instanceof ClientResponseError) ||
      error.status !== 409 ||
      !previousData ||
      isDeepStrictEqual(data, previousData)
    ) {
      throw error;
    }
    // Replay older receipts without overwriting edited entries or restoring deleted ones.
    return nutritionPost(pb, operation, { ...identity, data: previousData });
  }
};

const eatenMeal = (data, quantity, substitute) => ({
  ...data,
  quantity,
  source: substitute ? { kind: "inline", food: sampleSubstitute } : { kind: "planned" },
  ...(substitute ? { notes: "Swapped the planned dinner for a lentil bowl." } : {}),
});

const seedMeals = async (pb, program, dates, today, { varyPortions = false } = {}) => {
  if (!dates.length) return;
  const range = { startDate: dates[0], endDate: dates.at(-1), limit: 100 };
  const listByExternalId = async (kind) => {
    const byExternalId = new Map();
    let after;
    do {
      const page = await nutritionPost(pb, `${kind}/list`, { ...range, after });
      for (const item of page.items) byExternalId.set(item.externalId, item);
      after = page.next;
    } while (after);
    return byExternalId;
  };
  const plannedByKey = await listByExternalId("planned");
  const mealsToLog = [];
  let createdOrReplayedPlan = false;

  for (const date of dates) {
    const day = dateValue(date);
    const weekday = day.getUTCDay();
    const profile = varyPortions
      ? historicalMealPortions[Math.abs(day.getTime() / 86_400_000) % historicalMealPortions.length]
      : undefined;
    for (const [order, { meal, food }] of sampleMeals.entries()) {
      const key = `seed-project-cycle:${program.id}:${date}:${meal.toLowerCase()}`;
      const originalPlan = {
        programId: program.id,
        timezone: program.anchor.timezone,
        date,
        meal,
        order,
        quantity: 1,
        source: { kind: "inline", food },
      };
      const planKey = key + ":plan";
      if (!plannedByKey.has(planKey)) {
        await createSeedMeal(
          pb,
          "planned/create",
          planKey,
          { ...originalPlan, quantity: profile?.planned[order] ?? originalPlan.quantity },
          originalPlan,
        );
        createdOrReplayedPlan = true;
      }
      if (date > today || (date === today && meal === "Dinner")) continue;
      mealsToLog.push({ date, meal, key, planKey, order, profile, weekday });
    }
  }

  if (!mealsToLog.length) return;
  // Read after creation so old receipts for deleted or moved plans cannot trigger new logs.
  const currentPlans = createdOrReplayedPlan ? await listByExternalId("planned") : plannedByKey;
  const consumedByKey = await listByExternalId("consumed");
  for (const { date, meal, key, planKey, order, profile, weekday } of mealsToLog) {
    const current = currentPlans.get(planKey);
    const logKey = key + ":eaten";
    if (
      !current ||
      current.data.canceled ||
      current.data.date !== date ||
      consumedByKey.has(logKey)
    )
      continue;

    const entry = { plannedId: current.id, date, meal };
    const originalLog = eatenMeal(
      entry,
      meal === "Breakfast" && weekday === 1 ? 0.75 : 1,
      meal === "Dinner" && weekday === 3,
    );
    await createSeedMeal(
      pb,
      "consumed/create",
      logKey,
      profile
        ? eatenMeal(entry, profile.eaten[order], meal === "Dinner" && profile.substituteDinner)
        : originalLog,
      originalLog,
    );
  }
};

// Close the historical fixture after all evidence and reviews are seeded.
// Opt out when testing the completion dialog on a newly seeded account.
const completeHistoricalProgram = async (pb, fixture) => {
  const path = `/api/paideuo/programs/${fixture.id}/v2`;
  const preview = await pb.send(path + "/completion-preview");
  if (preview.status === "completed") return false;
  if (!preview.canComplete) throw new Error("Historical seed program cannot be completed.");
  await post(pb, path + "/complete", {
    confirm: true,
    expectedAuthorityVersion: preview.authorityVersion,
    expectedBasisHash: preview.basisHash,
  });
  return true;
};

const seed = async () => {
  const pb = await authenticateSeed();
  const timezone = process.env.SEED_TIMEZONE ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const currentWeek = mondayOf(localDate(timezone));
  const requestedStart = process.env.SEED_START_DATE ?? shiftDate(currentWeek, -14);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(requestedStart) ||
    dateValue(requestedStart).getUTCDay() !== 1 ||
    shiftDate(requestedStart, 0) !== requestedStart
  ) {
    throw new Error("SEED_START_DATE must be a Monday in YYYY-MM-DD format.");
  }
  await seedRoutines(pb);
  await seedTemplates(pb);
  const library = await seedPlanningLibrary(pb);
  const active = await seedProgram(pb, program, blocks, requestedStart, timezone, library);
  await seedMacroTargets(pb, active, { calories: 2400, protein: 130, carbohydrate: 290, fat: 80 });

  const today = localDate(active.anchor.timezone);
  const thisWeek = mondayOf(today);
  const activeStart = active.anchor.startLocalDate;
  const activeEnd = active.anchor.endLocalDate;
  const historyEnd = activeStart < thisWeek ? activeStart : thisWeek;
  const historyStart = shiftDate(historyEnd, -planDuration(historyBlocks));
  const history = await seedProgram(
    pb,
    historyProgram,
    historyBlocks,
    historyStart,
    active.anchor.timezone,
    library,
    { variable: false },
  );
  await seedMacroTargets(pb, history, { calories: 2200, protein: 120, carbohydrate: 250, fat: 80 });
  const historyToday = localDate(history.anchor.timezone);
  const historicalSessions =
    history.canonical &&
    (await pb.send(`/api/paideuo/programs/${history.id}/v2/period-reviews`)).publicationVersion !==
      1
      ? (
          await rangeQuery(
            pb,
            "/api/paideuo/calendar",
            history.anchor.startLocalDate,
            history.anchor.endLocalDate,
            42,
          )
        ).filter((s) => s.programId === history.id)
      : await recordHistory(pb, history, historyToday);
  if (
    active.canonical &&
    (await pb.send(`/api/paideuo/programs/${active.id}/v2/period-reviews`)).publicationVersion === 1
  )
    await recordHistory(pb, active, today);

  const { startLocalDate: previousStart, endLocalDate: previousEnd } = history.anchor;
  const firstTwoWeeksEnd = shiftDate(activeStart, 13);
  const currentWeekEnd = shiftDate(thisWeek, 6);
  const sampleEnd = currentWeekEnd > firstTwoWeeksEnd ? currentWeekEnd : firstTwoWeeksEnd;
  await seedMeals(
    pb,
    active,
    daysBetween(activeStart, sampleEnd < activeEnd ? sampleEnd : activeEnd),
    today,
  );
  await seedMeals(pb, history, daysBetween(previousStart, previousEnd), historyToday, {
    varyPortions: true,
  });
  const recentStart = shiftDate(today, -27);
  const checkInRanges =
    recentStart > shiftDate(previousEnd, 1)
      ? [
          [previousStart, previousEnd],
          [recentStart, today],
        ]
      : [[previousStart, today]];
  let createdCheckIns = 0;
  for (const [start, end] of checkInRanges) {
    const activeSessions = await rangeQuery(pb, "/api/paideuo/calendar", start, end, 42);
    createdCheckIns += await seedCheckIns(pb, start, end, [
      ...historicalSessions,
      ...activeSessions.filter(({ programId }) => programId === active.id),
    ]);
  }
  await seedReviewLibrary(pb, active, library);
  await seedReviewLibrary(pb, history, library);
  await seedReviews(pb, active, today, { propose: true });
  await seedReviews(pb, history, historyToday);
  if (process.env.SEED_LEAVE_HISTORY_ACTIVE !== "1") await completeHistoricalProgram(pb, history);
  const draft = await seedProgram(
    pb,
    {
      name: "Climbing Performance · Draft planning sandbox (V2)",
      objective:
        "Explore structural edits, day policies and versioned reusable sessions before publication.",
    },
    blocks,
    shiftDate(thisWeek, 7),
    active.anchor.timezone,
    library,
    { publish: false },
  );
  console.log(`Draft sandbox: /programs/${draft.id}`);
  console.log(`Added ${createdCheckIns} daily check-ins through ${today}.`);
  console.log("Sample meal plans and food logs are available in Nutrition and Calendar.");
  console.log(
    `Active program: /programs/${active.id} · Calendar: /?date=${activeStart}&program=${active.id}`,
  );
  console.log(
    `Previous cycle: /programs/${history.id} · Calendar: /?date=${previousStart}&program=${history.id}`,
  );
};

export {
  buildModel,
  blocks,
  historyBlocks,
  program,
  historyProgram,
  seedPlanningLibrary,
  seedProgram,
  recordHistory,
  seedGoal,
  sessionSnapshot,
  mobilitySnapshot,
  seedReviewLibrary,
  seedReviews,
  completeHistoricalProgram,
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  try {
    await seed();
  } catch (error) {
    // PocketBase errors can include request details. Print only the API message or status.
    const detail =
      error instanceof ClientResponseError
        ? error.response.message ||
          (error.status ? `HTTP ${error.status}` : "Could not reach PocketBase.")
        : error.message;
    console.error(`Program seed failed: ${detail}`);
    process.exitCode = 1;
  }
