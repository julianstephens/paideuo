/* oxlint-disable import/no-commonjs */
const { validateModelGraph, serialize } = require("./program-model-v2-domain.cjs");
const { projectSchedule, addCivilDays } = require("./program-model-v2-projection.cjs");
const { hydrateV2Graph } = require("./program-model-v2-hydrate.cjs");
const fail = () => {
  throw new ApiError(409, "Published cycle boundaries require reconciliation.");
};
const rows = (db, table, programId) =>
  db.findRecordsByFilter(table, "program = {:programId}", "id", 0, 0, { programId });
const same = (a, b) => serialize(a) === serialize(b);

// Project only the anchored, persisted hierarchy, and account for every sealed
// member by its contribution identity. Never synthesize weeks from dates or
// infer protected rest from a missing workout.
const build = (model, anchor, published, verifiedVersion = 0) => {
  validateModelGraph(model);
  const planning = require("./program-model-v2-athlete-planning.cjs");
  planning.validate(model);
  const definitions = new Map(model.cycles.map((c) => [c.key, c]));
  const instances = new Map(model.instances.map((i) => [i.key, i]));
  const tracks = new Map(model.tracks.map((t) => [t.key, t]));
  const cycles = model.instances
    .filter((i) => definitions.get(i.cycleKey)?.kind === "micro")
    .sort((a, b) => a.startRelativeDay - b.startRelativeDay || a.key.localeCompare(b.key))
    .map((i) => {
      const c = definitions.get(i.cycleKey);
      const parent = instances.get(i.parentKey),
        parentDefinition = parent && definitions.get(parent.cycleKey);
      const start = addCivilDays(anchor.startLocalDate, i.startRelativeDay - 1);
      const end = addCivilDays(anchor.startLocalDate, i.endRelativeDayExclusive - 2);
      if (
        start < anchor.startLocalDate ||
        end > anchor.endLocalDate ||
        end < start ||
        i.endRelativeDayExclusive - i.startRelativeDay !== c.durationDays
      )
        fail();
      const days = Array.from({ length: c.durationDays }, (_, offset) => {
        const saved = model.relativeDays.find(
          (d) => d.cycleKey === c.key && d.dayIndex === offset + 1,
        );
        return {
          date: addCivilDays(start, offset),
          kind: saved?.kind ?? "unspecified",
          protectedRest: saved?.protectedRest === true,
          ...(model.planning ? { dayPolicy: planning.dayMetadata(model, c.key, offset + 1).policy } : {}),
        };
      });
      return {
        key: i.key,
        cycleName: c.key,
        phaseKey: parentDefinition?.kind === "meso" ? parent.key : null,
        phaseName: parentDefinition?.kind === "meso" ? parentDefinition.key : null,
        startLocalDate: start,
        endLocalDate: end,
        days,
        assignments: [],
      };
    });
  if (
    !cycles.length ||
    cycles.some((c, i) => i > 0 && c.startLocalDate <= cycles[i - 1].endLocalDate)
  )
    fail();
  const projection = projectSchedule({ program: { key: model.programKey, ...anchor }, model });
  const evidence = new Map(projection.prescriptionContributions.map((c) => [c.identity, c]));
  if (evidence.size !== projection.prescriptionContributions.length) fail();
  for (const workout of published.items) {
    if (workout.timezone !== anchor.timezone) fail();
    const cycle = cycles.find(
      (c) =>
        c.startLocalDate <= workout.plannedLocalDate && c.endLocalDate >= workout.plannedLocalDate,
    );
    if (!cycle) fail();
    for (const member of workout.members) {
      const revised = workout.revision > 1 && workout.revision <= verifiedVersion;
      let source = evidence.get(member.contributionIdentity);
      // Insert/replace creates a new contribution identity, with the original
      // track/rule/ordinal retained in the verified successor seal. Never
      // infer lineage by date or title, and reject ambiguous source tuples.
      if (!source && revised && member.contributionIdentity.startsWith("revision-contribution:")) {
        const candidates = [...evidence.values()].filter(
          (c) =>
            c.trackKey === member.trackKey &&
            c.sourceRuleKey === member.sourceRuleKey &&
            c.recurrenceOrdinal === member.recurrenceOrdinal &&
            c.prescriptionVersion < member.prescriptionVersion,
        );
        if (candidates.length === 1) source = candidates[0];
      }
      const synthetic = source && source.identity !== member.contributionIdentity;
      const track = tracks.get(member.trackKey);
      if (
        !source ||
        !track ||
        source.trackKey !== member.trackKey ||
        source.sourceRuleKey !== member.sourceRuleKey ||
        source.recurrenceOrdinal !== member.recurrenceOrdinal ||
        (!synthetic && source.prescriptionVersion !== member.prescriptionVersion) ||
        (verifiedVersion > 0 && workout.revision > verifiedVersion) ||
        (!revised &&
          (source.persistedPlannedLocalDate ?? source.plannedLocalDate) !==
            workout.plannedLocalDate)
      )
        fail();
      // A scheduled date may move inside the source cycle under a reviewed
      // revision; never silently map an identity to a different microcycle.
      if (
        source.cycleInstanceKey &&
        definitions.get(instances.get(source.cycleInstanceKey)?.cycleKey)?.kind === "micro" &&
        source.cycleInstanceKey !== cycle.key
      )
        fail();
      const binding = projection.relativeDayBindings.find((b) => b.contributionIdentity === source.identity);
      const metadata = model.planning && binding ? planning.dayMetadata(model, binding.cycleKey, binding.dayIndex) : null;
      const placement = metadata?.placements.find((p) => p.assignmentKey === binding.relativePrescriptionKey);
      const prescription = metadata?.links.find((r) => r.trackKey === source.trackKey && r.ruleKey === source.sourceRuleKey);
      cycle.assignments.push({
        executionId: workout.executionId,
        contributionIdentity: member.contributionIdentity,
        trackKey: member.trackKey,
        trackName: track.name || track.key,
        date: workout.plannedLocalDate,
        ...(metadata ? { sourceAssignmentKey: binding.relativePrescriptionKey,
          sourceDate: binding.date, sourcePlacement: placement ?? null,
          sourcePrescription: prescription?.prescription ?? null,
          trainingTrackKey: metadata.trackPhaseBindings.find((b) => b.trackKeys.includes(member.trackKey))?.trainingTrackKey ?? null } : {}),
      });
    }
  }
  return { kind: "published_program_workspace", programId: model.programKey, anchor, cycles, ...(model.planning ? { planning: model.planning } : {}) };
};
// Shared transaction-bound read for publication, runtime context and analysis.
const selectedPublication = (db, programId, owner) => {
  const tables = [
    "paideuo_v2_native_authority",
    "paideuo_v2_activation_receipts",
    "paideuo_v2_publication_selections",
  ];
  const installed = tables.filter((table) => {
    try {
      db.findCollectionByNameOrId(table);
      return true;
    } catch {
      return false;
    }
  });
  if (!installed.length) return null;
  if (installed.length !== tables.length) fail();
  return require("./program-model-v2-native-read.cjs").read(db, programId, owner);
};
const buildWorkspace = (db, programId, owner, published, selected) => {
  if (!published.items.length) throw new NotFoundError("No published program.");
  const anchorRows = rows(db, "paideuo_v2_schedule_anchors", programId);
  if (anchorRows.length !== 1 || anchorRows[0].getString("owner") !== owner) fail();
  const anchor = require("./program-model-v2-anchor.cjs").publicAnchor(anchorRows[0]);
  for (const kind of [
    "cycles",
    "cycle_instances",
    "relative_days",
    "tracks",
    "contributions",
    "revisions",
  ])
    if (rows(db, "paideuo_v2_" + kind, programId).some((row) => row.getString("owner") !== owner))
      fail();
  try {
    const snapshot = require("./program-model-v2.cjs").snapshot(db, programId, owner);
    const proof = snapshot.revisions.find(
      (r) => r.kind === "stage" && r.after_state?.phasePublication,
    )?.after_state.phasePublication;
    let phaseNames, initialStructure;
    if (proof?.canonicalDraft) initialStructure = require("./program-model-v2-draft-authoring.cjs").published(db, programId, owner, proof, anchor);
    else if (proof) {
      // Reconcile the original phase receipts and physical graph against
      // the state hash captured in the publication transaction.
      const source = {
        ...snapshot,
        revisions: snapshot.revisions.filter((r) => r.kind === "structure_edit"),
      };
      const audited = require("./program-model-v2-phase-plan.cjs").audit(source, programId);
      if (
        audited.state.stateHash !== proof.stateHash ||
        !same(proof.anchor, {
          startLocalDate: anchor.startLocalDate,
          endLocalDate: anchor.endLocalDate,
          timezone: anchor.timezone,
        })
      )
        fail();
      phaseNames = new Map(audited.state.phases.map((p) => [p.key, p.name]));
    }
    const structure = (selected && require("./program-model-v2-selected-publication.cjs").selectedStructure(db, programId, owner, selected.selectionId)) || initialStructure;
    const result = build(
      structure?.model ?? hydrateV2Graph(snapshot, programId),
      structure?.anchor ?? anchor,
      published,
      selected?.authorityVersion ?? 0,
    );
    // Migration keeps the source block/week records behind the V1 write fence.
    // Stable graph keys encode their IDs; use these labels only on the migrated
    // publication, never interpret similarly named native-authored keys.
    const migration = snapshot.revisions.some(
      (r) => r.kind === "publish" && r.after_state?.migrationPublication,
    );
    if (migration) {
      const blocks = new Map(
        db
          .findRecordsByFilter("paideuo_blocks", "program = {:programId}", "id", 0, 0, {
            programId,
          })
          .map((row) => ["legacy-block-" + row.id, row.getString("name")]),
      );
      const weeks = new Map(
        db
          .findRecordsByFilter(
            "paideuo_program_weeks",
            "block.program = {:programId}",
            "id",
            0,
            0,
            { programId },
          )
          .map((row) => [
            "legacy-week-" + row.id,
            {
              label: row.getString("label"),
              position: row.getInt("position"),
            },
          ]),
      );
      for (const cycle of result.cycles) {
        const week = weeks.get(cycle.cycleName);
        if (blocks.has(cycle.phaseName)) cycle.phaseName = blocks.get(cycle.phaseName);
        if (week) cycle.cycleName = week.label || "Week " + week.position;
      }
    }
    if (structure) {
      const definitions = new Map(structure.model.cycles.map((c) => [c.key, c]));
      const instances = new Map(structure.model.instances.map((i) => [i.key, i]));
      for (const c of result.cycles) {
        const phase = instances.get(c.phaseKey);
        const definition = phase && definitions.get(phase.cycleKey);
        if (definition && typeof definition.objectives?.[0] === "string") {
          c.phaseName = definition.objectives[0];
          c.cycleName = c.phaseName;
        }
      }
    } else if (phaseNames)
      for (const c of result.cycles)
        if (c.phaseName && phaseNames.has(c.phaseName)) {
          c.phaseName = phaseNames.get(c.phaseName);
          c.cycleName = c.phaseName;
        }
    return result;
  } catch {
    fail();
  }
};
const workspace = (db, programId, owner, published) => {
  const selected = selectedPublication(db, programId, owner);
  if (selected && !same(selected.plan, published)) fail();
  return buildWorkspace(db, programId, owner, published, selected);
};
// Internal read path only: selection was verified by the native reader in
// this same transaction. Never pass a client snapshot or reuse across requests.
const fromVerifiedSelection = (db, programId, owner, selected) => {
  if (selected?.basis.programId !== programId || selected.basis.ownerId !== owner) fail();
  return buildWorkspace(db, programId, owner, selected.plan, selected);
};
const read = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  let result;
  event.app.runInTransaction((db) => {
    const selected = selectedPublication(db, programId, owner);
    const published =
      selected?.plan ??
      require("./program-model-v2-published-consumer.cjs").inventory(db, programId, owner);
    result = buildWorkspace(db, programId, owner, published, selected);
  });
  return event.json(200, result);
};
module.exports = { build, read, workspace, fromVerifiedSelection };

