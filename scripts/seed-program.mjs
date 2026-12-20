import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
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
    const minutes = prescription.plannedDurationMin + [-10, 0, 5, -5, 10, 0, 5][index % 7];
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
          components: prescriptionSnapshot.components.map(({ key }) => ({
            componentKey: key,
            status: "completed",
          })),
          completion,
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

const trainingDays = slots.map(({ weekday }) => weekday);
const planDuration = (planBlocks) =>
  planBlocks.reduce((total, block) => total + block.weeks.length * 7, 0);

const buildModel = (programId, planBlocks, startLocalDate, timezone) => {
  const model = {
    modelVersion: 2,
    programKey: programId,
    timezone,
    cycles: [],
    instances: [],
    relativeDays: [],
    tracks: [],
    contributions: [],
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
      startOffsetDays,
      parentKey,
      objectives,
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
    addCycle({
      key: blockKey,
      kind: "meso",
      position: blockIndex + 1,
      durationDays: weeks.length * 7,
      startOffsetDays: blockOffset,
      offset: blockOffset,
      parentKey: "cycle",
      objectives: [name, objective],
    });
    for (const [weekIndex, [label, focus, notes]] of weeks.entries()) {
      const key = `${blockKey}-week-${weekIndex + 1}`;
      const offset = blockOffset + weekIndex * 7;
      addCycle({
        key,
        kind: "micro",
        position: weekIndex + 1,
        durationDays: 7,
        startOffsetDays: weekIndex * 7,
        offset,
        parentKey: blockKey,
        objectives: [label, focus],
      });
      const track = {
        key,
        name: label,
        scopeCycleKey: key,
        temporalBasis: "cycle_relative",
        recurrence: { kind: "each_cycle_instance", dayIndices: trainingDays },
        prescriptionRules: [],
      };
      model.tracks.push(track);
      const recovery = weekIndex === weeks.length - 1;
      for (const [index, { weekday: dayIndex, label: title }] of slots.entries()) {
        const template = templates[index];
        const easy = recovery && (index !== 2 || blockIndex === 0);
        const components = hybridComponents(index, template, recovery, easy).map(
          // Native runtime accepts component timing targets. Keep the round
          // instructions available through the reusable routine library.
          ({ routine, ...component }, position) => ({
            ...component,
            key: `component-${position + 1}`,
            ...(routine ? { name: `${component.name} · Round ${routine.round}` } : {}),
          }),
        );
        const snapshot = {
          title,
          description: template.description,
          sessionType: template.sessionType,
          notes: notes[index],
          plannedIntensity: easy ? "easy" : index === 2 ? "hard" : "moderate",
          plannedDurationMin: components.reduce(
            (total, { durationMin }) => total + (durationMin ?? 0),
            0,
          ),
          components,
        };
        const ruleKey = `day-${dayIndex}`;
        const date = shiftDate(startLocalDate, offset + dayIndex - 1);
        track.prescriptionRules.push({ key: ruleKey, version: 1, when: { dayIndex }, snapshot });
        model.contributions.push({
          trackKey: key,
          ruleKey,
          ordinal: 1,
          cycleInstanceKey: key + ":1",
          relativeDayIndex: dayIndex,
          originalLocalDate: date,
          plannedLocalDate: date,
          prescriptionVersion: 1,
          prescriptionSnapshot: snapshot,
        });
        model.relativeDays.push({
          cycleKey: key,
          dayIndex,
          kind: "training",
          prescriptions: [{ key: ruleKey, type: "workout", binding: { trackKey: key, ruleKey } }],
        });
      }
      for (const dayIndex of [1, 3, 5, 7]) {
        model.relativeDays.push({ cycleKey: key, dayIndex, kind: "rest", protectedRest: true });
      }
    }
    blockOffset += weeks.length * 7;
  }
  return model;
};

const seedProgram = async (pb, fields, planBlocks, startLocalDate, timezone) => {
  const programsPath = "/api/paideuo/programs";
  const programs = await pb.send(programsPath);
  const matches = programs.filter(({ name }) => name === fields.name);
  if (matches.length > 1 || matches.some(({ scheduled }) => scheduled)) {
    throw new Error(`Multiple or legacy matches for ${fields.name}.`);
  }
  const { id } = matches[0] ?? (await pb.send(programsPath, { method: "POST", body: fields }));
  const path = `${programsPath}/${id}/v2`;
  const seedOperation = (step) => `seed-project-cycle:v2:${id}:${step}`;
  const get = (route = "") => pb.send(path + route);
  const write = (method, route, step, body) =>
    pb.send(path + route, { method, body: { ...body, operationId: seedOperation(step) } });
  const optional = async (route) => {
    try {
      return await get(route);
    } catch (error) {
      if (error instanceof ClientResponseError && error.status === 404) return null;
      throw error;
    }
  };

  const graph = await get();
  const initial = graph.revisions.find(
    ({ operation_id }) => operation_id === seedOperation("draft"),
  );
  if (!initial && graph.revisions.length)
    throw new Error(`An independent V2 plan exists for ${fields.name}.`);
  const model =
    initial?.after_state.sourceModel ?? buildModel(id, planBlocks, startLocalDate, timezone);
  if (!initial) await write("POST", "/draft", "draft", { model });

  // Recover the original dates from the saved draft if the first run stopped
  // before anchoring. Current command-line defaults apply only to new drafts.
  const first = model.contributions[0];
  const draftStart = shiftDate(first.originalLocalDate, 1 - first.relativeDayIndex);
  const anchor =
    (await optional("/anchor")) ??
    (await write("POST", "/anchor", "anchor", {
      startLocalDate: draftStart,
      endLocalDate: shiftDate(draftStart, model.cycles[0].durationDays - 1),
      timezone: model.timezone,
    }));

  if (!(await get("/published-executions")).items.length) {
    if (!(await get("/execution-staging")).items.length) {
      if (!(await optional("/availability"))) {
        const weekly = slots.map(({ weekday }) => ({
          weekday,
          windows: [
            {
              key: `training-${weekday}`,
              start: "17:00",
              end: "19:00",
              capacityMinutes: 120,
              equipment: [],
            },
          ],
        }));
        await write("PUT", "/availability", "availability", {
          expectedRevision: 0,
          spec: { timezone: anchor.timezone, weekly, exceptions: [] },
        });
      }
      if (!(await optional("/composition-bindings"))) {
        const { prescriptionContributions } = await pb.send(path + "/preview", {
          method: "POST",
          body: {},
        });
        const bindings = prescriptionContributions.map(
          ({ identity, plannedLocalDate, prescriptionSnapshot }) => ({
            contributionIdentity: identity,
            mode: "standalone",
            windowKey: `training-${dateValue(plannedLocalDate).getUTCDay() || 7}`,
            order: 0,
            durationMinutes: prescriptionSnapshot.plannedDurationMin,
            equipment: [],
          }),
        );
        await write("PUT", "/composition-bindings", "bindings", { expectedRevision: 0, bindings });
      }
      const { publication, revisionHash } = await pb.send(path + "/preview", {
        method: "POST",
        body: {},
      });
      if (!publication.ready) {
        const reasons = [...publication.conflicts, ...publication.unknown].map(({ code }) => code);
        throw new Error(`V2 publication blocked for ${fields.name} (${reasons.join(", ")}).`);
      }
      await write("POST", "/publication/stage-draft", "stage", { revisionHash });
    }
    const reservation = await get("/execution-reservations/preview");
    if (reservation.ready) {
      await write("POST", "/execution-reservations/reserve", "reserve", {
        expectedStagingHash: reservation.stagingHash,
      });
    }
    const { fingerprint } = await get("/publication/preview-commit");
    await write("POST", "/publication/commit", "publish", { expectedFingerprint: fingerprint });
  }

  const activation = await get("/activation/preview");
  if (activation.status === "ready" && activation.runtimeCompatible) {
    await write("POST", "/activation/confirm", "activate", {
      expectedBasisHash: activation.basisHash,
      expectedAuthorityVersion: activation.authorityVersion,
    });
  }
  if (!(await get("/runtime")).enabled)
    throw new Error(`Native V2 runtime is unavailable for ${fields.name}.`);
  return { id, anchor };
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

const seed = async () => {
  const pb = await authenticateSeed();
  const timezone = process.env.SEED_TIMEZONE ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const currentWeek = mondayOf(localDate(timezone));
  const requestedStart = process.env.SEED_START_DATE ?? currentWeek;
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(requestedStart) ||
    dateValue(requestedStart).getUTCDay() !== 1 ||
    shiftDate(requestedStart, 0) !== requestedStart
  ) {
    throw new Error("SEED_START_DATE must be a Monday in YYYY-MM-DD format.");
  }
  await seedRoutines(pb);
  await seedTemplates(pb);
  const active = await seedProgram(pb, program, blocks, requestedStart, timezone);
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
  );
  await seedMacroTargets(pb, history, { calories: 2200, protein: 120, carbohydrate: 250, fat: 80 });
  const historyToday = localDate(history.anchor.timezone);
  const historicalSessions = await recordHistory(pb, history, historyToday);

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
  console.log(`Added ${createdCheckIns} daily check-ins through ${today}.`);
  console.log("Sample meal plans and food logs are available in Nutrition and Calendar.");
  console.log(
    `Active program: /programs/${active.id} · Calendar: /?date=${activeStart}&program=${active.id}`,
  );
  console.log(
    `Previous cycle: /programs/${history.id} · Calendar: /?date=${previousStart}&program=${history.id}`,
  );
};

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
