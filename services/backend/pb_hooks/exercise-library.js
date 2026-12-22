/* oxlint-disable import/no-commonjs */
const collection = "paideuo_exercises";
const equipment = new Set(["barbell", "dumbbell", "kettlebell", "exercise band"]);
const idPattern = /^[a-z0-9]{15}$/;

const exerciseFields = (data) => {
  if (
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    typeof data.name !== "string" ||
    !data.name.trim() ||
    data.name.trim().length > 200 ||
    typeof data.isLoaded !== "boolean" ||
    (data.equipment != null && data.equipment !== "" && !equipment.has(data.equipment)) ||
    (data.instructions != null &&
      (typeof data.instructions !== "string" || data.instructions.length > 10000))
  ) {
    throw new BadRequestError(
      "Provide a name, isLoaded and optional valid equipment/instructions.",
    );
  }
  return {
    name: data.name.trim(),
    is_loaded: data.isLoaded,
    equipment: data.equipment || "",
    instructions: data.instructions?.trim() || "",
  };
};

const present = (record) => ({
  id: record.id,
  name: record.getString("name"),
  isLoaded: record.getBool("is_loaded"),
  equipment: record.getString("equipment") || null,
  instructions: record.getString("instructions"),
});

const ownedExercise = (app, owner, id) => {
  if (!idPattern.test(id ?? "")) throw new BadRequestError("Invalid exercise ID.");
  const [record] = app.findRecordsByFilter(collection, "id = {:id} && owner = {:owner}", "", 1, 0, {
    id,
    owner,
  });
  if (!record) throw new NotFoundError("Exercise not found.");
  return record;
};

const assertOwnedReferences = (app, owner, components = []) => {
  const unique = new Set(
    components.map((component) => component.exerciseId ?? component.exercise_id).filter(Boolean),
  );
  for (const id of unique) ownedExercise(app, owner, id);
};

const list = (app, owner) =>
  app.findRecordsByFilter(collection, "owner = {:owner}", "name,id", 0, 0, { owner }).map(present);

const save = (app, owner, data, id = null) => {
  const values = exerciseFields(data);
  const record = id
    ? ownedExercise(app, owner, id)
    : new Record(app.findCollectionByNameOrId(collection), { owner, ...values });
  for (const [field, value] of Object.entries(values)) record.set(field, value);
  app.save(record);
  return present(record);
};

const readComponents = (record) =>
  JSON.parse(record.getString("prescription_snapshot") || "{}").components ?? [];

const preview = (app, owner) => {
  const sessions = app.findRecordsByFilter(
    "paideuo_scheduled_sessions",
    "owner = {:owner} && deleted = false",
    "-scheduled_date,id",
    0,
    0,
    { owner },
  );
  const scheduled = sessions.flatMap((session) =>
    readComponents(session)
      .filter((component) => component?.name && !component.exerciseId)
      .map((component) => ({
        kind: "scheduled",
        resourceId: session.id,
        scheduledDate: session.getString("scheduled_date"),
        status: session.getString("status"),
        componentKey: component.key,
        name: component.name,
        classification: component.classification || null,
      })),
  );
  const jsonItems = (table, field, kind) =>
    app
      .findRecordsByFilter(table, "owner = {:owner}", "name,id", 0, 0, { owner })
      .flatMap((record) =>
        JSON.parse(record.getString(field) || "[]")
          .filter((component) => component?.name && !component.exerciseId)
          .map((component) => ({
            kind,
            resourceId: record.id,
            componentKey: component.key,
            name: component.name,
            classification: component.classification || null,
            status: "library",
          })),
      );
  const templates = jsonItems("paideuo_session_templates", "components", "template");
  const routines = jsonItems("paideuo_routines", "components", "routine");
  const program = app
    .findRecordsByFilter(
      "paideuo_training_components",
      "prescription.program_week.block.program.owner = {:owner} && exercise_id = ''",
      "position,id",
      0,
      0,
      { owner },
    )
    .map((record) => ({
      kind: "program",
      resourceId: record.id,
      componentKey: record.getString("external_key") || record.id,
      name: record.getString("name"),
      classification: record.getString("classification") || null,
      status: "program",
    }));
  return [...scheduled, ...templates, ...routines, ...program];
};

/**
 * Explicit, owner-scoped, transactional selection, never fuzzy matching.
 * A selection links a component's identity; existing sets/results and occurrence
 * keys remain intact. The name precondition prevents stale previews being applied.
 */
const convert = (app, owner, { exerciseId, selections }) => {
  const supported = new Set(["scheduled", "template", "routine", "program"]);
  if (
    !Array.isArray(selections) ||
    !selections.length ||
    selections.length > 100 ||
    !selections.every(
      (selection) =>
        selection &&
        supported.has(selection.kind || "scheduled") &&
        idPattern.test(selection.resourceId ?? selection.sessionId ?? "") &&
        typeof selection.componentKey === "string" &&
        !!selection.componentKey &&
        typeof selection.name === "string" &&
        !!selection.name,
    )
  ) {
    throw new BadRequestError("Select 1–100 existing components from the preview.");
  }
  let count = 0;
  app.runInTransaction((tx) => {
    ownedExercise(tx, owner, exerciseId);
    const unique = new Set();
    for (const selection of selections) {
      const kind = selection.kind || "scheduled";
      const resourceId = selection.resourceId || selection.sessionId;
      const key = kind + "/" + resourceId + "/" + selection.componentKey;
      if (unique.has(key)) throw new BadRequestError("Duplicate component selection.");
      unique.add(key);
      if (kind === "program") {
        const [row] = tx.findRecordsByFilter(
          "paideuo_training_components",
          "id = {:id} && prescription.program_week.block.program.owner = {:owner}",
          "",
          1,
          0,
          { id: resourceId, owner },
        );
        if (
          !row ||
          (row.getString("external_key") || row.id) !== selection.componentKey ||
          row.getString("name") !== selection.name ||
          row.getString("exercise_id")
        ) {
          throw new BadRequestError("Program component changed; refresh the preview.");
        }
        row.set("exercise_id", exerciseId);
        tx.save(row);
      } else {
        const table =
          kind === "scheduled"
            ? "paideuo_scheduled_sessions"
            : kind === "template"
              ? "paideuo_session_templates"
              : "paideuo_routines";
        const [row] = tx.findRecordsByFilter(
          table,
          "id = {:id} && owner = {:owner}" + (kind === "scheduled" ? " && deleted = false" : ""),
          "",
          1,
          0,
          { id: resourceId, owner },
        );
        if (!row) throw new NotFoundError("Component source no longer available.");
        const field = kind === "scheduled" ? "prescription_snapshot" : "components";
        const document = JSON.parse(row.getString(field) || (kind === "scheduled" ? "{}" : "[]"));
        const components = kind === "scheduled" ? document.components : document;
        const component = components?.find((item) => item.key === selection.componentKey);
        if (!component || component.name !== selection.name || component.exerciseId) {
          throw new BadRequestError("Component changed since preview; refresh and choose again.");
        }
        component.exerciseId = exerciseId;
        row.set(field, document);
        tx.save(row);
      }
      count++;
    }
  });
  return { updated: count, exerciseId };
};

const readExerciseHistory = (
  app,
  owner,
  exerciseId,
  before = "9999-12-31",
  limit = null,
  filters = {},
) => {
  const exercise = present(ownedExercise(app, owner, exerciseId));
  if (filters.start && (!/^\d{4}-\d{2}-\d{2}$/.test(filters.start) || filters.start > before))
    throw new BadRequestError("Choose a valid start date before the end date.");
  const { ownerFilter, componentResultCollection } = require(__hooks + "/calendar-sessions.js");
  const { resultData } = require(__hooks + "/component-results.js");
  const records = app.findRecordsByFilter(
    componentResultCollection,
    "session.deleted = false && session.status = 'completed' && " +
      "session.scheduled_date <= {:before} && " +
      ownerFilter("session."),
    "-session.scheduled_date,-session.id",
    0,
    0,
    { owner, before },
  );
  app.expandRecords(records, ["session"], null);
  const history = [];
  const occurrences = [];
  const append = (date, sessionId, component, result) => {
    occurrences.push({
      date,
      sessionId,
      componentKey: component.key,
      durationMin: result.durationMin,
      reps: result.reps,
      rpe: result.rpe,
      sets: result.sets,
      strengthSets: result.strengthSets ?? [],
      load: result.load,
    });
    for (const set of result.strengthSets ?? []) {
      if (!Number.isFinite(set?.load?.value) || !set.load.unit) continue;
      history.push({
        date,
        sessionId,
        componentKey: component.key,
        setNumber: set.setNumber,
        load: set.load,
        reps: set.reps ?? null,
        recordedAt: set.recordedAt ?? null,
      });
    }
  };
  for (const record of records) {
    const session = record.expandedOne("session");
    if (!session) continue;
    const snapshot = JSON.parse(session.getString("prescription_snapshot") || "{}");
    const component = snapshot.components?.find(
      (item) => item.key === record.getString("component_key"),
    );
    if (component?.exerciseId !== exerciseId) continue;
    const date = session.getString("scheduled_date");
    if (filters.start && date < filters.start) continue;
    const schedule = session.getString("schedule");
    if (filters.program || filters.block) {
      if (!schedule) continue;
      const plan = app.findRecordById("paideuo_program_schedules", schedule);
      if (filters.program && plan.getString("program") !== filters.program) continue;
      if (
        filters.block &&
        JSON.parse(session.getString("source_attribution") || "null")?.blockId !== filters.block
      )
        continue;
    }
    append(date, session.id, component, resultData(record));
  }
  // Native executions never write V1 component-result rows. Read the same
  // verified calendar projection used by ordinary review, with its canonical
  // execution/component identities. V1 block attribution has no native meaning.
  if (!filters.block) {
    const native = require(__hooks + "/program-model-v2-native-calendar.cjs");
    const sessions = native.read(app, {
      owner,
      programId: filters.program,
      start: filters.start,
      end: before,
    });
    for (const session of sessions) {
      if (session.status !== "completed") continue;
      for (const result of session.componentResults) {
        const component = session.prescription.components.find(
          (c) => c.key === result.componentKey,
        );
        if (component?.exerciseId !== exerciseId) continue;
        append(session.scheduledDate, session.id, component, result);
      }
    }
  }
  occurrences.sort(
    (a, b) => b.date.localeCompare(a.date) || b.sessionId.localeCompare(a.sessionId),
  );
  history.sort(
    (a, b) =>
      b.date.localeCompare(a.date) ||
      (b.recordedAt ?? 0) - (a.recordedAt ?? 0) ||
      b.setNumber - a.setNumber,
  );
  const numericReps = (value) =>
    typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value) : null;
  const reps = occurrences
    .flatMap((item) =>
      item.strengthSets.length
        ? item.strengthSets.map((set) => numericReps(set.reps))
        : [numericReps(item.reps)],
    )
    .filter((value) => value !== null);
  const efforts = occurrences.flatMap((item) =>
    item.rpe != null
      ? [item.rpe]
      : item.strengthSets.flatMap((set) => (set.rpe == null ? [] : [set.rpe])),
  );
  return {
    exercise,
    sets: limit == null ? history : history.slice(0, limit),
    occurrences,
    statistics: {
      occurrences: occurrences.length,
      reps: reps.length ? reps.reduce((sum, value) => sum + value, 0) : null,
      meanRpe: efforts.length
        ? efforts.reduce((sum, value) => sum + value, 0) / efforts.length
        : null,
    },
  };
};

const exerciseHistory = (app, owner, exerciseId, before, limit, filters) => {
  let result;
  app.runInTransaction((tx) => {
    result = readExerciseHistory(tx, owner, exerciseId, before, limit, filters);
  });
  return result;
};

module.exports = {
  exerciseFields,
  present,
  ownedExercise,
  assertOwnedReferences,
  list,
  save,
  preview,
  convert,
  exerciseHistory,
};
