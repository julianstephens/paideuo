/* oxlint-disable import/no-commonjs */
// Called only by an offline, generated rehearsal migration, never an HTTP route.
const { createDraft } = require("./program-model-v2.cjs");
const { validateModelGraph, serialize } = require("./program-model-v2-domain.cjs");
const { preparationRecords } = require("./program-model-v2-legacy-publication-preparation.cjs");
const {
  materializationRecords,
} = require("./program-model-v2-legacy-execution-materialization.cjs");
const { publicationRecords } = require("./program-model-v2-legacy-publication-seal.cjs");
const { historyRecords } = require("./program-model-v2-legacy-history.cjs");
const { inventory } = require("./program-model-v2-published-consumer.cjs");
const assert = (ok, message) => {
  if (!ok) throw Error(message);
};
const table = "paideuo_v2_legacy_occurrence_evidence";

const applyDisposableDraft = (db, payload) => {
  const { programId, owner, model, occurrences, ledgerHash } = payload;
  assert(
    payload.materializationPreparationHash == null || payload.publicationPlan,
    "Materialization requires a verified publication plan.",
  );
  assert(
    payload.publicationMaterializationHash == null ||
      payload.materializationPreparationHash != null,
    "Publication requires verified materialization.",
  );
  assert(
    payload.historyPublicationHash == null || payload.publicationMaterializationHash != null,
    "History requires sealed publication.",
  );
  validateModelGraph(model);
  assert(
    model.programKey === programId && model.contributions.length === 0,
    "Expected current authoring draft only.",
  );
  const program = db.findRecordById("paideuo_programs", programId);
  assert(
    program.getString("owner") === owner &&
      ["active", "draft"].includes(program.getString("status")),
    "Program owner or status does not permit a draft.",
  );
  const scoped = (collection) =>
    db.findRecordsByFilter(collection, "program = {:program}", "", 0, 0, { program: programId });
  for (const kind of [
    "cycles",
    "cycle_instances",
    "relative_days",
    "tracks",
    "contributions",
    "revisions",
    "compositions",
    "schedule_anchors",
    "composition_bindings",
    "availability",
    "execution_staging",
    "execution_reservations",
    "published_executions",
    "execution_results",
    "legacy_occurrence_evidence",
    "legacy_execution_identities",
    "legacy_history",
  ]) {
    assert(
      scoped("paideuo_v2_" + kind).length === 0,
      "Existing V2 state prevents rehearsal: " + kind,
    );
  }
  const schedules = scoped("paideuo_program_schedules");
  assert(schedules.length === 1, "Exactly one original V1 schedule is required.");
  const dated = db.findRecordsByFilter(
    "paideuo_scheduled_sessions",
    "schedule = {:schedule}",
    "",
    0,
    0,
    { schedule: schedules[0].id },
  );
  const ids = new Set(dated.map((r) => r.id));
  assert(
    occurrences.length === ids.size &&
      new Set(occurrences.map((o) => o.mapping.sourceId)).size === ids.size,
    "Dated identity set mismatch.",
  );
  for (const o of occurrences) {
    assert(
      ids.has(o.mapping.sourceId) &&
        o.mapping.executionId === o.mapping.sourceId &&
        o.source.id === o.mapping.sourceId &&
        o.source.sourceHash === o.mapping.sourceHash,
      "Invalid legacy occurrence evidence.",
    );
    assert(
      !db.findRecordsByFilter("paideuo_v2_execution_reservations", "id = {:id}", "", 1, 0, {
        id: o.mapping.sourceId,
      }).length,
      "Legacy identifier already reserved.",
    );
  }
  const claims = payload.identityClaims;
  if (claims != null) {
    assert(
      Array.isArray(claims) &&
        claims.length === ids.size &&
        new Set(claims.map((c) => c.id)).size === ids.size,
      "Legacy identity claim set mismatch.",
    );
    const byId = new Map(occurrences.map((o) => [o.mapping.sourceId, o.mapping]));
    for (const claim of claims) {
      const m = byId.get(claim.id);
      assert(
        m &&
          claim.sourceHash === m.sourceHash &&
          claim.disposition === (m.deleted ? "deleted" : m.state) &&
          claim.plannedLocalDate === m.plannedLocalDate &&
          Array.isArray(claim.links),
        "Legacy identity claim mapping mismatch.",
      );
      assert(
        !db.findRecordsByFilter("paideuo_v2_legacy_execution_identities", "id = {:id}", "", 1, 0, {
          id: claim.id,
        }).length,
        "Legacy execution identity already claimed.",
      );
    }
  }
  const operationId = "pmv2-rehearsal-" + ledgerHash;
  const result = createDraft(
    db,
    programId,
    owner,
    model,
    operationId,
    $security.sha256(serialize({ model, operationId })),
  );
  const [receipt] = scoped("paideuo_v2_revisions");
  receipt.set("after_state", { result, sourceModel: model });
  db.save(receipt);
  const collection = db.findCollectionByNameOrId(table);
  for (const o of occurrences) {
    const archived = new Record(collection, {
      owner,
      program: programId,
      legacy_session_id: o.mapping.sourceId,
      ledger_hash: ledgerHash,
      payload: o,
    });
    db.save(archived);
    if (claims != null) {
      const claim = claims.find((c) => c.id === o.mapping.sourceId);
      db.save(
        new Record(db.findCollectionByNameOrId("paideuo_v2_legacy_execution_identities"), {
          id: claim.id,
          owner,
          program: programId,
          legacy_session: claim.id,
          archive: archived.id,
          ledger_hash: ledgerHash,
          source_hash: claim.sourceHash,
          disposition: claim.disposition,
          payload: claim,
        }),
      );
    }
  }
  if (payload.publicationPlan) {
    const records = preparationRecords(
      payload,
      {
        start_date: schedules[0].getString("start_date"),
        timezone: schedules[0].getString("timezone"),
      },
      program.getString("status"),
      (value) => $security.sha256(serialize(value)),
    );
    for (const [kind, fields] of [
      ["schedule_anchors", records.anchor],
      ["composition_bindings", records.bindings],
      ["revisions", records.receipt],
    ])
      db.save(new Record(db.findCollectionByNameOrId("paideuo_v2_" + kind), fields));
  }
  if (payload.materializationPreparationHash != null) {
    const records = materializationRecords(
      payload,
      {
        start_date: schedules[0].getString("start_date"),
        timezone: schedules[0].getString("timezone"),
      },
      program.getString("status"),
      (value) => $security.sha256(serialize(value)),
    );
    const stages = "paideuo_v2_execution_staging",
      reservations = "paideuo_v2_execution_reservations";
    const staged = db.findCollectionByNameOrId(stages),
      reserved = db.findCollectionByNameOrId(reservations);
    // Global collision checks, including other programs. Only the exact
    // matched claim can be intentionally reused as a reservation identity.
    for (const fields of records.stages) {
      assert(
        !db.findRecordsByFilter(stages, "id = {:id}", "", 1, 0, { id: fields.id }).length &&
          !db.findRecordsByFilter(
            "paideuo_v2_legacy_execution_identities",
            "id = {:id}",
            "",
            1,
            0,
            { id: fields.id },
          ).length,
        "Legacy staging identity already occupied.",
      );
      db.save(new Record(staged, fields));
    }
    for (const fields of records.reservations) {
      const claim = db.findRecordById("paideuo_v2_legacy_execution_identities", fields.id);
      assert(
        claim.getString("owner") === owner &&
          claim.getString("program") === programId &&
          claim.getString("legacy_session") === fields.id &&
          claim.getString("disposition") === "planned" &&
          !db.findRecordsByFilter(reservations, "id = {:id} || execution_key = {:key}", "", 1, 0, {
            id: fields.id,
            key: fields.execution_key,
          }).length,
        "Legacy reservation identity already occupied or invalid.",
      );
      db.save(new Record(reserved, fields));
    }
    db.save(new Record(db.findCollectionByNameOrId("paideuo_v2_revisions"), records.receipt));
  }
  if (payload.publicationMaterializationHash != null) {
    const records = publicationRecords(
      payload,
      {
        start_date: schedules[0].getString("start_date"),
        timezone: schedules[0].getString("timezone"),
      },
      program.getString("status"),
      (value) => $security.sha256(serialize(value)),
    );
    const tableName = "paideuo_v2_published_executions",
      collection = db.findCollectionByNameOrId(tableName);
    for (const fields of records.publications) {
      assert(
        !db.findRecordsByFilter(tableName, "id = {:id} || execution_key = {:key}", "", 1, 0, {
          id: fields.id,
          key: fields.execution_key,
        }).length,
        "Migration publication identity already occupied.",
      );
      db.save(new Record(collection, fields));
    }
    db.save(new Record(db.findCollectionByNameOrId("paideuo_v2_revisions"), records.receipt));
    const observed = inventory(db, programId, owner);
    const expected = records.publications
      .map((r) => r.snapshot)
      .sort(
        (a, b) =>
          a.plannedLocalDate.localeCompare(b.plannedLocalDate) ||
          a.logicalKey.localeCompare(b.logicalKey),
      );
    assert(
      serialize(observed.items) === serialize(expected) &&
        observed.executionEnabled === false &&
        observed.completionEnabled === false &&
        observed.offlineSyncAuthority === "unverified",
      "Read-only migration publication inventory mismatch.",
    );
    if (payload.historyPublicationHash != null) {
      const integrated = historyRecords(payload, records, (value) =>
        $security.sha256(serialize(value)),
      );
      const historyTable = "paideuo_v2_legacy_history";
      for (const fields of integrated.records) {
        const claim = db.findRecordById("paideuo_v2_legacy_execution_identities", fields.claim);
        assert(
          claim.getString("owner") === owner &&
            claim.getString("program") === programId &&
            claim.getString("legacy_session") === fields.id &&
            !db.findRecordsByFilter(historyTable, "id = {:id}", "", 1, 0, { id: fields.id }).length,
          "Invalid or occupied history claim.",
        );
        db.save(new Record(db.findCollectionByNameOrId(historyTable), fields));
      }
    }
  }
  return result;
};
module.exports = { applyDisposableDraft };
