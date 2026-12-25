/* oxlint-disable import/no-commonjs */
// Display metadata is deliberately separate from the fenced publication
// record. Neither changing a title nor deleting an unpublished draft may
// mutate execution identities, selections, cutover authority or results.
const metadataTable = "paideuo_program_display_metadata";
const completionTable = "paideuo_v2_program_completions";
const query = (db, table, filter, params) =>
  db.findRecordsByFilter(table, filter, "id", 0, 0, params);
const rows = (db, table, programId) => {
  if (typeof db.hasTable !== "function" || !db.hasTable(table)) return [];
  const collection = db.findCollectionByNameOrId(table);
  if (
    collection.fields &&
    typeof collection.fields.getByName === "function" &&
    !collection.fields.getByName("program")
  )
    return [];
  return query(db, table, "program = {:programId}", { programId });
};
const owned = (db, programId, owner) => {
  const programs = query(db, "paideuo_programs", "id = {:programId} && owner = {:owner}", {
    programId,
    owner,
  });
  if (programs.length !== 1) throw new NotFoundError("Program not found.");
  return programs[0];
};
const status = (db, program) => {
  const completions = rows(db, completionTable, program.id);
  if (
    completions.length > 1 ||
    completions.some((r) => r.getString("owner") !== program.getString("owner"))
  )
    throw new ApiError(409, "Program lifecycle requires reconciliation.");
  return completions.length ? "completed" : program.getString("status");
};
const blockers = [
  "program_completions",
  "execution_staging",
  "execution_reservations",
  "published_executions",
  "execution_results",
  "recorded_workouts",
  "native_authority",
  "activation_receipts",
  "publication_selections",
  "cutover_authority",
  "legacy_execution_identities",
  "legacy_history",
  "legacy_occurrence_evidence",
  "contributions",
  "compositions",
  "composition_members",
  "composition_bindings",
  "device_sync_reports",
  "device_registry",
  "device_lifecycle",
  "device_credentials",
  "device_roster_assertions",
  "rehearsal_results",
].map((t) => "paideuo_v2_" + t);
const draftTables = [
  "relative_days",
  "tracks",
  "cycle_instances",
  "cycles",
  "schedule_anchors",
  "availability",
  "revisions",
  "structural_revision_drafts",
].map((t) => "paideuo_v2_" + t);
const managed = (db, programId) =>
  [...draftTables, ...blockers].some((t) => rows(db, t, programId).length);
const evidence = (db, programId) =>
  blockers.some((t) => rows(db, t, programId).length) ||
  rows(db, "paideuo_v2_revisions", programId).some(
    (r) => !["structure_edit", "prescription_edit"].includes(r.getString("kind")),
  );
const metadata = (db, program) => {
  const stored = typeof db.hasTable === "function" ? rows(db, metadataTable, program.id) : [];
  if (stored.length > 1 || stored.some((r) => r.getString("owner") !== program.getString("owner")))
    throw new ApiError(409, "Program metadata requires reconciliation.");
  const row = stored[0] ?? program;
  return Object.fromEntries(["name", "objective", "description"].map((k) => [k, row.getString(k)]));
};
const edit = (db, programId, owner, input) => {
  const program = owned(db, programId, owner);
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    !Object.keys(input).length ||
    Object.keys(input).some((k) => !["name", "objective", "description"].includes(k))
  )
    throw new BadRequestError("Only program details can be edited.");
  const fields = metadata(db, program);
  for (const [k, v] of Object.entries(input)) {
    if (
      typeof v !== "string" ||
      v.trim().length > (k === "name" ? 200 : 10000) ||
      (k === "name" && !v.trim())
    )
      throw new BadRequestError("Enter a valid " + k + ".");
    fields[k] = v.trim();
  }
  if (
    query(db, "paideuo_programs", "owner = {:owner}", { owner }).some(
      (p) => p.id !== programId && metadata(db, p).name.toLowerCase() === fields.name.toLowerCase(),
    )
  )
    throw new BadRequestError("A program with that name already exists.");
  if (evidence(db, programId) || program.getString("status") !== "draft") {
    if (!db.hasTable(metadataTable))
      throw new ApiError(
        409,
        "Apply the program metadata migration before editing published details.",
      );
    const previous = rows(db, metadataTable, programId)[0];
    const row =
      previous ??
      new Record(db.findCollectionByNameOrId(metadataTable), { owner, program: programId });
    for (const [k, v] of Object.entries(fields)) row.set(k, v);
    db.save(row);
  } else {
    for (const [k, v] of Object.entries(fields)) program.set(k, v);
    db.save(program);
  }
  return { id: programId };
};
const remove = (db, programId, owner) => {
  const program = owned(db, programId, owner);
  if (
    program.getString("status") !== "draft" ||
    evidence(db, programId) ||
    ["paideuo_program_schedules", "paideuo_blocks"].some((t) => rows(db, t, programId).length)
  )
    throw new ApiError(
      409,
      "Only unpublished drafts without execution or migration evidence can be deleted.",
    );
  const all = new Map([...draftTables, metadataTable].map((t) => [t, rows(db, t, programId)]));
  if ([...all.values()].flat().some((r) => r.getString("owner") !== owner))
    throw new ApiError(409, "Draft ownership requires reconciliation.");
  for (const table of [
    "paideuo_v2_relative_days",
    "paideuo_v2_tracks",
    "paideuo_v2_cycle_instances",
    "paideuo_v2_cycles",
    "paideuo_v2_schedule_anchors",
    "paideuo_v2_availability",
    "paideuo_v2_revisions",
    "paideuo_v2_structural_revision_drafts",
    metadataTable,
  ]) {
    let pending = all.get(table);
    const parent =
      table === "paideuo_v2_cycles"
        ? "parent"
        : table === "paideuo_v2_cycle_instances"
          ? "parent_instance"
          : null;
    // Remove child rows before referenced parent rows, without relying on
    // PocketBase relation cascade behavior or touching another program.
    while (pending.length) {
      const leaves = parent
        ? pending.filter((r) => !pending.some((other) => other.getString(parent) === r.id))
        : pending;
      if (!leaves.length) throw new ApiError(409, "Draft hierarchy requires reconciliation.");
      for (const row of leaves) db.delete(row);
      const removed = new Set(leaves.map((r) => r.id));
      pending = pending.filter((r) => !removed.has(r.id));
    }
  }
  db.delete(program);
  return { id: programId };
};
const handle = (event, programId, action) => {
  let result;
  event.app.runInTransaction((db) => {
    result =
      action === "edit"
        ? edit(db, programId, event.auth.id, event.requestInfo().body)
        : remove(db, programId, event.auth.id);
  });
  return event.json(200, result);
};
const deleteDraft = (event) => {
  const input = event.requestInfo().body;
  if (!input || Object.keys(input).length !== 1 || input.confirm !== true)
    throw new BadRequestError("Explicit confirmation is required to delete a draft.");
  return handle(event, event.request.pathValue("programId"), "delete");
};
// Closing a verified native selection is a lifecycle write only. Do not
// revoke runtime authority: delayed workout evidence still belongs to its seal.
const assertOpen = (db, programId, owner) => {
  const program = owned(db, programId, owner);
  if (["completed", "archived"].includes(status(db, program)))
    throw new ApiError(409, "This program is closed to schedule changes.");
  return program;
};
const completionState = (db, programId, owner, todayOverride) => {
  const program = owned(db, programId, owner);
  const access = require("./program-model-v2-runtime.cjs").access(db, programId, owner);
  if (!access.enabled || !access.native)
    throw new ApiError(409, "Only a verified active native program can be completed.");
  const reader = require("./program-model-v2-native-read.cjs");
  const selection = reader.read(db, programId, owner);
  const sessions = reader.ready(selection, null);
  if (!sessions || (!sessions.length && status(db, program) !== "completed"))
    throw new ApiError(409, "Published sessions could not be verified.");
  const todayFor = require("./program-model-v2-successor-revision.cjs").todayFor;
  const counts = { completed: 0, skipped: 0, outstanding: 0, future: 0 };
  for (const session of sessions) {
    if (session.status === "completed") counts.completed++;
    else if (session.status === "skipped") counts.skipped++;
    else counts.outstanding++;
    if (
      session.status === "planned" &&
      session.scheduledDate > (todayOverride ?? todayFor(session.timezone))
    )
      counts.future++;
  }
  const lifecycleStatus = status(db, program);
  return {
    programId,
    status: lifecycleStatus === "draft" ? "active" : lifecycleStatus,
    authorityVersion: access.authorityVersion,
    basisHash: access.basisHash,
    ...counts,
    canComplete: ["draft", "active"].includes(lifecycleStatus) && counts.future === 0,
  };
};
const previewCompletion = (event, todayOverride) => {
  let result;
  event.app.runInTransaction((db) => {
    result = completionState(
      db,
      event.request.pathValue("programId"),
      event.auth.id,
      todayOverride,
    );
  });
  return event.json(200, result);
};
const recordCompletion = (db, id, owner, authorityVersion, basisHash) => {
  if (!db.hasTable(completionTable))
    throw new ApiError(409, "Apply the native program completion migration first.");
  db.save(
    new Record(db.findCollectionByNameOrId(completionTable), {
      owner,
      program: id,
      authority_version: authorityVersion,
      basis_hash: basisHash,
    }),
  );
};
const hasCompletionProof = (db, id, owner, authorityVersion, basisHash) => {
  const receipts = rows(db, completionTable, id);
  return (
    receipts.length === 1 &&
    receipts[0].getString("owner") === owner &&
    receipts[0].getInt("authority_version") === authorityVersion &&
    receipts[0].getString("basis_hash") === basisHash
  );
};
// An early end is identifiable by the server-generated terminal preview
// receipt selected by the completion proof, not a client-supplied reason.
const endedEarly = (db, program) => {
  const receipts = rows(db, completionTable, program.id);
  if (receipts.length !== 1) return false;
  const receipt = receipts[0],
    owner = program.getString("owner");
  if (receipt.getString("owner") !== owner) return false;
  const selections = rows(db, "paideuo_v2_publication_selections", program.id);
  const selected = selections.find(
    (r) =>
      r.getInt("version") === receipt.getInt("authority_version") &&
      r.getString("basis_hash") === receipt.getString("basis_hash") &&
      r.getString("owner") === owner,
  );
  if (!selected) return false;
  const revision = rows(db, "paideuo_v2_revisions", program.id).find(
    (r) => r.id === selected.getString("publication_receipt") && r.getString("owner") === owner,
  );
  const result =
    revision && JSON.parse(revision.getString("after_state"))?.revisionPublicationResult;
  return !!(
    result &&
    result.basisHash === receipt.getString("basis_hash") &&
    result.previewId === "termination-preview:" + result.previewHash
  );
};
const completeNative = (event, todayOverride) => {
  const input = event.requestInfo().body;
  if (
    !input ||
    Object.keys(input).sort().join(",") !== "confirm,expectedAuthorityVersion,expectedBasisHash" ||
    input.confirm !== true ||
    !Number.isSafeInteger(input.expectedAuthorityVersion) ||
    input.expectedAuthorityVersion < 1 ||
    !/^[a-f0-9]{64}$/.test(input.expectedBasisHash ?? "")
  )
    throw new BadRequestError("Confirm a verified program completion preview.");
  const id = event.request.pathValue("programId"),
    owner = event.auth.id;
  event.app.runInTransaction((db) => {
    const state = completionState(db, id, owner, todayOverride);
    if (
      state.authorityVersion !== input.expectedAuthorityVersion ||
      state.basisHash !== input.expectedBasisHash
    )
      throw new ApiError(409, "Publication changed. Review completion again.");
    if (state.status === "completed") return;
    if (!state.canComplete)
      throw new ApiError(
        409,
        "Only an active program with no future scheduled sessions can be completed.",
      );
    recordCompletion(db, id, owner, state.authorityVersion, state.basisHash);
  });
  return event.json(200, { id, status: "completed" });
};
module.exports = {
  owned,
  managed,
  metadata,
  status,
  edit,
  remove,
  handle,
  deleteDraft,
  assertOpen,
  previewCompletion,
  completeNative,
  recordCompletion,
  hasCompletionProof,
  endedEarly,
};
