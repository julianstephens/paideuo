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
  "paideuo_v2_recorded_workouts",
  "paideuo_v2_download_authority",
  "paideuo_v2_execution_staging",
  "paideuo_v2_execution_reservations",
  "paideuo_v2_published_executions",
  "paideuo_v2_schedule_anchors",
  "paideuo_v2_availability",
  "paideuo_v2_composition_bindings",
  "paideuo_v2_contributions",
  "paideuo_v2_compositions",
];
const checkFresh = (db, programId, owner, allowAnchor = false) => {
  if (
    own(db, programId, owner).getString("status") !== "draft" ||
    blockedTables.some((t) => (!allowAnchor || t !== "paideuo_v2_schedule_anchors") && rows(db, t, programId).length)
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
// One compiler for both compatibility phase drafts and canonical revisions.
const evaluateCanonical = (structure, stateHash, db, owner) => {
  const { model } = structure, { startLocalDate, endLocalDate, timezone } = structure.anchor;
  const anchor = { startLocalDate, endLocalDate, timezone };
  const blockers = [], block = (code, message) => blockers.push({ code, message });
  if (!model.instances.length) block("no_phases", "Add a training cycle before publication.");
  const intentions = model.relativeDays.flatMap((d) => (d.prescriptions ?? []).filter((p) => p.type === "workout"));
  const snapshots = [...model.tracks.flatMap((t) => t.prescriptionRules.map((r) => r.snapshot)),
    ...intentions.filter((p) => !p.binding).map((p) => p.prescription)];
  if (!intentions.length) block("no_assignments", "Assign at least one session to a training track.");
  if (intentions.some((p) => !p.binding)) block("unassigned_sessions", "Assign all planned sessions to training tracks.");
  if (snapshots.some((p) => !p?.components?.length))
    block("missing_components", "Every session needs at least one component before publication.");
  if (snapshots.some((p) => p?.rest === true || p?.sessionType === "rest" ||
      !validProjection({ prescription: p, completion: null, componentResults: [] })))
    block("invalid_prescription", "A prescription does not satisfy the execution contract.");
  const referenceError = referenceProblem(db, owner, [{ days: [{ workouts: snapshots.filter(Boolean) }] }]);
  if (referenceError) block("invalid_exercise_reference", referenceError);
  const policy = "fixed_day_independent_v1";
  let candidates = [];
  if (!blockers.length) {
    const projection = projectSchedule({ program: { key: model.programKey, ...anchor }, model });
    const planning = require("./program-model-v2-athlete-planning.cjs");
    blockers.push(...planning.assess(model, projection));
    const slots = new Map(planning.data(model).placements.map((p) => [planning.assignmentKey(p), p]));
    const bindings = new Map(projection.relativeDayBindings.map((b) => [b.contributionIdentity, b]));
    const placement = (c) => bindings.has(c.identity) ? slots.get(planning.assignmentKey(bindings.get(c.identity))) : undefined;
    const composition = {
      status: "configured", revision: 1,
      ready: !projection.conflicts.length && !projection.unknown.length, conflicts: [], unknown: [],
      workouts: projection.prescriptionContributions.map((c) => ({
        hostIdentity: c.identity, plannedLocalDate: c.plannedLocalDate, windowKey: placement(c)?.windowKey ?? null,
        members: [{ contributionIdentity: c.identity, order: 0,
          required: !c.prescriptionSnapshot.optional, durationMinutes: placement(c)?.durationMinutes ?? c.prescriptionSnapshot.plannedDurationMin, equipment: placement(c)?.equipment ?? [] }],
      })),
    };
    const preflight = publicationPreflight({ composition, projection, anchor, programStatus: "draft" });
    if (!preflight.ready) block("scheduler_conflicts", "The scheduler could not validate all fixed-day assignments.");
    else if (!preflight.candidates.length) block("no_assignments", "Assign at least one session to a training track.");
    else if (new Set(projection.relativeDayBindings.map((b) => b.contributionIdentity)).size !== projection.prescriptionContributions.length ||
        preflight.candidates.length !== projection.prescriptionContributions.length)
      block("assignment_mismatch", "The scheduler did not account for every assigned session.");
    else if (!blockers.length) candidates = preflight.candidates;
  }
  const publicationPreviewHash = hash({ kind: "phase_publication", policy, stateHash, anchor, candidates, blockers });
  return { publicationPreviewHash, publicationReady: !blockers.length, blockers, policy, anchor, candidates };
};
const evaluate = ({ state, model }, db, owner) => evaluateCanonical({
  model: require("./program-model-v2-draft-authoring.cjs").toCanonical(model),
  anchor: { startLocalDate: state.startLocalDate, endLocalDate: state.endLocalDate, timezone: state.timezone },
}, state.stateHash, db, owner);
const currentDraft = (db, programId, owner) => {
  const authoring = require("./program-model-v2-draft-authoring.cjs");
  if (authoring.hasCanonical(db, programId) ||
      !require("./program-model-v2-phase-plan.cjs").hasDetails(db, programId, owner)) {
    const canonical = authoring.selection(db, programId, owner);
    return { canonical, stateHash: canonical.basis.basisHash,
      preview: evaluateCanonical(canonical.structure, canonical.basis.basisHash, db, owner) };
  }
  checkFresh(db, programId, owner);
  const draft = require("./program-model-v2-phase-plan.cjs").owned(db, programId, owner);
  return { draft, stateHash: draft.state.stateHash, preview: evaluate(draft, db, owner) };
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
      if (proof.canonicalDraft)
        require("./program-model-v2-draft-authoring.cjs").published(tx, programId, owner, proof,
          require("./program-model-v2-anchor.cjs").publicAnchor(anchors[0]));
      const inventory = require("./program-model-v2-published-consumer.cjs").inventory(
        tx,
        programId,
        owner,
      );
      if (inventory.items.length !== result.publishedCount) fail();
      response = { ...result, replayed: true };
      return;
    }
    if (
      revisions.some((r) =>
        [stageOperation, reserveOperation, input.operationId + ":anchor"].includes(
          r.getString("operation_id"),
        ),
      )
    )
      fail();
    const { canonical, stateHash, preview } = currentDraft(tx, programId, owner);
    if (!preview.publicationReady || preview.publicationPreviewHash !== input.expectedPreviewHash)
      fail("Publication preview is stale or blocked.");
    const { anchor } = preview,
      anchorOperation = input.operationId + ":anchor";
    // Legacy single-cycle drafts have an initial anchor. Replace its fields
    // only inside this first-publication transaction, binding the original
    // anchor to the canonical genesis proof. No publication existed before.
    const anchorFields = {
      owner,
      program: programId,
      start_local_date: anchor.startLocalDate,
      end_local_date: anchor.endLocalDate,
      timezone: anchor.timezone,
      revision: 1,
      operation_id: anchorOperation,
      request_hash: hash({ ...anchor, operationId: anchorOperation }),
    };
    const existingAnchor = canonical?.originalAnchor && rows(tx, "paideuo_v2_schedule_anchors", programId)[0];
    const anchorRow = existingAnchor || new Record(tx.findCollectionByNameOrId("paideuo_v2_schedule_anchors"), anchorFields);
    if (existingAnchor) for (const [key, value] of Object.entries(anchorFields)) anchorRow.set(key, value);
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
        stateHash,
        ...(canonical ? { canonicalDraft: require("./program-model-v2-draft-authoring.cjs").publicationProof(canonical) } : {}),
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
    if (canonical) {
      const graph = require("./program-model-v2-draft-authoring.cjs").published(tx, programId, owner,
        { stateHash, canonicalDraft: require("./program-model-v2-draft-authoring.cjs").publicationProof(canonical), anchor },
        require("./program-model-v2-anchor.cjs").publicAnchor(anchorRow));
      const inventory = require("./program-model-v2-published-consumer.cjs").inventory(tx, programId, owner);
      require("./program-model-v2-published-workspace.cjs").build(graph.model, graph.anchor, inventory, 1);
    }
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
module.exports = { evaluate, evaluateCanonical, currentDraft, checkFresh, confirm, prescription };

