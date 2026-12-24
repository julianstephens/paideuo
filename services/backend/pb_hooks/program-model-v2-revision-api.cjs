/* oxlint-disable import/no-commonjs */
const { serialize } = require(__hooks + "/program-model-v2-domain.cjs");
const { hydrateV2Graph } = require(__hooks + "/program-model-v2-hydrate.cjs");
const { projectSchedule, addCivilDays } = require(__hooks + "/program-model-v2-projection.cjs");
const { previewRevision } = require(__hooks + "/program-model-v2-revision-preview.cjs");
const { active, publicAnchor } = require(__hooks + "/program-model-v2-anchor.cjs");
const { inspectSessionEvidence } = require(__hooks + "/program-model-v2-execution-evidence.cjs");

const revisionPublication = require(__hooks + "/program-model-v2-revision-publication.cjs");

const rows = (db, table, filter, params) =>
  db.findRecordsByFilter(table, filter, "id", 0, 0, params);
const ownerProgram = (db, programId, owner) => {
  const [p] = rows(db, "paideuo_programs", "id = {:programId} && owner = {:owner}", {
    programId,
    owner,
  });
  if (!p) throw new NotFoundError("Program not found.");
  return p;
};
const evidenceFor = (db, source, programId, owner) => {
  const byTrack = new Map(source.tracks.map((t) => [t.id, t.track_key]));
  const map = new Map();
  for (const item of source.contributions) {
    const track = byTrack.get(item.track);
    if (!track) throw new Error("Contribution has a missing or foreign track.");
    const identity = track + ":" + item.source_rule_key + ":" + item.recurrence_ordinal;
    if (map.has(identity)) throw new Error("Duplicate contribution source identity.");
    map.set(identity, {
      identity,
      recordId: item.id,
      state: item.state,
      originalDate: item.original_local_date,
      plannedDate: item.planned_local_date,
      version: item.prescription_version,
      snapshot: item.prescription_snapshot,
    });
  }
  const memberships = new Map();
  const compositions = new Map(source.compositions.map((c) => [c.id, c]));
  for (const member of source.compositionMembers) {
    if (!compositions.has(member.compositionId))
      throw new Error("Composition member references an unowned composition.");
    if (!memberships.has(member.contributionId)) memberships.set(member.contributionId, []);
    memberships.get(member.contributionId).push(member);
  }
  const result = [],
    hostBindings = [],
    versionRows = [],
    unverified = [],
    executionBarriers = [];
  for (const item of map.values()) {
    const assigned = memberships.get(item.recordId) ?? [];
    const evidence = { identity: item.identity, state: "unverified" };
    const compositionsForItem = assigned.map((m) => compositions.get(m.compositionId));
    if (item.state === "deleted") evidence.state = "deleted";
    else if (item.state === "draft" && assigned.length === 0) evidence.state = "draft";
    else if (
      item.state === "published" &&
      assigned.length === 1 &&
      compositionsForItem[0].state === "published" &&
      compositionsForItem[0].scheduled_session
    ) {
      const composition = compositionsForItem[0];
      const sessionId = composition.scheduled_session;
      const [session] = rows(db, "paideuo_scheduled_sessions", "id = {:id}", { id: sessionId });
      if (session) {
        const [schedule] = rows(db, "paideuo_program_schedules", "id = {:id}", {
          id: session.getString("schedule"),
        });
        if (!schedule || schedule.getString("program") !== programId) {
          unverified.push(item.identity);
          result.push(evidence);
          versionRows.push(["foreign_or_unverifiable_host", item.identity, sessionId]);
          continue;
        }
        const sessionStatus = session.getString("status");
        const deleted = session.getBool("deleted");
        const completions = rows(db, "paideuo_session_completions", "session = {:sessionId}", {
          sessionId,
        });
        evidence.state = deleted
          ? "deleted"
          : completions.length
            ? "completed"
            : ["planned", "completed", "skipped"].includes(sessionStatus)
              ? sessionStatus
              : "unverified";
        const inspection = inspectSessionEvidence({
          db,
          sessionId,
          owner,
        });
        if (inspection.barriers.length) {
          executionBarriers.push({
            contributionIdentity: item.identity,
            sessionId,
            barriers: inspection.barriers,
          });
          if (evidence.state === "planned") evidence.state = "unverified";
        }
        versionRows.push([
          "session",
          session.id,
          session.getString("updated"),
          sessionStatus,
          deleted,
          session.getString("scheduled_date"),
          session.getString("original_date"),
          completions.map((c) => [
            c.id,
            c.getString("updated"),
            c.getString("completed_date"),
            c.getString("aerobic_measurements"),
            c.getString("unavailable_measurements"),
            c.getString("timing"),
            c.getString("notes"),
          ]),
          inspection.fingerprintRows,
        ]);
      }
    }
    if (assigned.length) {
      hostBindings.push({
        contributionIdentity: item.identity,
        compositions: compositionsForItem.map((c) => [
          c.id,
          c.state,
          c.scheduled_session,
          c.revision,
        ]),
      });
    }
    if (evidence.state === "unverified") unverified.push(item.identity);
    result.push(evidence);
    versionRows.push([
      "contribution",
      item.recordId,
      item.identity,
      item.state,
      item.originalDate,
      item.plannedDate,
      item.version,
      item.snapshot,
    ]);
  }
  for (const c of source.compositions) {
    versionRows.push([
      "composition",
      c.id,
      c.state,
      c.revision,
      c.scheduled_session,
      c.host_binding,
    ]);
  }
  for (const m of source.compositionMembers) {
    versionRows.push(["membership", m.id, m.compositionId, m.contributionId, m.position]);
  }
  return { evidence: result, hostBindings, versionRows, unverified, executionBarriers };
};
const protectedDatesFor = (model, anchor) => {
  const dates = [];
  for (const day of model.relativeDays ?? []) {
    if (!day.protectedRest) continue;
    for (const instance of model.instances ?? []) {
      if (instance.cycleKey !== day.cycleKey) continue;
      const date = addCivilDays(
        anchor.startLocalDate,
        instance.startRelativeDay + day.dayIndex - 2,
      );
      if (date >= anchor.startLocalDate && date <= anchor.endLocalDate) dates.push(date);
    }
  }
  return [...new Set(dates)].sort();
};
// todayOverride is an internal test seam. The registered route supplies only
// event, never an untrusted date from an HTTP request body.
const assessRevision = (event, todayOverride, selectedSuccessor = false) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  const program = ownerProgram(event.app, programId, owner);
  const body = event.requestInfo().body ?? {};
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).some((k) => !["command", "expectedRevision"].includes(k))
  )
    throw new BadRequestError("Only a command and expectedRevision are accepted.");
  if (program.getString("status") === "archived" || program.getString("status") === "completed")
    throw new BadRequestError("Program is not editable.");
  if (!revisionPublication.hasSelection(event.app, programId))
    require("./program-model-v2-draft-authoring.cjs").assertCompatibility(event.app, programId);
  const anchorRecord = active(event.app, programId, owner);
  if (!anchorRecord)
    throw new ApiError(409, "Establish a server-owned V2 anchor before previewing revisions.");
  let anchor = publicAnchor(anchorRecord);
  const source = require(__hooks + "/program-model-v2.cjs").snapshot(event.app, programId, owner);
  if (source.revisions.length === 0) throw new ApiError(409, "A versioned V2 draft is required.");
  let model = hydrateV2Graph(source, programId);
  let structural;
  if (revisionPublication.hasSelection(event.app, programId)) {
    const selected = require("./program-model-v2-native-read.cjs").read(event.app, programId, owner);
    if (selected) structural = require("./program-model-v2-selected-publication.cjs").selectedStructure(event.app, programId, owner, selected.selectionId);
  }
  if (structural) {
    model = structural.model;
    anchor = structural.anchor;
  }
  const plan = projectSchedule({ program: { key: programId, ...anchor }, model });
  // A confirmed move overlays the immutable source recurrence. Only ledger
  // entries matching owned persisted draft rows can modify effective placement.
  const amendments = new Map();
  for (const revision of source.revisions) {
    if (revision.kind !== "reschedule") continue;
    const changes = revision.after_state?.changes;
    if (!Array.isArray(changes)) throw new ApiError(409, "Malformed V2 revision ledger.");
    for (const change of changes) {
      if (!change?.identity || !change.after?.plannedLocalDate)
        throw new ApiError(409, "Incomplete V2 revision amendment.");
      amendments.set(change.identity, change.after.plannedLocalDate);
    }
  }
  for (const contribution of plan.prescriptionContributions) {
    const amended = amendments.get(contribution.identity);
    if (!amended) continue;
    const row = source.contributions.find((c) => c.id === contribution.persistedContributionId);
    if (!row || row.state !== "draft" || row.planned_local_date !== amended)
      throw new ApiError(409, "Divergent or published V2 amendment requires reconciliation.");
    contribution.plannedLocalDate = amended;
  }
  if (amendments.size) {
    for (const identity of amendments.keys())
      if (!plan.prescriptionContributions.some((c) => c.identity === identity))
        throw new ApiError(409, "Revision references a missing contribution.");
    plan.unknown = plan.unknown.filter(
      (x) =>
        !(
          x.code === "persisted_placement_differs_from_projection" &&
          amendments.has(x.contributionIdentity)
        ),
    );
    plan.revisionInput = serialize({
      projection: plan.revisionInput,
      confirmedDraftAmendments: [...amendments].sort((a, b) => a[0].localeCompare(b[0])),
    });
  }
  const publication = revisionPublication.inspect(event.app, programId, owner);
  const baseEvidence = evidenceFor(event.app, source, programId, owner);
  if (structural) {
    baseEvidence.evidence = plan.prescriptionContributions.map((c) => ({ identity: c.identity, state: "unverified" }));
    baseEvidence.versionRows.push(["structural_graph", $security.sha256(serialize(structural))]);
  }
  let historical,
    effectivePlan = plan;
  if (selectedSuccessor && publication?.kind === "native_selected") {
    const selection = require("./program-model-v2-native-read.cjs").read(
      event.app,
      programId,
      owner,
    );
    const effective = revisionPublication.effectiveProjection(plan, baseEvidence, selection);
    effectivePlan = effective.projection;
    historical = effective.historical;
  } else historical = revisionPublication.apply(baseEvidence, publication);
  const today =
    todayOverride ?? require(__hooks + "/calendar-sessions.js").calendarTodayIn(anchor.timezone);
  if (!today || !/\d{4}-\d{2}-\d{2}/.test(today))
    throw new ApiError(409, "Schedule timezone cannot be verified.");
  const protectedDates = protectedDatesFor(model, anchor);
  const currentRevision = $security.sha256(
    serialize({
      programId,
      programStatus: program.getString("status"),
      anchor: { ...anchor, updated: anchorRecord.getString("updated") },
      projection: plan.revisionInput,
      revisions: source.revisions.map((r) => [
        r.id,
        r.operation_id,
        r.kind,
        r.request_hash,
        r.after_state,
      ]),
      evidence: historical.versionRows,
      unknownEvidence: historical.unverified,
      today,
    }),
  );
  if (typeof body.expectedRevision !== "string" || !body.expectedRevision) {
    return {
      ready: false,
      commitEnabled: false,
      baseRevision: currentRevision,
      conflicts: [{ code: "expected_revision_required", severity: "hard" }],
      changes: [],
    };
  }
  if (body.expectedRevision !== currentRevision) {
    return {
      ready: false,
      commitEnabled: false,
      baseRevision: currentRevision,
      conflicts: [{ code: "stale_revision", severity: "hard" }],
      changes: [],
    };
  }
  let assessment;
  try {
    assessment = previewRevision({
      projection: effectivePlan,
      command: body.command,
      evidence: historical.evidence,
      expectedRevision: body.expectedRevision,
      currentRevision,
      todayLocalDate: today,
      protectedDates,
      hostBindings: historical.hostBindings,
    });
  } catch (error) {
    throw new BadRequestError(error.message);
  }
  // Never authorize commit from a preview; a follow-on atomic transaction
  // must re-read all evidence and independently verify the exact hash.
  const publishedImpact = revisionPublication.impact(
    publication,
    body.command.contributionIdentity,
  );
  if (publishedImpact) {
    assessment = {
      ...assessment,
      ready: false,
      conflicts: [...assessment.conflicts, ...publishedImpact.conflicts],
    };
  }
  const previewHash = $security.sha256(
    serialize({
      baseRevision: currentRevision,
      actor: owner,
      command: body.command,
      proposal: assessment.receiptInput ?? null,
      ...(publishedImpact ? { publishedImpact } : {}),
    }),
  );
  return {
    ...assessment,
    previewHash,
    commitEnabled: false,
    evidenceStatus: historical.unverified.length ? "incomplete" : "verified",
    executionEvidenceBarriers: historical.executionBarriers,
    offlineSyncStatus: "unverified",
    affectedContributionIds: assessment.changes.map((c) => c.identity),
    actorId: owner,
    ...(publishedImpact ? { publicationImpact: publishedImpact } : {}),
  };
};
const readOnlyPreview = (event, todayOverride) => {
  let result;
  event.app.runInTransaction((tx) => {
    result = assessRevision(
      { app: tx, auth: event.auth, request: event.request, requestInfo: () => event.requestInfo() },
      todayOverride,
    );
  });
  return event.json(200, result);
};
module.exports = { readOnlyPreview, assessRevision, evidenceFor, protectedDatesFor };

