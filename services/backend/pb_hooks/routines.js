/* oxlint-disable import/no-commonjs */
const collection = "paideuo_routines";

const present = (record) => ({
  id: record.id,
  name: record.getString("name"),
  components: JSON.parse(record.getString("components")),
});

const fields = ({ name, components }, previous = []) => {
  if (typeof name !== "string" || !name.trim() || name.trim().length > 200) {
    throw new BadRequestError("Enter a routine name up to 200 characters.");
  }
  if (!Array.isArray(components) || !components.length) {
    throw new BadRequestError("Choose at least one component for the routine.");
  }
  const componentValues = require(__hooks + "/prescription-components.js");
  const { presentComponent } = require(__hooks + "/prescription-fields.cjs");
  return {
    name: name.trim(),
    components: componentValues(components, previous).map((component) =>
      presentComponent({ ...component, routine: null }),
    ),
  };
};

const handle = (event, nativePreview = false) => {
  const { app } = event;
  const owner = event.auth.id;
  const id = event.request.pathValue("id");
  const method = event.request.method;
  const owned = (db) => {
    const [record] = db.findRecordsByFilter(
      collection,
      "owner = {:owner} && id = {:id}",
      "",
      1,
      0,
      { owner, id },
    );
    if (!record) throw new NotFoundError("Routine not found.");
    return record;
  };

  if (nativePreview) {
    if (method !== "GET" || !id) throw new NotFoundError();
    return event.json(
      200,
      require(__hooks + "/program-model-v2-session-reuse.cjs").previewRoutine(
        app,
        owner,
        present(owned(app)),
      ),
    );
  }

  if (method === "GET") {
    if (id) return event.json(200, present(owned(app)));
    const records = app.findRecordsByFilter(collection, "owner = {:owner}", "name,id", 0, 0, {
      owner,
    });
    return event.json(200, records.map(present));
  }
  if (method === "POST" && !id) {
    const record = new Record(app.findCollectionByNameOrId(collection), {
      ...fields(event.requestInfo().body),
      owner,
    });
    require(__hooks + "/exercise-library.js").assertOwnedReferences(
      app,
      owner,
      present(record).components,
    );
    app.save(record);
    return event.json(201, present(record));
  }
  if (method === "PATCH" && id) {
    const body = event.requestInfo().body;
    let result;
    app.runInTransaction((tx) => {
      const record = owned(tx);
      const current = present(record);
      for (const [key, value] of Object.entries(
        fields({ ...current, ...body }, current.components),
      )) {
        record.set(key, value);
      }
      require(__hooks + "/exercise-library.js").assertOwnedReferences(
        tx,
        owner,
        present(record).components,
      );
      tx.save(record);
      result = present(record);
    });
    return event.json(200, result);
  }
  if (method === "DELETE" && id) {
    app.delete(owned(app));
    return event.noContent(204);
  }
  throw new NotFoundError();
};

module.exports = handle;
