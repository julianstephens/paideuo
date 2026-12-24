/* oxlint-disable import/no-commonjs */
// Unpublished authority is a hash-linked chain over an audited native genesis.
// The original rows and receipts are evidence, not a second editable graph.
// A commit selects a draft graph only; initial publication remains explicit.
const { serialize } = require("./program-model-v2-domain.cjs");
const { projectSchedule, addCivilDays } = require("./program-model-v2-projection.cjs");
const { validProjection } = require("./program-model-v2-consumer-contract.cjs");
const hash = (value) => $security.sha256(serialize(value));
const same = (a, b) => serialize(a) === serialize(b);
const copy = (value) => JSON.parse(serialize(value));
const fail = (message) => { throw new ApiError(409, message || "Canonical draft requires reconciliation."); };
const bad = (message) => { throw new BadRequestError(message); };
const rows = (db, table, programId) => db.findRecordsByFilter(table, "program = {:programId}", "id", 0, 0, { programId });
const receiptKind = "native_canonical_draft";
const isReceipt = (r) => r.after_state?.kind === receiptKind;
const hasCanonical = (db, programId) => rows(db, "paideuo_v2_revisions", programId).some((r) =>
  JSON.parse(r.getString("after_state") || "null")?.kind === receiptKind);
const assertCompatibility = (db, programId) => {
  if (hasCanonical(db, programId))
    fail("This draft uses canonical structural authoring. Edit its current graph through structural revisions.");
};
const snapshot = (db, programId, owner) => {
  for (const table of ["cycles", "cycle_instances", "relative_days", "tracks", "contributions", "revisions", "schedule_anchors"])
    if (rows(db, "paideuo_v2_" + table, programId).some((r) => r.getString("owner") !== owner)) fail();
  return require("./program-model-v2.cjs").snapshot(db, programId, owner);
};
const toCanonical = (model) => {
  const prescription = require("./program-model-v2-phase-publication.cjs").prescription;
  const workouts = new Map(model.relativeDays.flatMap((d) =>
    d.prescriptions.filter((p) => p.type === "workout").map((p) => [d.cycleKey + ":" + p.key, p])));
  return copy({ ...model,
    relativeDays: model.relativeDays.map((d) => ({ ...d, prescriptions: d.prescriptions.map((p) =>
      p.type !== "workout" ? p : { key: p.key, type: p.type, ...(p.binding ?
        { binding: p.binding } : { prescription: prescription(p) }) }) })),
    tracks: model.tracks.map((t) => ({ ...t, prescriptionRules: t.prescriptionRules.map((r) => {
      const w = workouts.get(t.scopeCycleKey + ":" + r.key);
      if (!w) fail();
      return { ...r, snapshot: prescription(w), schedulingPolicy: "fixed" };
    }) })),
  });
};
// Date-specific omit exceptions in the old phase/track ledger were derived
// from repeat selection. Recompute them from the canonical rules and anchor,
// rather than carrying stale omission dates after reorder/resize/start edits.
const normalizeIntentions = (model, anchor) => {
  const valid = (p) => p && p.sessionType !== "rest" && p.rest !== true &&
    validProjection({ prescription: p, completion: null, componentResults: [] });
  for (const d of model.relativeDays)
    for (const p of d.prescriptions ?? [])
      if (p.type === "workout" && !p.binding && !valid(p.prescription))
        bad("An unassigned workout must retain a valid draft prescription.");
  for (const t of model.tracks) {
    if ((t.range?.mode ?? "inherit") !== "inherit" || t.recurrence?.kind !== "each_cycle_instance" ||
        (t.exceptions ?? []).some((e) => e.kind !== "omit"))
      bad("Canonical draft tracks require inherited fixed-day recurrence.");
    t.prescriptionRules = t.prescriptionRules ?? [];
    if (t.prescriptionRules.some((r) => !valid(r.snapshot)))
      bad("Track rules require valid draft prescriptions.");
    const instances = model.instances.filter((i) => i.cycleKey === t.scopeCycleKey);
    const ordinals = new Set(instances.map((i) => i.ordinal));
    if (t.prescriptionRules.some((r) => r.when?.ordinals?.some((n) => !ordinals.has(n))))
      bad("Repeat selection must reference an existing microcycle ordinal.");
    t.exceptions = instances.flatMap((i) => t.recurrence.dayIndices.filter((day) =>
      !t.prescriptionRules.some((r) => r.when?.dayIndex === day &&
        (!r.when.ordinals || r.when.ordinals.includes(i.ordinal))))
      .map((day) => ({ kind: "omit", date: addCivilDays(anchor.startLocalDate, i.startRelativeDay + day - 2) })))
      .sort((a, b) => a.date.localeCompare(b.date));
  }
};
const assertReferences = (db, owner, model) => {
  const workouts = [...model.tracks.flatMap((t) => (t.prescriptionRules ?? []).map((r) => r.snapshot)),
    ...model.relativeDays.flatMap((d) => (d.prescriptions ?? []).filter((p) => p.type === "workout" && !p.binding).map((p) => p.prescription))];
  require("./program-model-v2-phase-components.cjs").assertReferences(db, owner, [{ days: [{ workouts }] }]);
};
const genesis = (source, programId, originalAnchor) => {
  const revisions = source.revisions.filter((r) => ["structure_edit", "prescription_edit"].includes(r.kind) && !isReceipt(r));
  const base = { ...source, revisions };
  if (source.contributions.length || source.compositions.length || source.compositionMembers.length) fail();
  let model, anchor, origin;
  if (revisions.some((r) => r.operation_id.startsWith("phase-details:"))) {
    const a = require("./program-model-v2-phase-plan.cjs").audit(base, programId);
    if (originalAnchor) fail();
    model = toCanonical(a.model);
    anchor = { programId, startLocalDate: a.state.startLocalDate, endLocalDate: a.state.endLocalDate,
      timezone: a.state.timezone, revision: 1 };
    origin = "phase";
  } else {
    const hierarchy = require("./program-model-v2-cycle-structure.cjs");
    const initial = revisions.filter(hierarchy.nativeInitial);
    if (initial.length !== 1 || !originalAnchor || originalAnchor.revision !== 1 ||
        originalAnchor.programId !== programId) fail("Use an owned native draft for structural editing.");
    if (revisions.some((r) => ["native_relative_days", "native_day_workouts", "native_cycle_tracks"].includes(r.after_state?.kind)) ||
        revisions.some(require("./program-model-v2-relative-day-authoring.cjs").nativeDayReceipt))
      require("./program-model-v2-relative-day-authoring.cjs").auditDays(base, programId, originalAnchor);
    else if (revisions.length === 2) require("./program-model-v2-cycle-structure.cjs").auditStructure(base, programId);
    else if (revisions.length === 1 && hierarchy.eligible(base))
      hierarchy.assertInitial(hierarchy.structure(base), initial[0], originalAnchor);
    else fail();
    if (revisions.length === 2 && !same(revisions.find((r) => r.after_state?.kind === "native_cycle_hierarchy")?.before_state?.anchor, originalAnchor) &&
        !revisions.some(require("./program-model-v2-relative-day-authoring.cjs").nativeDayReceipt)) fail();
    model = toCanonical({ ...require("./program-model-v2-hydrate.cjs").hydrateV2Graph(base, programId), timezone: originalAnchor.timezone });
    anchor = originalAnchor;
    origin = "single_cycle";
  }
  // The old receipt fingerprints are part of the genesis basis. A legacy edit
  // between save and confirm will invalidate the structural proposal.
  const structure = { model, anchor };
  return { structure, basis: hash({ origin, structure, receipts: revisions.map((r) =>
    [r.id, r.operation_id, r.request_hash]).sort((a, b) => a[0].localeCompare(b[0])) }), origin };
};
const proposal = (structure, draft) => require("./program-model-v2-structural-revision.cjs").normalize(draft.model, structure, draft.effectiveLocalDate);
const proofFor = (basis, structure, revision, input, draftHash) =>
  hash({ kind: receiptKind, basis, structure, revision, input, draftHash });
const replay = (db, programId, owner, source, originalAnchor) => {
  const base = genesis(source, programId, originalAnchor);
  let { structure, basis } = base;
  let draftRevision = 0;
  const receipts = source.revisions.filter(isReceipt).sort((a, b) => a.before_state?.revision - b.before_state?.revision);
  for (const r of receipts) {
    const { input, draftHash, result } = r.after_state;
    if (!input || !result || !same(r.before_state, { basis, revision: draftRevision }) ||
        r.kind !== "structure_edit" || r.operation_id !== input.operationId ||
        r.request_hash !== hash(input) || !same(r.affected_ids, [input.draftId])) fail();
    const saved = require("./program-model-v2-structural-revision.cjs").readDraft(db, programId, owner, input.draftId).draft;
    if (hash(saved) !== draftHash || saved.expectedPublicationVersion !== 0 || saved.expectedAuthorityBasis !== basis) fail();
    const next = proposal(structure, saved);
    require("./program-model-v2-athlete-planning.cjs").assertReferences(db, owner, next.model);
    const preview = previewProof(basis, draftRevision, saved, next);
    if (input.previewHash !== preview || input.previewId !== "structure-preview:" + preview) fail();
    basis = proofFor(basis, next, ++draftRevision, input, draftHash);
    if (!same(result, { draftId: input.draftId, publicationVersion: 0, draftRevision, authorityBasis: basis, anchor: next.anchor })) fail();
    structure = next;
  }
  return { authorityVersion: 0, basis: { basisHash: basis }, structure, draftRevision, origin: base.origin,
    originalAnchor, receipts };
};
const originalAnchor = (db, programId) => {
  const anchors = rows(db, "paideuo_v2_schedule_anchors", programId);
  if (anchors.length > 1) fail();
  return anchors.length ? require("./program-model-v2-anchor.cjs").publicAnchor(anchors[0]) : null;
};
const selection = (db, programId, owner) => {
  require("./program-model-v2-phase-publication.cjs").checkFresh(db, programId, owner, true);
  const source = snapshot(db, programId, owner);
  if (source.revisions.some((r) => !["structure_edit", "prescription_edit"].includes(r.kind))) fail();
  return replay(db, programId, owner, source, originalAnchor(db, programId));
};
const previewProof = (basis, revision, draft, structure) => hash({ kind: receiptKind, basis, revision, draft, structure });
const inspect = (db, programId, owner, current, draft) => {
  if (draft.expectedPublicationVersion !== 0 || draft.expectedAuthorityBasis !== current.basis.basisHash)
    fail("The unpublished authoring graph changed; start a fresh structural draft.");
  const structure = proposal(current.structure, draft);
  require("./program-model-v2-athlete-planning.cjs").assertReferences(db, owner, structure.model);
  if (same(structure.model, proposal(current.structure, { model: current.structure.model, effectiveLocalDate: current.structure.anchor.startLocalDate }).model) &&
      structure.anchor.startLocalDate === current.structure.anchor.startLocalDate) bad("Make a structural change first.");
  const previewHash = previewProof(current.basis.basisHash, current.draftRevision, draft, structure);
  const publication = require("./program-model-v2-phase-publication.cjs").evaluateCanonical(structure, previewHash, db, owner);
  return { ready: true, commitEnabled: true, requiresExplicitConfirmation: true, publicationVersion: 0,
    proposedPublicationVersion: 0, draftRevision: current.draftRevision, previewId: "structure-preview:" + previewHash,
    previewHash, changes: [{ kind: "structure", identity: programId,
      before: { anchor: current.structure.anchor, boundaryHash: hash(current.structure.model.instances) },
      after: { anchor: structure.anchor, boundaryHash: hash(structure.model.instances) } }],
    conflicts: [], publicationBlockers: publication.blockers, structure };
};
const commit = (event, input) => {
  let result, replayed = false;
  event.app.runInTransaction((db) => {
    const programId = event.request.pathValue("programId"), owner = event.auth.id;
    // Exact retries remain valid after initial publication; new unpublished
    // commits cannot cross that boundary, even for an old saved proposal.
    let current;
    const publishedAlready = require("./program-model-v2-revision-publication.cjs").hasPublication(db, programId);
    if (publishedAlready) {
      const programs = db.findRecordsByFilter("paideuo_programs", "id = {:programId} && owner = {:owner}", "id", 0, 0, { programId, owner });
      if (programs.length !== 1) throw new NotFoundError("Program not found.");
      const source = snapshot(db, programId, owner);
      const proof = source.revisions.find((r) => r.kind === "stage" && r.after_state?.phasePublication?.canonicalDraft)?.after_state.phasePublication;
      if (!proof) fail("The draft has been published.");
      published(db, programId, owner, proof, originalAnchor(db, programId));
      current = replay(db, programId, owner, source, proof.canonicalDraft.originalAnchor);
    } else current = selection(db, programId, owner);
    const prior = current.receipts.find((r) => r.operation_id === input.operationId);
    if (prior) {
      if (!same(prior.after_state.input, input)) fail("Operation identity was reused.");
      result = prior.after_state.result; replayed = true; return;
    }
    if (publishedAlready) fail("The draft has been published.");
    if (rows(db, "paideuo_v2_revisions", programId).some((r) => r.getString("operation_id") === input.operationId))
      fail("Operation identity was reused.");
    const saved = require("./program-model-v2-structural-revision.cjs").readDraft(db, programId, owner, input.draftId).draft;
    const reviewed = inspect(db, programId, owner, current, saved);
    assertReferences(db, owner, reviewed.structure.model);
    if (input.previewHash !== reviewed.previewHash) fail("Confirm the current structural preview.");
    const draftHash = hash(saved), draftRevision = current.draftRevision + 1;
    const authorityBasis = proofFor(current.basis.basisHash, reviewed.structure, draftRevision, input, draftHash);
    result = { draftId: input.draftId, publicationVersion: 0, draftRevision, authorityBasis, anchor: reviewed.structure.anchor };
    db.save(new Record(db.findCollectionByNameOrId("paideuo_v2_revisions"), {
      owner, program: programId, kind: "structure_edit", operation_id: input.operationId,
      request_hash: hash(input), before_state: { basis: current.basis.basisHash, revision: current.draftRevision },
      after_state: { kind: receiptKind, input, draftHash, result }, affected_ids: [input.draftId],
      reason: "Commit canonical unpublished structural draft",
    }));
    // Reconcile the entire chain before returning a new authoritative basis.
    if (selection(db, programId, owner).basis.basisHash !== authorityBasis) fail();
  });
  return event.json(replayed ? 200 : 201, { ...result, replayed });
};
const published = (db, programId, owner, proof, anchor) => {
  const current = replay(db, programId, owner, snapshot(db, programId, owner), proof.canonicalDraft.originalAnchor);
  const { structure } = current;
  const { startLocalDate, endLocalDate, timezone } = structure.anchor;
  if (!same(proof.canonicalDraft, { originalAnchor: current.originalAnchor, draftRevision: current.draftRevision,
    basis: current.basis.basisHash, structureHash: hash(structure) }) ||
      proof.stateHash !== current.basis.basisHash ||
      !same(proof.anchor, { startLocalDate, endLocalDate, timezone }) ||
      !same(anchor, { programId, startLocalDate, endLocalDate, timezone, revision: 1 })) fail();
  // First publication starts publication-anchor version 1, independent of
  // how many unpublished graph edits led to it.
  return { model: structure.model, anchor };
};
const publicationProof = (current) => ({ originalAnchor: current.originalAnchor, draftRevision: current.draftRevision,
  basis: current.basis.basisHash, structureHash: hash(current.structure) });
// Compatibility calendar review is a read-only projection over actual instances,
// not a reconstruction of equal-length repeating phases.
const scheduleReview = (current, cycleIndex) => {
  const { model, anchor } = current.structure;
  const planning = require("./program-model-v2-athlete-planning.cjs");
  const defs = new Map(model.cycles.map((c) => [c.key, c]));
  const instances = model.instances.filter((i) => defs.get(i.cycleKey)?.kind === "micro")
    .sort((a, b) => a.startRelativeDay - b.startRelativeDay);
  if (!Number.isSafeInteger(cycleIndex) || cycleIndex < 1 || cycleIndex > Math.max(1, instances.length))
    bad("Select a cycle within the saved program.");
  const counts = { microcycles: instances.length, assignments: 0, days: 0, unassigned: 0, protectedRestDays: 0 };
  let cycle = null;
  for (const [index, i] of instances.entries()) {
    const c = defs.get(i.cycleKey);
    const parent = model.instances.find((x) => x.key === i.parentKey);
    const phase = parent && defs.get(parent.cycleKey);
    const days = Array.from({ length: c.durationDays }, (_, n) => {
      const dayIndex = n + 1, date = addCivilDays(anchor.startLocalDate, i.startRelativeDay + n - 1);
      const d = model.relativeDays.find((x) => x.cycleKey === c.key && x.dayIndex === dayIndex);
      counts.days++;
      if (d?.protectedRest) counts.protectedRestDays++;
      const metadata = model.planning ? planning.dayMetadata(model, c.key, dayIndex) : null;
      const sessions = [];
      for (const p of d?.prescriptions ?? []) {
        if (p.type !== "workout") continue;
        let prescription = p.prescription, track = null, sourceLink = metadata?.links.find((r) => r.assignmentKey === p.key), programTrack = null;
        if (p.binding) {
          if (p.binding.activeOrdinals && !p.binding.activeOrdinals.includes(i.ordinal)) continue;
          const t = model.tracks.find((x) => x.key === p.binding.trackKey);
          const ruleKey = p.binding.variants?.find((v) => v.ordinals.includes(i.ordinal))?.ruleKey ?? p.binding.ruleKey;
          prescription = t.prescriptionRules.find((r) => r.key === ruleKey)?.snapshot;
          track = t.name || t.key;
          sourceLink = metadata?.links.find((r) => r.trackKey === t.key && r.ruleKey === ruleKey);
          programTrack = metadata?.trackPhaseBindings.find((b) => b.trackKeys.includes(t.key))?.trainingTrackKey ?? null;
          counts.assignments++;
        } else counts.unassigned++;
        if (!prescription) fail();
        sessions.push({ key: p.key, title: prescription.title, track, priority: prescription.optional ? "optional" : "required",
          ...(prescription.trainingPeriod ? { trainingPeriod: prescription.trainingPeriod } : {}),
          durationMinutes: prescription.plannedDurationMin ?? null,
          ...(metadata ? { placement: metadata.placements.find((a) => a.assignmentKey === p.key) ?? null,
            prescriptionReference: sourceLink?.prescription ?? null, trainingTrackKey: programTrack } : {}),
          ...(prescription.plannedDurationMax !== undefined && prescription.plannedDurationMax !== prescription.plannedDurationMin ?
            { durationMaxMinutes: prescription.plannedDurationMax } : {}) });
      }
      return { date, dayIndex, kind: d?.kind ?? "unplanned", protectedRest: d?.protectedRest ?? false, sessions, ...(metadata ? { dayPolicy: metadata.policy } : {}) };
    });
    if (index + 1 === cycleIndex) cycle = { index: cycleIndex, phaseKey: phase?.key ?? c.key,
      phaseName: phase?.objectives?.[0] ?? phase?.key ?? c.key, ordinal: i.ordinal,
      days, startLocalDate: days[0].date, endLocalDate: days.at(-1).date };
  }
  const stateHash = current.basis.basisHash;
  return { kind: "phase_schedule_review", programId: model.programKey, stateHash, revision: current.draftRevision,
    timezone: anchor.timezone, startLocalDate: anchor.startLocalDate, endLocalDate: anchor.endLocalDate,
    counts, cycle, draftSaved: true, published: false,
    previewHash: hash({ stateHash, kind: "phase_schedule_review", cycleIndex }) };
};
module.exports = { hasCanonical, assertCompatibility, selection, inspect, commit, toCanonical, normalizeIntentions,
  published, publicationProof, scheduleReview, assertReferences };
