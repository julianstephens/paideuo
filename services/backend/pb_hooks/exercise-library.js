/* oxlint-disable import/no-commonjs */
const collection = "paideuo_exercises";
const equipment = new Set(["barbell", "dumbbell", "kettlebell", "exercise band"]);
const idPattern = /^[a-z0-9]{15}$/;

const exerciseFields = (data) => {
  if (!data || typeof data !== "object" || Array.isArray(data) ||
      typeof data.name !== "string" || !data.name.trim() || data.name.trim().length > 200 ||
      typeof data.isLoaded !== "boolean" ||
      (data.equipment != null && data.equipment !== "" && !equipment.has(data.equipment)) ||
      (data.instructions != null && (typeof data.instructions !== "string" ||
        data.instructions.length > 10000))) {
    throw new BadRequestError("Provide a name, isLoaded and optional valid equipment/instructions.");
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
  const [record] = app.findRecordsByFilter(
    collection, "id = {:id} && owner = {:owner}", "", 1, 0, { id, owner },
  );
  if (!record) throw new NotFoundError("Exercise not found.");
  return record;
};

const assertOwnedReferences = (app, owner, components = []) => {
  const unique = new Set(components.map((component) => component.exerciseId ?? component.exercise_id)
    .filter(Boolean));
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
  const rows = app.findRecordsByFilter("paideuo_scheduled_sessions",
    "owner = {:owner} && deleted = false", "-scheduled_date,id", 0, 0, { owner });
  return rows.flatMap((session) => readComponents(session).filter((component) =>
    component && typeof component.name === "string" && !component.exerciseId,
  ).map((component) => ({
    sessionId: session.id,
    scheduledDate: session.getString("scheduled_date"),
    status: session.getString("status"),
    componentKey: component.key,
    name: component.name,
    classification: component.classification || null,
  })));
};

/**
 * Explicit selection, not fuzzy name matching. The client must send exact session IDs,
 * component keys and names from a preview. The entire batch either commits or rolls
 * back. Existing set records/results and component occurrence keys are never changed.
 */
const convert = (app, owner, { exerciseId, selections }) => {
  if (!Array.isArray(selections) || !selections.length || selections.length > 100 ||
      !selections.every((selection) => selection &&
        idPattern.test(selection.sessionId ?? "") &&
        typeof selection.componentKey === "string" && selection.componentKey.length > 0 &&
        typeof selection.name === "string" && selection.name.length > 0)) {
    throw new BadRequestError("Select 1–100 existing components from the preview.");
  }
  let count = 0;
  app.runInTransaction((tx) => {
    ownedExercise(tx, owner, exerciseId);
    const unique = new Set();
    for (const selection of selections) {
      const identity = selection.sessionId + "/" + selection.componentKey;
      if (unique.has(identity)) throw new BadRequestError("Duplicate component selection.");
      unique.add(identity);
      const [session] = tx.findRecordsByFilter(
        "paideuo_scheduled_sessions",
        "id = {:id} && owner = {:owner} && deleted = false",
        "", 1, 0, { id: selection.sessionId, owner },
      );
      if (!session) throw new NotFoundError("Scheduled workout no longer available.");
      const snapshot = JSON.parse(session.getString("prescription_snapshot") || "{}");
      const component = snapshot.components?.find((item) => item.key === selection.componentKey);
      if (!component || component.name !== selection.name || component.exerciseId) {
        throw new BadRequestError("The workout changed since preview. Refresh and choose again.");
      }
      component.exerciseId = exerciseId;
      session.set("prescription_snapshot", snapshot);
      tx.save(session);
      count++;
    }
  });
  return { updated: count, exerciseId };
};

const exerciseHistory = (app, owner, exerciseId, before = "9999-12-31", limit = 40) => {
  const exercise = present(ownedExercise(app, owner, exerciseId));
  const { ownerFilter, componentResultCollection } = require(__hooks + "/calendar-sessions.js");
  const { resultData } = require(__hooks + "/component-results.js");
  const records = app.findRecordsByFilter(
    componentResultCollection,
    "session.deleted = false && session.status = 'completed' && " +
      "session.scheduled_date <= {:before} && " + ownerFilter("session."),
    "-session.scheduled_date,-session.id",
    0, 0, { owner, before },
  );
  app.expandRecords(records, ["session"], null);
  const history = [];
  for (const record of records) {
    const session = record.expandedOne("session");
    if (!session) continue;
    const snapshot = JSON.parse(session.getString("prescription_snapshot") || "{}");
    const component = snapshot.components?.find((item) => item.key === record.getString("component_key"));
    if (component?.exerciseId !== exerciseId) continue;
    for (const set of resultData(record).strengthSets ?? []) {
      if (!Number.isFinite(set?.load?.value) || !set.load.unit) continue;
      history.push({
        date: session.getString("scheduled_date"),
        sessionId: session.id,
        componentKey: component.key,
        setNumber: set.setNumber,
        load: set.load,
        reps: set.reps ?? null,
        recordedAt: set.recordedAt ?? null,
      });
    }
  }
  history.sort((a, b) => b.date.localeCompare(a.date) ||
    (b.recordedAt ?? 0) - (a.recordedAt ?? 0) || b.setNumber - a.setNumber);
  return { exercise, sets: history.slice(0, limit) };
};

module.exports = { exerciseFields, present, ownedExercise, assertOwnedReferences,
  list, save, preview, convert, exerciseHistory };
