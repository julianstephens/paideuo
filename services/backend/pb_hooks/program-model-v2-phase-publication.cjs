/* oxlint-disable import/no-commonjs */
// First publication of a saved, fixed-day phased program.
// All persistence shares the ordinary stage/reservation/seal writers in one
// transaction. The user's fixed civil-day assignment is the placement decision;
// no availability, intra-day time, exercise targets or host merges are invented.
const { serialize } = require("./program-model-v2-domain.cjs");
const { projectSchedule } = require("./program-model-v2-projection.cjs");
const { publicationPreflight } = require("./program-model-v2-publication-preflight.cjs");
const { validProjection } = require("./program-model-v2-consumer-contract.cjs");
const {
  referenceProblem,
  toPrescription,
  sessionPrescriptionDetails,
} = require("./program-model-v2-phase-components.cjs");
const hash = (x) => $security.sha256(serialize(x));
const same = (a, b) => serialize(a) === serialize(b);
const rows = (db, table, programId) =>
  db.findRecordsByFilter(table, "program = {:programId}", "id", 0, 0, { programId });
const fail = (message) => {
  throw new ApiError(409, message || "Phase publication requires reconciliation or a new review.");
};
const own = (db, programId, owner) => {
  const programs = db.findRecordsByFilter(
    "paideuo_programs",
    "id = {:programId} && owner = {:owner}",
    "id",
    0,
    0,
    { programId, owner },
  );
  if (programs.length !== 1) throw new NotFoundError("Program not found.");
  return programs[0];
};
const blockedTables = [
  "paideuo_program_schedules",
  "paideuo_blocks",
  "paideuo_v2_cutover_authority",
  "paideuo_v2_native_authority",
  "paideuo_v2_activation_receipts",
  "paideuo_v2_publication_selections",
  "paideuo_v2_legacy_execution_identities",
  "paideuo_v2_legacy_history",
  "paideuo_v2_execution_results",
  "paideuo_v2_execution_staging",
  "paideuo_v2_execution_reservations",
  "paideuo_v2_published_executions",
  "paideuo_v2_schedule_anchors",
  "paideuo_v2_availability",
  "paideuo_v2_composition_bindings",
  "paideuo_v2_contributions",
  "paideuo_v2_compositions",
];
const checkFresh = (db, programId, owner) => {
  if (
    own(db, programId, owner).getString("status") !== "draft" ||
    blockedTables.some((t) => rows(db, t, programId).length)
  )
    fail();
  for (const table of [
    "paideuo_v2_cycles",
    "paideuo_v2_cycle_instances",
    "paideuo_v2_relative_days",
    "paideuo_v2_tracks",
    "paideuo_v2_revisions",
  ]) {
    if (rows(db, table, programId).some((r) => r.getString("owner") !== owner)) fail();
  }
};
const prescription = (w) => ({
  title: w.title,
  sessionType: w.sessionType ?? "other",
  ...(w.trainingPeriod !== undefined ? { trainingPeriod: w.trainingPeriod } : {}),
  description: w.description ?? "",
  notes: w.notes,
  ...sessionPrescriptionDetails(w),
  optional: w.priority === "optional",
  components: (w.components ?? []).map(toPrescription),
});
const evaluate = ({ state, model }, db, owner) => {
  const blockers = [],
    block = (code, message) => blockers.push({ code, message });
  if (!state.phases.length) block("no_phases", "Add a training phase before publication.");
  const sessions = new Map();
  let unassigned = 0,
    missingComponents = 0,
    expectedAssignments = 0;
  for (const p of state.phases) {
    const pattern = state.patterns[p.key] ?? { days: [], tracks: [] };
    const assigned = new Set(pattern.tracks.flatMap((t) => t.workoutKeys));
    for (const t of pattern.tracks)
      for (const key of t.workoutKeys)
        expectedAssignments +=
          t.repeatAssignments?.find((a) => a.workoutKey === key)?.ordinals.length ?? p.repeatCount;
    for (const d of pattern.days)
      for (const w of d.workouts) {
        sessions.set(w.key, w);
        if (!assigned.has(w.key)) unassigned++;
        if (!w.components?.length) missingComponents++;
      }
  }
  if (!sessions.size) block("no_assignments", "Assign at least one session to a training track.");
  if (unassigned) block("unassigned_sessions", "Assign all planned sessions to training tracks.");
  if (missingComponents)
    block(
      "missing_components",
      missingComponents +
        " session" +
        (missingComponents === 1 ? " needs" : "s need") +
        " at least one component before publication.",
    );
  const referenceError = referenceProblem(db, owner, Object.values(state.patterns));
  if (referenceError) block("invalid_exercise_reference", referenceError);
  const anchor = {
    startLocalDate: state.startLocalDate,
    endLocalDate: state.endLocalDate,
    timezone: state.timezone,
  };
  const policy = "fixed_day_independent_v1";
  let candidates = [];
  if (!blockers.length) {
    // Compile an execution snapshot from the authored freeform components,
    // without altering the original day rows, track rules or ledger receipts.
    const compiled = {
      ...model,
      tracks: model.tracks.map((t) => ({
        ...t,
        prescriptionRules: t.prescriptionRules.map((r) => {
          const w = sessions.get(r.key);
          if (!w) fail();
          const snapshot = prescription(w);
          if (!validProjection({ prescription: snapshot, completion: null, componentResults: [] }))
            fail("A component does not satisfy the execution prescription contract.");
          return { ...r, snapshot, schedulingPolicy: "fixed" };
        }),
      })),
    };
    const projection = projectSchedule({
      program: { key: state.programId, ...anchor },
      model: compiled,
    });
    // Each matrix session is explicitly independently placed by the author.
    // No time window or equipment allocation is asserted for this fixed-day mode.
    const composition = {
      status: "configured",
      revision: 1,
      ready: !projection.conflicts.length && !projection.unknown.length,
      conflicts: [],
      unknown: [],
      workouts: projection.prescriptionContributions.map((c) => ({
        hostIdentity: c.identity,
        plannedLocalDate: c.plannedLocalDate,
        windowKey: null,
        members: [
          {
            contributionIdentity: c.identity,
            order: 0,
            required: !c.prescriptionSnapshot.optional,
            durationMinutes: c.prescriptionSnapshot.plannedDurationMin,
            equipment: [],
          },
        ],
      })),
    };
    const preflight = publicationPreflight({
      composition,
      projection,
      anchor,
      programStatus: "draft",
    });
    if (!preflight.ready)
      block("scheduler_conflicts", "The scheduler could not validate all fixed-day assignments.");
    else if (!preflight.candidates.length)
      block("no_assignments", "Assign at least one session to a training track.");
    else if (preflight.candidates.length !== expectedAssignments)
      block("assignment_mismatch", "The scheduler did not account for every assigned session.");
    else candidates = preflight.candidates;
  }
  const publicationPreviewHash = hash({
    kind: "phase_publication",
    policy,
    stateHash: state.stateHash,
    anchor,
    candidates,
    blockers,
  });
  return {
    publicationPreviewHash,
    publicationReady: !blockers.length,
    blockers,
    policy,
    anchor,
    candidates,
  };
};
const confirm = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id,
    input = event.requestInfo().body;
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).sort().join(",") !== "expectedPreviewHash,operationId" ||
    !/^phase-publish:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input.operationId ?? "") ||
    !/^[a-f0-9]{64}$/.test(input.expectedPreviewHash ?? "")
  )
    throw new BadRequestError("Confirm a saved publication preview with a stable operation ID.");
  const stageOperation = input.operationId + ":stage",
    reserveOperation = input.operationId + ":reserve";
  const requestHash = hash(input);
  let response;
  event.app.runInTransaction((tx) => {
    own(tx, programId, owner);
    const revisions = rows(tx, "paideuo_v2_revisions", programId);
    const prior = revisions.find((r) => r.getString("operation_id") === input.operationId);
    if (prior) {
      const stage = revisions.find((r) => r.getString("operation_id") === stageOperation);
      const proof = stage && JSON.parse(stage.getString("after_state"))?.phasePublication;
      const result = JSON.parse(prior.getString("after_state"))?.publicationResult;
      if (
        prior.getString("kind") !== "publish" ||
        !proof ||
        proof.requestHash !== requestHash ||
        proof.previewHash !== input.expectedPreviewHash ||
        prior.getString("owner") !== owner ||
        stage.getString("owner") !== owner ||
        !result
      )
        fail();
      const anchors = rows(tx, "paideuo_v2_schedule_anchors", programId);
      if (
        anchors.length !== 1 ||
        anchors[0].id !== proof.anchorId ||
        anchors[0].getString("owner") !== owner ||
        anchors[0].getString("operation_id") !== input.operationId + ":anchor" ||
        anchors[0].getString("request_hash") !==
          hash({ ...proof.anchor, operationId: input.operationId + ":anchor" }) ||
        !same(require("./program-model-v2-anchor.cjs").publicAnchor(anchors[0]), {
          programId,
          ...proof.anchor,
          revision: 1,
        })
      )
        fail();
      const inventory = require("./program-model-v2-published-consumer.cjs").inventory(
        tx,
        programId,
        owner,
      );
      if (inventory.items.length !== result.publishedCount) fail();
      response = { ...result, replayed: true };
      return;
    }
    checkFresh(tx, programId, owner);
    if (
      revisions.some((r) =>
        [stageOperation, reserveOperation, input.operationId + ":anchor"].includes(
          r.getString("operation_id"),
        ),
      )
    )
      fail();
    const draft = require("./program-model-v2-phase-plan.cjs").owned(tx, programId, owner);
    const preview = evaluate(draft, tx, owner);
    if (!preview.publicationReady || preview.publicationPreviewHash !== input.expectedPreviewHash)
      fail("Publication preview is stale or blocked.");
    const { anchor } = preview,
      anchorOperation = input.operationId + ":anchor";
    const anchorRow = new Record(tx.findCollectionByNameOrId("paideuo_v2_schedule_anchors"), {
      owner,
      program: programId,
      start_local_date: anchor.startLocalDate,
      end_local_date: anchor.endLocalDate,
      timezone: anchor.timezone,
      revision: 1,
      operation_id: anchorOperation,
      request_hash: hash({ ...anchor, operationId: anchorOperation }),
    });
    tx.save(anchorRow);
    const stageInput = {
      operationId: stageOperation,
      revisionHash: preview.publicationPreviewHash,
    };
    require("./program-model-v2-publication-stage.cjs").writeStage(
      tx,
      programId,
      owner,
      stageInput,
      { publication: { candidates: preview.candidates } },
      {
        requestHash,
        previewHash: preview.publicationPreviewHash,
        stateHash: draft.state.stateHash,
        policy: preview.policy,
        anchor,
        anchorId: anchorRow.id,
      },
    );
    const reserve = require("./program-model-v2-execution-reservation.cjs");
    const stagingHash = reserve.snapshotHash(reserve.eligible(tx, programId, owner));
    reserve.reserveInTransaction(tx, programId, owner, {
      operationId: reserveOperation,
      expectedStagingHash: stagingHash,
    });
    const publication = require("./program-model-v2-publication-commit.cjs");
    const fingerprint = publication.fingerprint(publication.entries(tx, programId, owner));
    const result = publication.publishInTransaction(tx, programId, owner, {
      operationId: input.operationId,
      expectedFingerprint: fingerprint,
    }).result;
    // Verify the actual immutable publication through the ordinary production
    // authority reader before committing. Selection/activation is separate.
    const { basis } = require("./program-model-v2-native-authority.cjs").inspectInitial(
      tx,
      programId,
      owner,
    );
    if (
      basis.publishedCount !== preview.candidates.length ||
      basis.publicationFingerprint !== fingerprint
    )
      fail();
    response = { ...result, replayed: false };
  });
  return event.json(response.replayed ? 200 : 201, response);
};
module.exports = { evaluate, checkFresh, confirm, prescription };
