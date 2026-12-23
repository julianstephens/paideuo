/* oxlint-disable import/no-commonjs */
const { serialize } = require("./program-model-v2-domain.cjs");
const { verifyMigrationPublication } = require("./program-model-v2-legacy-publication-seal.cjs");
const {
  validatePublishedExecution,
} = require("./program-model-v2-published-execution-contract.cjs");

// All published V2 records are historical snapshots, not executable
// sessions. The server must verify each record's sealed contents against
// its reservation and original staged identity before exposing it.
const publishedSnapshot = (row, reservation, stage, digest) => {
  let snapshot;
  try {
    snapshot = JSON.parse(row.getString("snapshot") || "null");
  } catch {
    throw Error("Malformed published execution snapshot");
  }
  validatePublishedExecution(snapshot);
  if (
    row.getString("reservation") !== reservation.id ||
    reservation.getString("staging") !== stage.id ||
    row.getString("program") !== reservation.getString("program") ||
    row.getString("owner") !== reservation.getString("owner") ||
    stage.getString("program") !== row.getString("program") ||
    stage.getString("owner") !== row.getString("owner") ||
    snapshot.programId !== row.getString("program") ||
    snapshot.executionId !== reservation.id ||
    snapshot.stagingId !== stage.id ||
    snapshot.logicalKey !== row.getString("logical_key") ||
    snapshot.logicalKey !== reservation.getString("logical_key") ||
    snapshot.logicalKey !== stage.getString("logical_key") ||
    snapshot.hostIdentity !== stage.getString("host_identity") ||
    snapshot.plannedLocalDate !== stage.getString("planned_local_date") ||
    snapshot.timezone !== stage.getString("timezone") ||
    row.getString("execution_key") !== reservation.getString("execution_key") ||
    row.getInt("revision") !== snapshot.revision ||
    digest(serialize(snapshot)) !== row.getString("snapshot_hash")
  )
    throw Error("Published V2 snapshot identity or checksum mismatch");
  return snapshot;
};
const inventory = (db, programId, owner, selection = null) => {
  const query = (table, filter, params) =>
    db.findRecordsByFilter(table, filter, "id", 0, 0, params);
  const params = { programId, owner };
  if (!query("paideuo_programs", "id = {:programId} && owner = {:owner}", params).length)
    throw new NotFoundError("Program not found.");
  const allPublications = query(
    "paideuo_v2_published_executions",
    "program = {:programId} && owner = {:owner}",
    params,
  );
  const selectedIds = selection?.publicationIds ? new Set(selection.publicationIds) : null;
  const publications = selectedIds
    ? allPublications.filter((row) => selectedIds.has(row.id))
    : allPublications;
  if (selectedIds && selectedIds.size !== publications.length)
    throw new ApiError(409, "Published V2 selection membership requires reconciliation.");
  const reservations = query(
    "paideuo_v2_execution_reservations",
    "program = {:programId} && owner = {:owner}",
    params,
  );
  const stages = query(
    "paideuo_v2_execution_staging",
    "program = {:programId} && owner = {:owner}",
    params,
  );
  const revisions = query(
    "paideuo_v2_revisions",
    "program = {:programId} && owner = {:owner}",
    params,
  );
  const reservationById = new Map(reservations.map((r) => [r.id, r]));
  const stageById = new Map(stages.map((s) => [s.id, s]));
  const unique = new Set(),
    logical = new Set(),
    contributions = new Set();
  const publishReceipts = revisions.filter(
    (r) =>
      r.getString("kind") === "publish" &&
      (!selection?.publicationReceiptId || r.id === selection.publicationReceiptId),
  );
  if (publishReceipts.length > 1 || (!publishReceipts.length && publications.length))
    throw new ApiError(409, "Published V2 history requires reconciliation.");
  if (publishReceipts.length) {
    try {
      const after = JSON.parse(publishReceipts[0].getString("after_state") || "null");
      const migrationStage = revisions.some(
        (r) =>
          r.getString("kind") === "stage" &&
          JSON.parse(r.getString("after_state") || "null")?.migrationMaterialization,
      );
      const migrationOperation =
        publishReceipts[0].getString("operation_id").startsWith("pmv2-seal-") ||
        stages.some((r) => r.getString("operation_id").startsWith("pmv2-materialize-")) ||
        reservations.some((r) => r.getString("operation_id").startsWith("pmv2-materialize-"));
      if (migrationStage || migrationOperation || after?.migrationPublication != null)
        verifyMigrationPublication(
          { stages, reservations, revisions, publications, publishReceipt: publishReceipts[0] },
          (value) => $security.sha256(serialize(value)),
        );
    } catch {
      throw new ApiError(409, "Migration publication requires reconciliation.");
    }
  }
  const items = publications
    .map((row) => {
      const reservation = reservationById.get(row.getString("reservation"));
      const stage = reservation && stageById.get(reservation.getString("staging"));
      if (!reservation || !stage || unique.has(reservation.id))
        throw new ApiError(409, "Published V2 execution mapping requires reconciliation.");
      unique.add(reservation.id);
      const receipt = revisions.find(
        (r) =>
          r.getString("kind") === "publish" &&
          r.getString("operation_id") === row.getString("operation_id"),
      );
      let record;
      try {
        record = JSON.parse(receipt?.getString("after_state") || "null");
      } catch {
        record = null;
      }
      if (
        !record?.publicationResult?.published?.some(
          (p) => p.publicationId === row.id && p.executionId === reservation.id,
        )
      )
        throw new ApiError(409, "Published execution lacks authoritative publication receipt.");
      let snapshot;
      try {
        snapshot = publishedSnapshot(row, reservation, stage, (value) => $security.sha256(value));
      } catch {
        throw new ApiError(409, "Published V2 snapshot requires reconciliation.");
      }
      if (
        logical.has(snapshot.logicalKey) ||
        snapshot.members.some((m) => contributions.has(m.contributionIdentity))
      )
        throw new ApiError(409, "Published V2 logical or contribution identity is duplicated.");
      logical.add(snapshot.logicalKey);
      for (const m of snapshot.members) contributions.add(m.contributionIdentity);
      return snapshot;
    })
    .sort(
      (a, b) =>
        a.plannedLocalDate.localeCompare(b.plannedLocalDate) ||
        a.logicalKey.localeCompare(b.logicalKey),
    );
  // The commit receipt sealed the complete ordered publication set, not just
  // individual row hashes. Missing rows or resealed modified snapshots fail.
  if (publishReceipts.length) {
    let result;
    try {
      result = JSON.parse(publishReceipts[0].getString("after_state") || "null")?.publicationResult;
    } catch {
      result = null;
    }
    const byExecution = new Map(publications.map((r) => [r.getString("reservation"), r]));
    const expected = items
      .map((snapshot) => ({
        reservationId: snapshot.executionId,
        executionKey: byExecution.get(snapshot.executionId).getString("execution_key"),
        snapshot,
      }))
      .sort((a, b) => a.snapshot.logicalKey.localeCompare(b.snapshot.logicalKey));
    if (
      !result ||
      result.programId !== programId ||
      result.publishedCount !== items.length ||
      !items.length ||
      !Array.isArray(result.published) ||
      result.published.length !== items.length ||
      result.publicationFingerprint !== $security.sha256(serialize(expected))
    )
      throw new ApiError(409, "Published V2 collection does not match its original receipt.");
  }
  return {
    schemaVersion: 2,
    kind: "v2_published_execution_collection",
    programId,
    executionEnabled: false,
    completionEnabled: false,
    offlineSyncAuthority: "unverified",
    items,
    seals: publications.map((r) => ({
      executionId: r.getString("reservation"),
      snapshotHash: r.getString("snapshot_hash"),
    })),
  };
};
const read = (event) => {
  let result;
  event.app.runInTransaction((tx) => {
    let selected = null;
    if (typeof tx.findCollectionByNameOrId === "function") {
      try {
        tx.findCollectionByNameOrId("paideuo_v2_native_authority");
        selected = require("./program-model-v2-native-read.cjs").read(
          tx,
          event.request.pathValue("programId"),
          event.auth.id,
        );
      } catch (error) {
        if (!(error?.message || "").includes("not found")) throw error;
      }
    }
    result = selected
      ? selected.plan
      : inventory(tx, event.request.pathValue("programId"), event.auth.id);
  });
  return event.json(200, result);
};
// Discovery exposes only owner-scoped program identities, never executable
// sessions. A program with a publish receipt but missing rows remains visible.
const index = (event) => {
  const owner = event.auth.id;
  let result;
  event.app.runInTransaction((tx) => {
    const query = (table) =>
      tx.findRecordsByFilter(table, "owner = {:owner}", "id", 0, 0, { owner });
    const programs = new Map(query("paideuo_programs").map((r) => [r.id, r]));
    const counts = new Map();
    let unresolvedRecordCount = 0;
    for (const row of query("paideuo_v2_published_executions")) {
      const id = row.getString("program");
      if (!programs.has(id)) {
        unresolvedRecordCount++;
        continue;
      }
      counts.set(id, (counts.get(id) || 0) + 1);
    }
    for (const row of query("paideuo_v2_revisions").filter(
      (r) => r.getString("kind") === "publish",
    )) {
      const id = row.getString("program");
      if (!programs.has(id)) {
        unresolvedRecordCount++;
        continue;
      }
      if (!counts.has(id)) counts.set(id, 0);
    }
    result = {
      schemaVersion: 2,
      kind: "v2_published_program_index",
      ownerId: owner,
      programs: [...counts.entries()]
        .map(([programId, publishedCount]) => ({
          programId,
          name:
            require("./program-model-v2-lifecycle.cjs").metadata(tx, programs.get(programId))
              .name || programId,
          publishedCount,
        }))
        .sort((a, b) => a.name.localeCompare(b.name) || a.programId.localeCompare(b.programId)),
      unresolvedRecordCount,
      executionEnabled: false,
      completionEnabled: false,
      offlineSyncAuthority: "unverified",
    };
  });
  return event.json(200, result);
};
module.exports = { read, index, publishedSnapshot, inventory };
