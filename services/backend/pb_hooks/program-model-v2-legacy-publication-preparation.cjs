/* oxlint-disable import/no-commonjs */
// Pure record derivation shared by the offline migration and independent SQL
// readback. This is not an API or an execution authorization mechanism.
const { serialize } = require("./program-model-v2-domain.cjs");
const { projectSchedule, addCivilDays } = require("./program-model-v2-projection.cjs");
const { previewComposition } = require("./program-model-v2-composition-preview.cjs");
const { publicationPreflight } = require("./program-model-v2-publication-preflight.cjs");
const assert = (ok, message) => {
  if (!ok) throw Error(message);
};
const same = (a, b) => serialize(a) === serialize(b);
const countBy = (items) => {
  const counts = {};
  for (const item of items) counts[item.code] = (counts[item.code] ?? 0) + 1;
  return counts;
};

const preparationRecords = (payload, schedule, programStatus, hash) => {
  const {
    programId,
    owner,
    model,
    ledgerHash,
    identityClaims,
    publicationPlan: plan,
    publicationPlanHash: planHash,
  } = payload;
  assert(
    plan && /^[a-f0-9]{64}$/.test(planHash) && hash(plan) === planHash,
    "Publication reconciliation hash mismatch.",
  );
  assert(
    plan.kind === "pmv2_legacy_publication_reconciliation_plan" &&
      plan.schemaVersion === 1 &&
      plan.programId === programId &&
      plan.ledgerHash === ledgerHash &&
      Array.isArray(identityClaims) &&
      identityClaims.length > 0 &&
      plan.identityClaimHash === hash(identityClaims) &&
      plan.publicationReady === false &&
      plan.productionCutoverAllowed === false,
    "Unverified legacy publication plan.",
  );
  assert(["active", "draft"].includes(programStatus), "Program is not editable.");
  assert(
    plan.unmatched.length === 0 &&
      !Object.keys(plan.projectionDiagnostics.conflicts).length &&
      !Object.keys(plan.projectionDiagnostics.unknown).length,
    "Unresolved legacy projection.",
  );
  const permitted = new Set([
    "matched_planned_workout",
    "preserve_completed",
    "preserve_rest",
    "suppress_skipped",
    "suppress_deleted",
  ]);
  const claims = new Map(identityClaims.map((c) => [c.id, c]));
  assert(
    claims.size === identityClaims.length &&
      plan.rows.length === claims.size &&
      new Set(plan.rows.map((r) => r.identity)).size === claims.size,
    "Incomplete legacy dispositions.",
  );
  for (const row of plan.rows) {
    const claim = claims.get(row.identity);
    assert(
      claim &&
        row.sourceHash === claim.sourceHash &&
        row.legacyState === claim.disposition &&
        permitted.has(row.disposition) &&
        row.componentInventoryVerified &&
        row.reasons.length === 0,
      "Unresolved legacy identity or component inventory.",
    );
    const expected = {
      preserve_completed: "completed",
      preserve_rest: "planned",
      suppress_skipped: "skipped",
      suppress_deleted: "deleted",
      matched_planned_workout: "planned",
    };
    assert(claim.disposition === expected[row.disposition], "Legacy disposition state mismatch.");
  }
  const roots = model.instances.filter((i) => !i.parentKey);
  assert(
    roots.length === 1 && roots[0].startRelativeDay === 1 && model.timezone === schedule.timezone,
    "Invalid source anchor.",
  );
  const program = {
    key: programId,
    startLocalDate: schedule.start_date,
    endLocalDate: addCivilDays(schedule.start_date, roots[0].endRelativeDayExclusive - 2),
    timezone: schedule.timezone,
  };
  assert(same(program, plan.program), "Source schedule anchor differs from reconciled range.");
  const projection = projectSchedule({ program, model });
  const source = new Map(projection.prescriptionContributions.map((c) => [c.identity, c]));
  const matched = plan.rows.filter((r) => r.disposition === "matched_planned_workout");
  assert(matched.length > 0, "No matched planned workouts to prepare.");
  const matchedByIdentity = new Map(matched.map((r) => [r.projectedIdentity, r]));
  assert(
    matchedByIdentity.size === matched.length &&
      plan.candidates.length === matched.length &&
      new Set(plan.candidates.map((c) => c.hostIdentity)).size === matched.length,
    "Incomplete matched candidate inventory.",
  );
  const bindings = plan.candidates
    .map((c) => {
      const r = matchedByIdentity.get(c.hostIdentity),
        src = source.get(c.hostIdentity);
      assert(
        r &&
          src &&
          r.identity === c.legacyExecutionId &&
          r.dateEqual &&
          r.snapshotEqual &&
          r.evidenceLinkCount === 0 &&
          claims.get(r.identity).links.length === 0 &&
          c.plannedLocalDate === src.plannedLocalDate &&
          c.timezone === program.timezone &&
          c.logicalKey === "v2-host:" + src.identity &&
          c.memberKey === "v2-member:" + src.identity &&
          c.member.contributionIdentity === src.identity &&
          hash(src.prescriptionSnapshot) === r.archivedSnapshotHash &&
          same(c.member.prescriptionSnapshot, src.prescriptionSnapshot),
        "Legacy candidate mismatch.",
      );
      return {
        contributionIdentity: src.identity,
        mode: "standalone",
        required: src.prescriptionSnapshot.optional !== true,
        order: 0,
      };
    })
    .sort((a, b) => a.contributionIdentity.localeCompare(b.contributionIdentity));
  const anchorInput = {
    startLocalDate: program.startLocalDate,
    endLocalDate: program.endLocalDate,
    timezone: program.timezone,
    operationId: "pmv2-anchor-" + planHash,
  };
  const anchor = {
    owner,
    program: programId,
    start_local_date: anchorInput.startLocalDate,
    end_local_date: anchorInput.endLocalDate,
    timezone: anchorInput.timezone,
    revision: 1,
    operation_id: anchorInput.operationId,
    request_hash: hash(anchorInput),
  };
  const common = {
    model,
    programStartLocalDate: program.startLocalDate,
    availability: null,
    storedBindings: bindings,
    revision: 1,
  };
  const full = previewComposition({ ...common, plan: projection });
  const selected = {
    ...projection,
    prescriptionContributions: projection.prescriptionContributions.filter((c) =>
      matchedByIdentity.has(c.identity),
    ),
  };
  const composition = previewComposition({ ...common, plan: selected });
  assert(
    !full.conflicts.length && !composition.conflicts.length,
    "Composition conflicts require review.",
  );
  const preflight = publicationPreflight({
    composition,
    projection: selected,
    anchor: anchorInput,
    programStatus,
    existingSchedule: true,
    existingLegacyIdentityClaims: identityClaims,
  });
  assert(
    !preflight.ready &&
      !preflight.commitEnabled &&
      preflight.candidates.length === matched.length &&
      preflight.conflicts.some((c) => c.code === "existing_calendar_schedule_requires_cutover") &&
      preflight.conflicts.some((c) => c.code === "legacy_identity_claims_require_reconciliation"),
    "Legacy publication authority must stay disabled.",
  );
  const candidateMap = new Map(plan.candidates.map((c) => [c.hostIdentity, c]));
  for (const c of preflight.candidates) {
    const prior = candidateMap.get(c.hostIdentity);
    assert(
      prior && c.members.length === 1 && same(c.members[0], prior.member),
      "Recomposed legacy candidate differs from reviewed plan.",
    );
  }
  const compositionInput = {
    operationId: "pmv2-composition-" + planHash,
    expectedRevision: 0,
    bindings,
  };
  const evidence = {
    ledgerHash,
    identityClaimHash: plan.identityClaimHash,
    reconciliationPlanHash: planHash,
    dispositions: plan.rows.map((r) => ({
      identity: r.identity,
      disposition: r.disposition,
      projectedIdentity: r.projectedIdentity,
    })),
    candidates: plan.candidates.map((c) => ({
      legacyExecutionId: c.legacyExecutionId,
      logicalKey: c.logicalKey,
      memberKey: c.memberKey,
      hostIdentity: c.hostIdentity,
    })),
  };
  const result = {
    programId,
    revision: 1,
    bindings,
    assessment: {
      ready: full.ready,
      conflicts: full.conflicts,
      unknown: full.unknown,
      warnings: full.warnings,
    },
    publishEnabled: false,
  };
  const receipt = {
    owner,
    program: programId,
    operation_id: compositionInput.operationId,
    request_hash: hash({ input: compositionInput, evidence }),
    kind: "composition_edit",
    reason: "Offline legacy publication preparation",
    before_state: { programId, revision: 0, bindings: [] },
    after_state: { result, migrationEvidence: evidence },
    affected_ids: bindings.map((b) => b.contributionIdentity),
  };
  return {
    anchor,
    bindings: { owner, program: programId, revision: 1, bindings },
    receipt,
    report: {
      scheduleAnchorPersisted: true,
      compositionBindingsPersisted: true,
      compositionBindingCount: bindings.length,
      reconciliationPlanHash: planHash,
      publicationPreparationHash: hash({ anchor, bindings, receipt }),
      migrationCompositionDiagnostics: {
        conflicts: countBy(composition.conflicts),
        unknown: countBy(composition.unknown),
      },
      preflightDiagnostics: {
        conflicts: countBy(preflight.conflicts),
        unknown: countBy(preflight.unknown),
      },
      publicationReady: false,
    },
  };
};
module.exports = { preparationRecords };
