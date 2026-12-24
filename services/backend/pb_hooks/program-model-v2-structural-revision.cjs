/* oxlint-disable import/no-commonjs */
// Canonical authoring graph for fixed-day native programs. Drafts are immutable
// snapshots; publishing one uses the existing successor transaction and seal
// mechanism. Historical graph/anchor rows remain the genesis evidence.
const { serialize, validateModelGraph } = require("./program-model-v2-domain.cjs");
const { projectSchedule, addCivilDays } = require("./program-model-v2-projection.cjs");
const { validProjection } = require("./program-model-v2-consumer-contract.cjs");
const { validatePublishedExecution } = require("./program-model-v2-published-execution-contract.cjs");
const native = require("./program-model-v2-native-read.cjs");
const successor = require("./program-model-v2-successor-revision.cjs");
const planning = require("./program-model-v2-athlete-planning.cjs");
const draftTable = "paideuo_v2_structural_revision_drafts";
const hash = (value) => $security.sha256(serialize(value));
const same = (a, b) => serialize(a) === serialize(b);
const copy = (value) => JSON.parse(serialize(value));
const fail = (message) => { throw new ApiError(409, message); };
const bad = (message) => { throw new BadRequestError(message); };
const exact = (obj, keys) => obj && typeof obj === "object" && !Array.isArray(obj) &&
  Object.keys(obj).sort().join(",") === [...keys].sort().join(",");
const date = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(Date.parse(value)).toISOString().slice(0, 10) === value;
const digest = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const op = (value) => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(value);
const rows = (db, table, programId) => db.findRecordsByFilter(table, "program = {:programId}", "id", 0, 0, { programId });
const select = (db, programId, owner) => {
  const selected = native.read(db, programId, owner);
  if (!selected) return require("./program-model-v2-draft-authoring.cjs").selection(db, programId, owner);
  return selected;
};
const selectedStructure = (db, programId, owner, selection) =>
  require("./program-model-v2-selected-publication.cjs").selectedStructure(db, programId, owner, selection.selectionId);
const baseline = (db, programId, owner, selection) => {
  if (selection.authorityVersion === 0) return selection.structure;
  const structural = selectedStructure(db, programId, owner, selection);
  if (structural) { planning.assertReferences(db, owner, structural.model); return structural; }
  const anchors = rows(db, "paideuo_v2_schedule_anchors", programId);
  if (anchors.length !== 1 || anchors[0].getString("owner") !== owner)
    fail("Missing verified program anchor.");
  const anchor = require("./program-model-v2-anchor.cjs").publicAnchor(anchors[0]);
  const source = require("./program-model-v2.cjs").snapshot(db, programId, owner);
  const proof = source.revisions.find((r) => r.kind === "stage" && r.after_state?.phasePublication)?.after_state.phasePublication;
  if (!proof) fail("Structural authoring requires a native fixed-day publication.");
  if (proof.canonicalDraft) return require("./program-model-v2-draft-authoring.cjs").published(db, programId, owner, proof, anchor);
  const audited = require("./program-model-v2-phase-plan.cjs").audit({
    ...source, revisions: source.revisions.filter((r) => r.kind === "structure_edit"),
  }, programId);
  if (audited.state.stateHash !== proof.stateHash ||
      !same(proof.anchor, { startLocalDate: anchor.startLocalDate, endLocalDate: anchor.endLocalDate, timezone: anchor.timezone }))
    fail("Initial authoring graph differs from publication proof.");
  const model = require("./program-model-v2-draft-authoring.cjs").toCanonical(audited.model);
  return { model, anchor };
};
const micros = (model) => {
  const definitions = new Map(model.cycles.map((c) => [c.key, c]));
  return model.instances.filter((i) => definitions.get(i.cycleKey)?.kind === "micro")
    .sort((a, b) => a.startRelativeDay - b.startRelativeDay);
};
const dayAt = (model, instance, day) => {
  const d = model.relativeDays.find((item) => item.cycleKey === instance.cycleKey && item.dayIndex === day);
  return { kind: d?.kind ?? "unspecified", protectedRest: d?.protectedRest === true, recoveryAssignment: d?.recoveryAssignment ?? null,
    planning: planning.dayMetadata(model, instance.cycleKey, day) };
};
const normalize = (model, base, draftStart) => {
  const unpublished = draftStart !== undefined;
  if (!exact(model, ["modelVersion", "programKey", "timezone", "cycles", "instances", "relativeDays", "tracks", "contributions", ...(model?.planning !== undefined ? ["planning"] : [])]) ||
      model.programKey !== base.model.programKey || (!unpublished && model.timezone !== base.anchor.timezone) ||
      (unpublished && !require("./program-model-v2-timezones.cjs").validTimezone(model.timezone)) ||
      !Array.isArray(model.cycles) || model.cycles.length > 1560 ||
      !Array.isArray(model.instances) || model.instances.length > 1560 ||
      !Array.isArray(model.relativeDays) || model.relativeDays.length > 3650 ||
      !Array.isArray(model.tracks) || model.tracks.length > 2500 ||
      !Array.isArray(model.contributions) || model.contributions.length ||
      serialize(model).length > 900000)
    bad("Supply the canonical owned fixed-day authoring graph, without execution rows.");
  try { validateModelGraph(model); } catch (error) { bad(error.message); }
  const cycles = micros(model);
  const definitions = new Map(model.cycles.map((c) => [c.key, c]));
  const instances = new Map(model.instances.map((i) => [i.key, i]));
  if (model.cycles.some((c) => !model.instances.some((i) => i.cycleKey === c.key)) ||
      model.instances.some((i) => !!definitions.get(i.cycleKey).parentKey !== !!i.parentKey))
    bad("Every cycle definition must be used and every instance must follow the cycle hierarchy.");
  for (const parent of (unpublished && !model.instances.length ? [] : [null, ...model.instances.filter((i) => definitions.get(i.cycleKey).kind !== "micro")])) {
    const siblings = model.instances.filter((i) => (i.parentKey ?? null) === (parent?.key ?? null))
      .sort((a, b) => a.startRelativeDay - b.startRelativeDay);
    const start = parent?.startRelativeDay ?? 1;
    const end = parent?.endRelativeDayExclusive ?? cycles.at(-1)?.endRelativeDayExclusive;
    if (!siblings.length || siblings[0].startRelativeDay !== start || siblings.at(-1).endRelativeDayExclusive !== end ||
        siblings.some((i, n) => n && i.startRelativeDay !== siblings[n - 1].endRelativeDayExclusive))
      bad("Sibling cycles must partition their containing period without gaps or overlap.");
  }
  if (model.relativeDays.some((d) => definitions.get(d.cycleKey)?.kind !== "micro" ||
      d.prescriptions?.some((p) => p.type === "workout" &&
        ((!exact(p, ["key", "type", "binding"]) && !(unpublished && exact(p, ["key", "type", "prescription"]))) || d.kind === "rest"))))
    bad("A canonical training-day assignment contains only its stable key, type and track/rule binding.");
  if (model.instances.some((i) => i.parentKey && !instances.has(i.parentKey))) bad("Missing cycle parent.");
  if ((!unpublished && !cycles.length) || cycles.length > 520 || (cycles.length && cycles[0].startRelativeDay !== 1) ||
      cycles.some((i, index) => index && i.startRelativeDay !== cycles[index - 1].endRelativeDayExclusive) ||
      (cycles.at(-1)?.endRelativeDayExclusive ?? 1) > 3651)
    bad("Microcycles must cover one contiguous horizon of at most 3650 days.");
  if (model.cycles.some((c) => c.boundaryPolicy && c.boundaryPolicy !== "fixed") ||
      model.tracks.some((t) => t.temporalBasis !== "cycle_relative" || (t.schedulingPolicy ?? "fixed") !== "fixed" ||
        model.cycles.find((c) => c.key === t.scopeCycleKey)?.kind !== "micro" ||
        t.constraints || Object.keys(t.compositionRule ?? {}).length ||
        (t.prescriptionRules ?? []).some((r) => (r.schedulingPolicy ?? "fixed") !== "fixed" || r.constraints || r.dependencies?.length)))
    bad("Structural editing currently supports native independent fixed-day tracks.");
  const startLocalDate = unpublished ? draftStart : base.anchor.startLocalDate;
  const anchor = { ...base.anchor, startLocalDate, timezone: model.timezone, revision: base.anchor.revision + 1,
    endLocalDate: cycles.length ? addCivilDays(startLocalDate, cycles.at(-1).endRelativeDayExclusive - 2) : null };
  const previous = new Map(base.model.cycles.map((c) => [c.key, c]));
  const versioned = copy(model);
  for (const cycle of versioned.cycles) {
    const prior = previous.get(cycle.key);
    if (prior && prior.kind !== cycle.kind) bad("A stable cycle identity cannot change kind.");
    const content = ({ revision: _revision, ...rest }) => rest;
    cycle.revision = prior ? (prior.revision ?? 1) + (same(content(prior), content(cycle)) ? 0 : 1) : 1;
  }
  for (const instance of versioned.instances)
    instance.definitionRevision = versioned.cycles.find((c) => c.key === instance.cycleKey).revision;
  if (unpublished) require("./program-model-v2-draft-authoring.cjs").normalizeIntentions(versioned, anchor);
  planning.validate(versioned);
  const oldLinks = new Map(planning.data(base.model).prescriptionLinks.filter((r) => r.trackKey !== undefined)
    .map((r) => [planning.ruleKey(r), r]));
  const nextLinks = new Map(planning.data(versioned).prescriptionLinks.filter((r) => r.trackKey !== undefined)
    .map((r) => [planning.ruleKey(r), r]));
  for (const t of versioned.tracks) {
    const previous = base.model.tracks.find((x) => x.key === t.key);
    for (const rule of t.prescriptionRules ?? []) {
      const identity = planning.ruleKey({ trackKey: t.key, ruleKey: rule.key });
      const prior = previous?.prescriptionRules?.find((r) => r.key === rule.key);
      if (prior && (oldLinks.has(identity) || nextLinks.has(identity)) &&
          (rule.version < prior.version ||
            ((!same(prior.snapshot, rule.snapshot) || !same(oldLinks.get(identity) ?? null, nextLinks.get(identity) ?? null)) &&
              rule.version <= prior.version)))
        bad("Updating or detaching a reusable prescription requires a new rule version.");
    }
  }
  return { model: versioned, anchor };
};
const projection = (structure) => projectSchedule({
  model: structure.model, program: { key: structure.model.programKey, ...structure.anchor },
});
const historyPrefix = (structure, effective) => {
  const result = [];
  for (const cycle of micros(structure.model)) {
    const start = addCivilDays(structure.anchor.startLocalDate, cycle.startRelativeDay - 1);
    if (start >= effective) break;
    const end = addCivilDays(structure.anchor.startLocalDate, cycle.endRelativeDayExclusive - 2);
    if (end >= effective) fail("The effective date must be a microcycle boundary.");
    const parent = structure.model.instances.find((i) => i.key === cycle.parentKey);
    result.push({ key: cycle.key, cycleKey: cycle.cycleKey, ordinal: cycle.ordinal,
      parentKey: cycle.parentKey ?? null, parentCycleKey: parent?.cycleKey ?? null,
      start, end, days: Array.from({ length: cycle.endRelativeDayExclusive - cycle.startRelativeDay },
        (_, n) => dayAt(structure.model, cycle, n + 1)) });
  }
  return result;
};
const sourceKey = (source) => ({ identity: source.identity, trackKey: source.trackKey,
  sourceRuleKey: source.sourceRuleKey, recurrenceOrdinal: source.recurrenceOrdinal,
  cycleInstanceKey: source.cycleInstanceKey, relativeDayIndex: source.relativeDayIndex,
  plannedLocalDate: source.plannedLocalDate, prescriptionVersion: source.prescriptionVersion,
  prescriptionSnapshot: source.prescriptionSnapshot });
const inspect = (db, programId, owner, selection, draft, todayOverride) => {
  if (selection.authorityVersion === 0) return require("./program-model-v2-draft-authoring.cjs").inspect(db, programId, owner, selection, draft);
  if (selection.authorityVersion !== draft.expectedPublicationVersion ||
      selection.basis.basisHash !== draft.expectedAuthorityBasis)
    fail("The selected publication changed; start a fresh structural draft.");
  const base = baseline(db, programId, owner, selection);
  const structure = normalize(draft.model, base);
  planning.assertReferences(db, owner, structure.model);
  structure.effectiveLocalDate = draft.effectiveLocalDate;
  structure.basePublicationVersion = selection.authorityVersion;
  structure.baseAuthorityBasis = selection.basis.basisHash;
  structure.draftHash = hash(draft);
  const today = todayOverride ?? successor.todayFor(base.anchor.timezone);
  if (draft.effectiveLocalDate <= today || draft.effectiveLocalDate < base.anchor.startLocalDate ||
      draft.effectiveLocalDate > addCivilDays(base.anchor.endLocalDate, 1))
    fail("Choose a future microcycle boundary inside or immediately after the current horizon.");
  const effective = draft.effectiveLocalDate;
  if (!same(historyPrefix(base, effective), historyPrefix(structure, effective)))
    fail("A structural revision cannot change historical microcycle identities, boundaries or rest days.");
  const before = projection(base), after = projection(structure);
  const placementBlockers = planning.assess(structure.model, after);
  if (placementBlockers.length) fail(placementBlockers[0].message);
  if (after.conflicts.length || after.unknown.length ||
      new Set(after.relativeDayBindings.map((b) => b.contributionIdentity)).size !== after.prescriptionContributions.length)
    fail("The proposed graph has unresolved scheduling conflicts or unassigned contributions.");
  const byId = new Map(before.prescriptionContributions.map((c) => [c.identity, c]));
  const desired = new Map(after.prescriptionContributions.map((c) => [c.identity, c]));
  const prefix = (plan) => plan.prescriptionContributions.filter((c) => c.plannedLocalDate < effective)
    .map(sourceKey).sort((a, b) => a.identity.localeCompare(b.identity));
  if (!same(prefix(before), prefix(after))) fail("The proposed graph changes prescriptions before its effective date.");
  const events = successor.downloadEvents(db, programId, owner);
  const { inspectExecution } = require("./program-model-v2-download-authority.cjs");
  const recorded = require("./program-model-v2-recorded-workouts.cjs").read(db, programId, owner, null,
    new Set(selection.plan.items.map((item) => item.executionId)));
  if (recorded.some((r) => r.scheduledDate >= effective || r.originalDate >= effective))
    fail("The proposed boundary intersects recorded training history.");
  const changes = [], conflicts = [], candidate = [], additions = new Map(), changed = new Map(), removed = new Set();
  const used = new Set();
  const block = (code, item) => conflicts.push({ code, severity: "hard", executionId: item.executionId, message: code.replaceAll("_", " ") });
  const make = (source) => {
    const snapshot = source.prescriptionSnapshot;
    if (!snapshot?.components?.length || snapshot.rest === true || snapshot.sessionType === "rest" ||
        !validProjection({ prescription: snapshot, completion: null, componentResults: [] }))
      bad("Every scheduled contribution requires a valid executable prescription.");
    const ref = require("./program-model-v2-phase-components.cjs").referenceProblem(db, owner, [{ days: [{ workouts: [snapshot] }] }]);
    if (ref) bad(ref);
    const key = hash({ base: selection.selectionId, source: sourceKey(source) }).slice(0, 32);
    return validatePublishedExecution({
      schemaVersion: 2, kind: "v2_published_execution", state: "published",
      programId, executionId: "structure-execution:" + key, stagingId: "structure-stage:" + key,
      logicalKey: "structure-logical:" + key, hostIdentity: source.identity,
      plannedLocalDate: source.plannedLocalDate, timezone: structure.anchor.timezone,
      revision: selection.authorityVersion + 1, offlineSyncAuthority: "unverified",
      executionEnabled: false, completionEnabled: false,
      members: [{ contributionIdentity: source.identity, componentKey: "v2-member:" + source.identity,
        trackKey: source.trackKey, sourceRuleKey: source.sourceRuleKey, recurrenceOrdinal: source.recurrenceOrdinal,
        prescriptionVersion: source.prescriptionVersion, prescriptionSnapshot: snapshot,
        order: 0, required: !snapshot.optional }],
    });
  };
  for (const item of selection.plan.items) {
    // Native fixed-day authoring does not implicitly dissolve compositions or
    // undo occurrence edits. An explicit structural edit conflicting with an
    // existing override is rejected, rather than silently resetting it.
    const sources = item.members.map((m) => {
      let source = byId.get(m.contributionIdentity);
      if (!source) {
        const matches = [...byId.values()].filter((c) => c.trackKey === m.trackKey &&
          c.sourceRuleKey === m.sourceRuleKey && c.recurrenceOrdinal === m.recurrenceOrdinal &&
          c.prescriptionVersion < m.prescriptionVersion);
        if (matches.length === 1) source = matches[0];
      }
      return source;
    });
    if (sources.some((c) => !c)) fail("Selected workout source requires reconciliation.");
    sources.forEach((c) => used.add(c.identity));
    const unchanged = sources.every((c) => desired.has(c.identity) && same(sourceKey(c), sourceKey(desired.get(c.identity))));
    if (unchanged) {
      // Preserve the exact execution seal and also the cycle boundaries
      // surrounding any completed or unreconciled downloaded work.
      const boundary = (value) => {
        const cycle = micros(value.model).find((i) =>
          addCivilDays(value.anchor.startLocalDate, i.startRelativeDay - 1) <= item.plannedLocalDate &&
          addCivilDays(value.anchor.startLocalDate, i.endRelativeDayExclusive - 2) >= item.plannedLocalDate);
        return cycle ? [cycle.key, cycle.startRelativeDay, cycle.endRelativeDayExclusive,
          planning.dayMetadata(value.model, cycle.cycleKey,
            Math.round((Date.parse(item.plannedLocalDate) - Date.parse(addCivilDays(value.anchor.startLocalDate, cycle.startRelativeDay - 1))) / 86400000) + 1)] : null;
      };
      if ((selection.completed.has(item.executionId) || inspectExecution(events, item.executionId).protected) &&
          !same(boundary(base), boundary(structure))) block("protected_execution_cycle_boundary", item);
      candidate.push(item);
      continue;
    }
    if (item.plannedLocalDate < effective || sources.some((c) => c.plannedLocalDate < effective))
      block("historical_execution", item);
    if (selection.completed.has(item.executionId)) block("completed", item);
    if (inspectExecution(events, item.executionId).protected) block("downloaded_unreconciled", item);
    if (item.members.length !== 1 || item.members[0].contributionIdentity !== sources[0].identity ||
        !same(item.members[0].prescriptionSnapshot, sources[0].prescriptionSnapshot) ||
        item.plannedLocalDate !== sources[0].plannedLocalDate)
      block("existing_occurrence_override", item);
    const next = desired.get(sources[0].identity);
    if (next && next.prescriptionVersion === sources[0].prescriptionVersion &&
        same(next.prescriptionSnapshot, sources[0].prescriptionSnapshot)) {
      if (next.plannedLocalDate < effective) block("target_before_effective_date", item);
      const moved = validatePublishedExecution({ ...copy(item), plannedLocalDate: next.plannedLocalDate,
        revision: selection.authorityVersion + 1 });
      changed.set(item.executionId, moved);
      candidate.push(moved);
      changes.push({ kind: "structure", identity: sources[0].identity, occurrenceId: item.executionId,
        before: { plannedLocalDate: item.plannedLocalDate }, after: { plannedLocalDate: next.plannedLocalDate } });
      continue;
    }
    removed.add(item.executionId);
    if (next) {
      if (!same(next.prescriptionSnapshot, sources[0].prescriptionSnapshot) &&
          next.prescriptionVersion <= sources[0].prescriptionVersion)
        block("prescription_version_must_increase", item);
      if (next.plannedLocalDate < effective) block("target_before_effective_date", item);
      const replacement = make(next);
      additions.set(replacement.executionId, replacement);
      candidate.push(replacement);
    }
    changes.push({ kind: "structure", identity: sources[0].identity, occurrenceId: item.executionId,
      before: { plannedLocalDate: item.plannedLocalDate }, after: next ? { plannedLocalDate: next.plannedLocalDate } : null });
  }
  for (const [id, source] of desired) {
    if (used.has(id)) continue;
    if (source.plannedLocalDate < effective) continue;
    if (byId.has(id)) {
      // A previously skipped/unselected occurrence must never be restored implicitly.
      if (!same(sourceKey(source), sourceKey(byId.get(id))))
        conflicts.push({ code: "unselected_occurrence_override", severity: "hard", message: "Edit intersects an existing skipped occurrence." });
      continue;
    }
    const item = make(source);
    additions.set(item.executionId, item);
    candidate.push(item);
    changes.push({ kind: "structure", identity: id, before: null, after: { plannedLocalDate: item.plannedLocalDate } });
  }
  if (!candidate.length) fail("An empty successor publication is not supported.");
  candidate.sort((a, b) => a.plannedLocalDate.localeCompare(b.plannedLocalDate) || a.logicalKey.localeCompare(b.logicalKey));
  // Validate every selected member against the proposed graph, including
  // retained evidence and actual rest/cycle boundaries, before any write.
  try {
    const workspace = require("./program-model-v2-published-workspace.cjs").build(structure.model, structure.anchor,
      { items: candidate }, selection.authorityVersion + 1);
    const protectedDates = new Set(workspace.cycles.flatMap((c) => c.days.filter((d) => d.protectedRest).map((d) => d.date)));
    if (candidate.some((item) => protectedDates.has(item.plannedLocalDate))) fail("Protected rest collision.");
    const governed = new Set(workspace.cycles.flatMap((c) => c.days.filter((d) => d.dayPolicy).map((d) => d.date)));
    const proposedSources = new Map(after.prescriptionContributions.map((c) => [c.identity, c]));
    for (const cycle of workspace.cycles) for (const assignment of cycle.assignments) {
      if (!governed.has(assignment.date) && !governed.has(assignment.sourceDate)) continue;
      const member = candidate.find((item) => item.executionId === assignment.executionId)?.members
        .find((m) => m.contributionIdentity === assignment.contributionIdentity);
      const source = proposedSources.get(assignment.contributionIdentity);
      if (assignment.sourceDate !== assignment.date || !assignment.sourcePlacement ||
          !source || !same(member?.prescriptionSnapshot, source.prescriptionSnapshot))
        fail("A prior occurrence override must be reconciled before applying a governed day policy.");
    }
  } catch { conflicts.push({ code: "workspace_reconciliation", severity: "hard", message: "Proposed cycle boundaries do not account for the selected workouts." }); }
  if (!changes.length && same(normalize(base.model, base).model, structure.model)) bad("Make a structural change first.");
  changes.unshift({ kind: "structure", identity: programId, before: { anchor: base.anchor,
    boundaryHash: hash(base.model.instances) }, after: { anchor: structure.anchor, boundaryHash: hash(structure.model.instances) } });
  const previewHash = hash({ selection: selection.selectionId, draft, structure, changes, conflicts,
    candidate, downloads: events, recorded, completed: [...selection.completed.keys()].sort(), today });
  return { ready: !conflicts.length, commitEnabled: !conflicts.length, requiresExplicitConfirmation: true,
    publicationVersion: selection.authorityVersion, proposedPublicationVersion: selection.authorityVersion + 1,
    previewId: "structure-preview:" + previewHash, previewHash, changes, conflicts, candidateItems: candidate,
    additions, changed, removed, selection, structure };
};
const readDraft = (db, programId, owner, id) => {
  const row = rows(db, draftTable, programId).find((r) => r.id === id);
  if (!row || row.getString("owner") !== owner) throw new NotFoundError("Structural draft not found.");
  const draft = JSON.parse(row.getString("draft"));
  if (hash(draft) !== row.getString("draft_hash") || draft.operationId !== row.getString("operation_id"))
    fail("Structural draft proof mismatch.");
  return { row, draft };
};
const get = (event) => {
  let result;
  event.app.runInTransaction((db) => {
    const programId = event.request.pathValue("programId"), owner = event.auth.id;
    const selection = select(db, programId, owner);
    result = { ...baseline(db, programId, owner, selection),
      publicationVersion: selection.authorityVersion, authorityBasis: selection.basis.basisHash,
      ...(selection.authorityVersion === 0 ? { draftRevision: selection.draftRevision } : {}),
      drafts: rows(db, draftTable, programId).map((r) => {
        if (r.getString("owner") !== owner) fail("Foreign structural draft.");
        return { draftId: r.id, draftHash: r.getString("draft_hash"), ...readDraft(db, programId, owner, r.id).draft };
      }) };
  });
  return event.json(200, result);
};
const save = (event) => {
  const input = event.requestInfo().body;
  if (!exact(input, ["operationId", "expectedPublicationVersion", "expectedAuthorityBasis", "effectiveLocalDate", "model"]) ||
      !op(input.operationId) || !Number.isSafeInteger(input.expectedPublicationVersion) || input.expectedPublicationVersion < 0 ||
      !digest(input.expectedAuthorityBasis) || !date(input.effectiveLocalDate)) bad("Invalid structural draft request.");
  let result, replayed = false;
  event.app.runInTransaction((db) => {
    const programId = event.request.pathValue("programId"), owner = event.auth.id;
    const selection = select(db, programId, owner);
    const prior = rows(db, draftTable, programId).find((r) => r.getString("operation_id") === input.operationId);
    const fingerprint = hash(input);
    if (prior) {
      readDraft(db, programId, owner, prior.id);
      if (prior.getString("draft_hash") !== fingerprint) fail("Draft operation identity was reused.");
      result = prior; replayed = true; return;
    }
    require("./program-model-v2-lifecycle.cjs").assertOpen(db, programId, owner);
    if (selection.authorityVersion !== input.expectedPublicationVersion || selection.basis.basisHash !== input.expectedAuthorityBasis)
      fail("Selected publication changed.");
    const normalized = normalize(input.model, baseline(db, programId, owner, selection), selection.authorityVersion === 0 ? input.effectiveLocalDate : undefined);
    planning.assertReferences(db, owner, normalized.model);
    if (selection.authorityVersion === 0) require("./program-model-v2-draft-authoring.cjs").assertReferences(db, owner, normalized.model);
    result = new Record(db.findCollectionByNameOrId(draftTable), {
      owner, program: programId, operation_id: input.operationId, draft: input, draft_hash: fingerprint,
    });
    db.save(result);
  });
  return event.json(replayed ? 200 : 201, { draftId: result.id, draftHash: result.getString("draft_hash"), replayed });
};
const preview = (event, todayOverride) => {
  const body = event.requestInfo().body;
  if (!exact(body, ["draftId"]) || !op(body.draftId)) bad("Select a saved structural draft.");
  let result;
  event.app.runInTransaction((db) => {
    const programId = event.request.pathValue("programId"), owner = event.auth.id;
    const selection = select(db, programId, owner);
    require("./program-model-v2-lifecycle.cjs").assertOpen(db, programId, owner);
    const assessment = inspect(db, programId, owner, selection, readDraft(db, programId, owner, body.draftId).draft, todayOverride);
    const { ready, commitEnabled, requiresExplicitConfirmation, publicationVersion, proposedPublicationVersion,
      previewId, previewHash, changes, conflicts, structure } = assessment;
    result = { draftId: body.draftId, ready, commitEnabled, requiresExplicitConfirmation, publicationVersion,
      proposedPublicationVersion, previewId, previewHash, changes, conflicts, anchor: structure.anchor,
      ...(publicationVersion === 0 ? { draftRevision: assessment.draftRevision, proposedDraftRevision: assessment.draftRevision + 1, publicationBlockers: assessment.publicationBlockers } : {}) };
  });
  return event.json(200, result);
};
const commit = (event, todayOverride) => {
  const input = event.requestInfo().body;
  if (!exact(input, ["draftId", "operationId", "previewId", "previewHash"]) || !op(input.operationId) ||
      !op(input.draftId) || !digest(input.previewHash) || input.previewId !== "structure-preview:" + input.previewHash)
    bad("Confirm an exact structural preview.");
  // Dispatch by immutable saved-draft mode, not client-provided intent.
  let unpublished;
  event.app.runInTransaction((db) => {
    const programId = event.request.pathValue("programId"), owner = event.auth.id;
    unpublished = readDraft(db, programId, owner, input.draftId).draft.expectedPublicationVersion === 0;
  });
  if (unpublished) return require("./program-model-v2-draft-authoring.cjs").commit(event, input);
  return successor.commitAssessed(event, input, (db, programId, owner) =>
    inspect(db, programId, owner, select(db, programId, owner), readDraft(db, programId, owner, input.draftId).draft, todayOverride));
};
module.exports = { get, save, preview, commit, inspect, baseline, normalize, selectedStructure, readDraft };
