/* oxlint-disable import/no-commonjs */
const { serialize } = require(__hooks + "/program-model-v2-domain.cjs");
const { assessRevision } = require(__hooks + "/program-model-v2-revision-api.cjs");
const rows = (db, table, filter, params, sort = "id") =>
  db.findRecordsByFilter(table, filter, sort, 0, 0, params);
const confirmDraft = (event, todayOverride) => {
  const owner = event.auth.id,
    programId = event.request.pathValue("programId");
  const input = event.requestInfo().body;
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some(
      (k) => !["operationId", "command", "expectedRevision", "previewHash", "undoOf"].includes(k),
    ) ||
    typeof input.operationId !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(input.operationId) ||
    typeof input.expectedRevision !== "string" ||
    !/^[a-f0-9]{64}$/.test(input.expectedRevision) ||
    typeof input.previewHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(input.previewHash) ||
    !input.command ||
    typeof input.command !== "object" ||
    Array.isArray(input.command) ||
    !["move", "postpone"].includes(input.command.kind) ||
    (input.undoOf !== undefined &&
      (typeof input.undoOf !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(input.undoOf) ||
        input.command.kind !== "move"))
  )
    throw new BadRequestError("Invalid draft confirmation request.");
  const hash = $security.sha256(serialize(input));
  let result,
    replayed = false;
  event.app.runInTransaction((tx) => {
    const [program] = rows(tx, "paideuo_programs", "id = {:programId} && owner = {:owner}", {
      programId,
      owner,
    });
    if (!program) throw new NotFoundError("Program not found.");
    const revisions = rows(
      tx,
      "paideuo_v2_revisions",
      "program = {:programId} && owner = {:owner}",
      { programId, owner },
      "created,id",
    );
    const prior = revisions.find((r) => r.getString("operation_id") === input.operationId);
    if (prior) {
      if (prior.getString("request_hash") !== hash || prior.getString("kind") !== "reschedule")
        throw new ApiError(409, "Operation ID reused with different content.");
      const saved = JSON.parse(prior.getString("after_state") || "null");
      if (!saved?.result || !Array.isArray(saved.changes))
        throw new ApiError(409, "Stored revision receipt is incomplete.");
      result = saved.result;
      replayed = true;
      return;
    }
    // A source row can remain draft after sealing. Never mutate it via the
    // legacy draft endpoint; identical historical receipt replay above is safe.
    require(__hooks + "/program-model-v2-revision-publication.cjs").assertDraftOnly(tx, programId);
    require("./program-model-v2-draft-authoring.cjs").assertCompatibility(tx, programId);
    if (input.undoOf) {
      // Compensation is only supported for the most recent draft placement
      // revision of this contribution. A newer move must not be overwritten
      // by undoing an older receipt, even when its date happens to match.
      const targetIndex = revisions.findIndex((r) => r.getString("operation_id") === input.undoOf);
      if (targetIndex < 0) throw new ApiError(409, "Undo target receipt not found.");
      const target = revisions[targetIndex];
      if (target.getString("kind") !== "reschedule")
        throw new ApiError(409, "Only a confirmed draft move can be undone.");
      const targetBefore = JSON.parse(target.getString("before_state") || "null");
      const targetAfter = JSON.parse(target.getString("after_state") || "null");
      if (
        targetBefore?.state !== "draft" ||
        targetAfter?.after?.state !== "draft" ||
        targetBefore.identity !== input.command.contributionIdentity ||
        targetAfter.after.identity !== input.command.contributionIdentity ||
        targetBefore.recordId !== targetAfter.after.recordId ||
        targetBefore.plannedLocalDate !== input.command.toLocalDate
      )
        throw new ApiError(409, "Undo request does not reverse the target draft revision.");
      for (const later of revisions.slice(targetIndex + 1)) {
        if (later.getString("kind") !== "reschedule") continue;
        const state = JSON.parse(later.getString("after_state") || "null");
        if (!Array.isArray(state?.changes))
          throw new ApiError(409, "Revision history needs reconciliation.");
        if (state.changes.some((c) => c.identity === targetBefore.identity))
          throw new ApiError(409, "A later revision supersedes this undo target.");
      }
    }
    if (!["draft", "active"].includes(program.getString("status")))
      throw new ApiError(409, "Program is not editable.");
    const request = {
      ...event,
      app: tx,
      requestInfo: () => ({
        body: {
          command: input.command,
          expectedRevision: input.expectedRevision,
        },
      }),
    };
    const preview = assessRevision(request, todayOverride);
    if (
      !preview.ready ||
      preview.previewHash !== input.previewHash ||
      preview.changes?.length !== 1
    )
      throw new ApiError(409, "Preview stale, conflicted or no longer eligible.");
    const change = preview.changes[0];
    if (input.undoOf) {
      const source = revisions.find((r) => r.getString("operation_id") === input.undoOf);
      const state = JSON.parse(source.getString("after_state") || "null");
      if (change.before.plannedLocalDate !== state?.after?.plannedLocalDate)
        throw new ApiError(409, "Undo target is no longer the current placement.");
    }
    if (
      change.identity !== input.command.contributionIdentity ||
      change.before.state !== "draft" ||
      change.after.state !== "draft" ||
      !["move", "postpone"].includes(change.kind) ||
      !change.after.plannedLocalDate
    )
      throw new ApiError(409, "Only unhosted draft moves and postponements are supported.");
    // Explicit composition decisions cannot be silently invalidated by a
    // contribution-scoped move. A later audited composition preview must
    // reconcile the host and all attached members first.
    const [bindingRecord] = rows(
      tx,
      "paideuo_v2_composition_bindings",
      "program = {:programId} && owner = {:owner}",
      { programId, owner },
    );
    if (bindingRecord) {
      const declared = JSON.parse(bindingRecord.getString("bindings") || "[]");
      if (
        declared.some(
          (b) => b.contributionIdentity === change.identity || b.hostIdentity === change.identity,
        )
      )
        throw new ApiError(409, "Explicit composition binding requires a host impact review.");
    }
    const tracks = rows(tx, "paideuo_v2_tracks", "program = {:programId} && owner = {:owner}", {
      programId,
      owner,
    });
    const track = tracks.find((r) => r.getString("track_key") === change.trackKey);
    if (!track) throw new ApiError(409, "Draft track is unavailable.");
    const contributions = rows(
      tx,
      "paideuo_v2_contributions",
      "program = {:programId} && owner = {:owner}",
      { programId, owner },
    );
    const row = contributions.find(
      (r) =>
        r.getString("track") === track.id &&
        change.identity ===
          change.trackKey +
            ":" +
            r.getString("source_rule_key") +
            ":" +
            r.getInt("recurrence_ordinal"),
    );
    if (
      !row ||
      row.getString("state") !== "draft" ||
      (row.getString("planned_local_date") &&
        row.getString("planned_local_date") !== change.before.plannedLocalDate)
    )
      throw new ApiError(409, "Draft contribution changed.");
    const [anchor] = rows(
      tx,
      "paideuo_v2_schedule_anchors",
      "program = {:programId} && owner = {:owner}",
      { programId, owner },
    );
    if (!anchor || row.getString("schedule_timezone") !== anchor.getString("timezone"))
      throw new ApiError(409, "Contribution timezone is not anchored.");
    if (
      rows(tx, "paideuo_v2_composition_members", "contribution = {:id} && owner = {:owner}", {
        id: row.id,
        owner,
      }).length
    )
      throw new ApiError(409, "Composed contributions cannot be confirmed.");
    const original = row.getString("original_local_date") || change.before.plannedLocalDate;
    const before = {
      recordId: row.id,
      identity: change.identity,
      originalLocalDate: original,
      plannedLocalDate: change.before.plannedLocalDate,
      state: "draft",
      prescriptionVersion: row.getInt("prescription_version"),
      prescriptionSnapshot: row.get("prescription_snapshot"),
    };
    const after = { ...before, plannedLocalDate: change.after.plannedLocalDate };
    if (!row.getString("original_local_date")) row.set("original_local_date", original);
    row.set("planned_local_date", after.plannedLocalDate);
    tx.save(row);
    result = {
      status: "committed",
      operationId: input.operationId,
      contributionIdentity: change.identity,
      plannedLocalDate: after.plannedLocalDate,
      originalLocalDate: original,
      kind: change.kind,
      previewHash: input.previewHash,
      ...(input.undoOf ? { undoOf: input.undoOf } : {}),
    };
    tx.save(
      new Record(tx.findCollectionByNameOrId("paideuo_v2_revisions"), {
        owner,
        program: programId,
        operation_id: input.operationId,
        request_hash: hash,
        kind: "reschedule",
        reason: input.command.reason ?? "",
        before_state: before,
        after_state: {
          changes: [change],
          result,
          baseRevision: preview.baseRevision,
          previewHash: input.previewHash,
          after,
          ...(input.undoOf ? { undoOf: input.undoOf } : {}),
        },
        affected_ids: [row.id],
      }),
    );
  });
  return event.json(replayed ? 200 : 201, { ...result, replayed });
};
module.exports = { confirmDraft };

