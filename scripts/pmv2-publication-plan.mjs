import { createHash } from "node:crypto";
import domain from "../services/backend/pb_hooks/program-model-v2-domain.cjs";
import projection from "../services/backend/pb_hooks/program-model-v2-projection.cjs";
import compositionPreview from "../services/backend/pb_hooks/program-model-v2-composition-preview.cjs";
import publication from "../services/backend/pb_hooks/program-model-v2-publication-preflight.cjs";
const { serialize } = domain;
const { projectSchedule, addCivilDays } = projection;
const { previewComposition } = compositionPreview;
const { publicationPreflight } = publication;
const assert = (ok, message) => {
  if (!ok) throw Error(message);
};
const hash = (x) => createHash("sha256").update(serialize(x)).digest("hex");
const sortId = (a, b) => a.identity.localeCompare(b.identity);
const disabled = {
  importable: false,
  executionEnabled: false,
  completionEnabled: false,
  offlineSyncAuthority: "unverified",
  parityVerified: false,
  productionCutoverAllowed: false,
};
const countBy = (values, key) =>
  Object.fromEntries(
    [
      ...values.reduce((m, v) => {
        const k = key(v);
        m.set(k, (m.get(k) ?? 0) + 1);
        return m;
      }, new Map()),
    ].sort(([a], [b]) => a.localeCompare(b)),
  );
const ruleKey = (track, rule) => JSON.stringify([track, rule]);

// No synthetic staging ID or receipt is created. Use real authoring projection,
// then reconcile each claim by its exact current source rule, not date/title.
export const buildPublicationReconciliation = (fresh, payload) => {
  const schedule = fresh.source.schedule[0].row;
  const model = payload.model;
  const root = model.instances.filter((i) => !i.parentKey);
  assert(
    root.length === 1 && root[0].startRelativeDay === 1,
    "Invalid migration projection range.",
  );
  const end = addCivilDays(schedule.start_date, root[0].endRelativeDayExclusive - 2);
  const program = {
    key: payload.programId,
    startLocalDate: schedule.start_date,
    endLocalDate: end,
    timezone: schedule.timezone,
  };
  const plan = projectSchedule({ program, model });
  const projected = plan.prescriptionContributions;
  const byRule = new Map(),
    seen = new Set();
  for (const c of projected) {
    assert(!seen.has(c.identity), "Duplicate projected contribution identity.");
    seen.add(c.identity);
    const key = ruleKey(c.trackKey, c.sourceRuleKey);
    const list = byRule.get(key) ?? [];
    list.push(c);
    byRule.set(key, list);
  }
  const claims = new Map(payload.identityClaims.map((c) => [c.id, c]));
  assert(
    claims.size === payload.occurrences.length && claims.size === payload.identityClaims.length,
    "Incomplete identity claims.",
  );
  const used = new Set(),
    rows = [],
    standalone = [];
  for (const o of payload.occurrences) {
    const m = o.mapping,
      claim = claims.get(m.sourceId),
      snapshot = JSON.parse(o.source.row.prescription_snapshot);
    assert(claim && claim.sourceHash === m.sourceHash, "Missing verified identity claim.");
    const matches = o.current?.trackKey
      ? (byRule.get(ruleKey(o.current.trackKey, o.current.ruleKey)) ?? [])
      : [];
    assert(matches.length <= 1, "Ambiguous projection for legacy source rule.");
    const c = matches[0] ?? null;
    if (c) {
      assert(!used.has(c.identity), "Projected contribution claimed twice.");
      used.add(c.identity);
    }
    const snapshotEqual = c ? serialize(c.prescriptionSnapshot) === serialize(snapshot) : null;
    const dateEqual = c ? c.plannedLocalDate === m.plannedLocalDate : null;
    const reasons = [];
    let disposition;
    if (claim.disposition === "deleted" || claim.disposition === "skipped")
      disposition = "suppress_" + claim.disposition;
    else if (claim.disposition === "completed") disposition = "preserve_completed";
    else if (!o.current) disposition = "review_removed_source";
    else if (snapshot.sessionType === "rest" && o.current.disposition === "explicit_rest")
      disposition = "preserve_rest";
    else if (snapshot.sessionType === "rest" || o.current.disposition === "explicit_rest")
      disposition = "review_rest_type_change";
    else if (!c) disposition = "review_missing_projection";
    else {
      if (o.source.row.manually_moved === 1 || o.source.row.manually_edited === 1)
        reasons.push("legacy_manual_override");
      if (!snapshotEqual) reasons.push("snapshot_differs");
      if (!dateEqual) reasons.push("planned_date_differs");
      if (c.originalLocalDate !== o.current.projectedDate) reasons.push("source_rule_date_differs");
      if (claim.links.length) reasons.push("existing_legacy_evidence");
      disposition = reasons.length ? "review_planned_workout" : "matched_planned_workout";
      if (!reasons.length) standalone.push(c);
    }
    const components = Array.isArray(snapshot.components) ? snapshot.components : [];
    const componentKeys = components.map((c) =>
      typeof c?.key === "string" && c.key ? c.key : null,
    );
    const componentInventoryVerified =
      Array.isArray(snapshot.components) &&
      componentKeys.every(Boolean) &&
      new Set(componentKeys).size === componentKeys.length;
    rows.push({
      identity: claim.id,
      sourceHash: m.sourceHash,
      legacyState: claim.disposition,
      disposition,
      reasons,
      legacyComponentKeys: componentKeys,
      componentInventoryVerified,
      originalLocalDate: m.originalLocalDate,
      plannedLocalDate: m.plannedLocalDate,
      archivedSnapshotHash: hash(snapshot),
      projectedIdentity: c?.identity ?? null,
      projectedLocalDate: c?.plannedLocalDate ?? null,
      projectedSnapshotHash: c ? hash(c.prescriptionSnapshot) : null,
      snapshotEqual,
      dateEqual,
      evidenceLinkCount: claim.links.length,
    });
  }
  rows.sort(sortId);
  const unmatched = projected
    .filter((c) => !used.has(c.identity))
    .map((c) => ({
      identity: c.identity,
      trackKey: c.trackKey,
      sourceRuleKey: c.sourceRuleKey,
      plannedLocalDate: c.plannedLocalDate,
      snapshotHash: hash(c.prescriptionSnapshot),
    }))
    .sort(sortId);
  // V1 scheduled sessions are independent workouts. Standalone bindings here
  // are hypothetical read-only inputs to the real publication preflight, never
  // persisted as configured composition. No capacity/equipment is invented.
  const bindings = standalone.map((c) => ({
    contributionIdentity: c.identity,
    mode: "standalone",
    required: c.prescriptionSnapshot.optional !== true,
    order: 0,
  }));
  const selectedPlan = { ...plan, prescriptionContributions: standalone };
  const composition = previewComposition({
    model,
    plan: selectedPlan,
    programStartLocalDate: program.startLocalDate,
    availability: null,
    storedBindings: bindings,
    revision: null,
  });
  const preflight = publicationPreflight({
    composition,
    projection: selectedPlan,
    anchor: null,
    programStatus: fresh.source.program[0].row.status,
    existingSchedule: true,
    existingLegacyIdentityClaims: payload.identityClaims,
  });
  const byProjected = new Map(
    rows.filter((r) => r.projectedIdentity).map((r) => [r.projectedIdentity, r]),
  );
  const candidates = preflight.candidates.map((c) => {
    const r = byProjected.get(c.hostIdentity);
    assert(
      r?.disposition === "matched_planned_workout" &&
        c.members.length === 1 &&
        c.members[0].contributionIdentity === r.projectedIdentity,
      "Unmatched hypothetical publication candidate.",
    );
    return {
      legacyExecutionId: r.identity,
      logicalKey: c.logicalKey,
      hostIdentity: c.hostIdentity,
      plannedLocalDate: c.plannedLocalDate,
      timezone: program.timezone,
      memberKey: "v2-member:" + c.members[0].contributionIdentity,
      member: c.members[0],
    };
  });
  assert(
    candidates.length === standalone.length && !preflight.ready,
    "Publication reconciliation cannot grant authority.",
  );
  return {
    schemaVersion: 1,
    kind: "pmv2_legacy_publication_reconciliation_plan",
    programId: payload.programId,
    ledgerHash: payload.ledgerHash,
    identityClaimHash: hash(payload.identityClaims),
    program,
    rows,
    unmatched,
    candidates,
    projectionDiagnostics: {
      conflicts: countBy(plan.conflicts, (x) => x.code),
      unknown: countBy(plan.unknown, (x) => x.code),
    },
    preflightDiagnostics: {
      conflicts: countBy(preflight.conflicts, (x) => x.code),
      unknown: countBy(preflight.unknown, (x) => x.code),
    },
    publicationReady: false,
    ...disabled,
  };
};
