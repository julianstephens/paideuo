/* oxlint-disable import/no-commonjs */
const { serialize } = require(__hooks + "/program-model-v2-domain.cjs");
const find = (db, table, filter, params) => db.findRecordsByFilter(table, filter, "", 0, 0, params);
const own = (db, programId, owner) => {
  const [p] = find(db, "paideuo_programs", "id = {:programId} && owner = {:owner}", {
    programId,
    owner,
  });
  if (!p) throw new NotFoundError("Program not found.");
  return p;
};
const active = (db, programId, owner) => {
  const [row] = find(
    db,
    "paideuo_v2_schedule_anchors",
    "program = {:programId} && owner = {:owner}",
    { programId, owner },
  );
  return row;
};
const publicAnchor = (row) => ({
  programId: row.getString("program"),
  startLocalDate: row.getString("start_local_date"),
  endLocalDate: row.getString("end_local_date"),
  timezone: row.getString("timezone"),
  revision: row.getInt("revision"),
});
const date = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new BadRequestError("Invalid local civil date.");
  const ms = Date.parse(value + "T00:00:00.000Z");
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== value)
    throw new BadRequestError("Invalid local civil date.");
  return value;
};
const validate = (input) => {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some(
      (k) => !["startLocalDate", "endLocalDate", "timezone", "operationId"].includes(k),
    )
  )
    throw new BadRequestError("Invalid scheduling anchor payload.");
  const startLocalDate = date(input.startLocalDate),
    endLocalDate = date(input.endLocalDate);
  if (endLocalDate < startLocalDate)
    throw new BadRequestError("Scheduling anchor must end on or after start.");
  if (
    typeof input.timezone !== "string" ||
    input.timezone.length > 100 ||
    !(input.timezone === "UTC" || /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+$/.test(input.timezone))
  )
    throw new BadRequestError("A named IANA timezone is required.");
  if (
    typeof input.operationId !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(input.operationId)
  )
    throw new BadRequestError("A stable operationId is required.");
  return { startLocalDate, endLocalDate, timezone: input.timezone, operationId: input.operationId };
};
const read = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  own(event.app, programId, owner);
  const authoring = require("./program-model-v2-draft-authoring.cjs");
  if (authoring.hasCanonical(event.app, programId) &&
      !require("./program-model-v2-revision-publication.cjs").hasPublication(event.app, programId)) {
    let structure;
    event.app.runInTransaction((db) => { structure = authoring.selection(db, programId, owner).structure; });
    return event.json(200, structure.anchor);
  }
  const row = active(event.app, programId, owner);
  if (!row) throw new NotFoundError("V2 schedule anchor has not been established.");
  let anchor = publicAnchor(row);
  // A structural successor owns its versioned horizon; keep the genesis row intact.
  const publication = require("./program-model-v2-revision-publication.cjs");
  if (publication.hasSelection?.(event.app, programId)) {
    const selection = require("./program-model-v2-native-read.cjs").read(event.app, programId, owner);
    const structure = selection && require("./program-model-v2-selected-publication.cjs").selectedStructure(event.app, programId, owner, selection.selectionId);
    if (structure) anchor = structure.anchor;
  }
  return event.json(200, anchor);
};
const establish = (tx, programId, owner, raw) => {
  const input = validate(raw);
  const fingerprint = $security.sha256(serialize(input));
  const program = own(tx, programId, owner);
  if (!["draft", "active"].includes(program.getString("status")))
    throw new BadRequestError("Archived or completed program cannot establish a new anchor.");
  const existing = active(tx, programId, owner);
  if (existing) {
    if (
      existing.getString("operation_id") !== input.operationId ||
      existing.getString("request_hash") !== fingerprint
    )
      throw new ApiError(
        409,
        "A V2 schedule anchor exists; changes require a versioned structural revision.",
      );
    return { result: publicAnchor(existing), replayed: true };
  }
  const revisions = find(tx, "paideuo_v2_revisions", "program = {:programId} && owner = {:owner}", {
    programId,
    owner,
  });
  // A persisted source model is authoritative for the draft timezone.
  const initial = revisions.find((r) => r.getString("kind") === "structure_edit");
  if (!initial)
    throw new BadRequestError("Create a V2 draft before establishing its schedule anchor.");
  if (revisions.length !== 1) {
    throw new ApiError(409, "Existing V2 revisions need an audited anchor reconciliation.");
  }
  const contributions = find(
    tx,
    "paideuo_v2_contributions",
    "program = {:programId} && owner = {:owner}",
    { programId, owner },
  );
  const compositions = find(
    tx,
    "paideuo_v2_compositions",
    "program = {:programId} && owner = {:owner}",
    { programId, owner },
  );
  if (contributions.some((c) => c.getString("state") !== "draft") || compositions.length) {
    throw new ApiError(409, "Published or composed V2 work needs audited anchor reconciliation.");
  }
  const state = JSON.parse(initial.getString("after_state") || "null");
  const sourceModel = state?.sourceModel;
  if (
    !sourceModel ||
    sourceModel.programKey !== programId ||
    sourceModel.timezone !== input.timezone
  )
    throw new BadRequestError("Scheduling timezone must match the persisted V2 draft.");
  const instances = find(
    tx,
    "paideuo_v2_cycle_instances",
    "program = {:programId} && owner = {:owner}",
    { programId, owner },
  );
  const span =
    Math.floor(
      (Date.parse(input.endLocalDate + "T00:00:00Z") -
        Date.parse(input.startLocalDate + "T00:00:00Z")) /
        86400000,
    ) + 1;
  if (instances.some((i) => i.getInt("end_relative_day_exclusive") - 1 > span))
    throw new BadRequestError("Anchor horizon does not contain all V2 cycle instances.");
  const collection = tx.findCollectionByNameOrId("paideuo_v2_schedule_anchors");
  const row = new Record(collection, {
    owner,
    program: programId,
    start_local_date: input.startLocalDate,
    end_local_date: input.endLocalDate,
    timezone: input.timezone,
    revision: 1,
    operation_id: input.operationId,
    request_hash: fingerprint,
  });
  tx.save(row);
  return { result: publicAnchor(row), replayed: false };
};
const create = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  own(event.app, programId, owner);
  const input = event.requestInfo().body;
  if (typeof input?.operationId === "string" && input.operationId.startsWith("native-create:"))
    throw new BadRequestError("This operation ID is reserved for native program creation.");
  let response;
  event.app.runInTransaction((tx) => {
    response = establish(tx, programId, owner, input);
  });
  return event.json(response.replayed ? 200 : 201, {
    ...response.result,
    replayed: response.replayed,
  });
};
module.exports = { create, read, publicAnchor, active, establish };

