/* oxlint-disable import/no-commonjs */
const { serialize } = require("./program-model-v2-domain.cjs");

// Read-only publication preflight. Logical execution keys are stable source
// coordinates, NOT PocketBase IDs. A confirm transaction must assign and
// persist actual execution IDs exactly once.
const publicationPreflight = ({
  composition,
  projection,
  anchor,
  programStatus,
  existingCompositions = [],
  existingExecutionStaging = [],
  existingExecutionReservations = [],
  existingPublishedExecutions = [],
  existingLegacyIdentityClaims = [],
  existingSchedule = false,
}) => {
  if (
    !composition ||
    !projection ||
    !Array.isArray(projection.prescriptionContributions) ||
    !Array.isArray(composition.workouts) ||
    !Array.isArray(existingCompositions) ||
    !Array.isArray(existingExecutionStaging) ||
    !Array.isArray(existingExecutionReservations) ||
    !Array.isArray(existingPublishedExecutions) ||
    !Array.isArray(existingLegacyIdentityClaims)
  )
    throw Error("Invalid publication preflight input");
  const conflicts = [],
    unknown = [];
  const block = (code, details = {}) => conflicts.push({ code, severity: "hard", ...details });
  const unresolved = (code, details = {}) =>
    unknown.push({ code, severity: "unknown", ...details });
  if (!anchor || !anchor.startLocalDate || !anchor.endLocalDate || !anchor.timezone)
    block("authoritative_anchor_required");
  if (!["draft", "active"].includes(programStatus)) block("program_not_editable");
  if (existingSchedule) block("existing_calendar_schedule_requires_cutover");
  if (existingCompositions.length) block("existing_v2_compositions_require_reconciliation");
  if (existingExecutionStaging.length) block("existing_execution_staging_requires_reconciliation");
  if (existingExecutionReservations.length) block("execution_identities_already_reserved");
  if (existingPublishedExecutions.length) block("already_published");
  if (existingLegacyIdentityClaims.length) block("legacy_identity_claims_require_reconciliation");
  if (!composition.revision || composition.status !== "configured")
    block("composition_revision_required");
  if (!composition.ready) block("composition_not_ready");
  if ((composition.conflicts ?? []).length) block("composition_has_conflicts");
  if ((composition.unknown ?? []).length) unresolved("composition_has_unknowns");
  if ((projection.conflicts ?? []).length) block("projection_has_conflicts");
  if ((projection.unknown ?? []).length) unresolved("projection_has_unknowns");

  const source = new Map();
  for (const c of projection.prescriptionContributions) {
    if (typeof c.identity !== "string" || source.has(c.identity))
      throw Error("Duplicate or invalid source contribution identity");
    source.set(c.identity, c);
  }
  const used = new Set(),
    hostKeys = new Set(),
    candidates = [];
  for (const workout of composition.workouts) {
    const host = workout.hostIdentity;
    if (typeof host !== "string" || !source.has(host))
      throw Error("Composition contains an unknown host");
    if (hostKeys.has(host)) throw Error("Duplicate composed host");
    hostKeys.add(host);
    const date = workout.plannedLocalDate;
    const hostSource = source.get(host);
    if (hostSource.persistedPlannedLocalDate && hostSource.persistedPlannedLocalDate !== date)
      block("host_date_differs_from_persisted_draft", { hostIdentity: host });
    if (!Array.isArray(workout.members) || !workout.members.length)
      block("empty_composed_workout", { hostIdentity: host });
    const members = [];
    for (const member of workout.members ?? []) {
      const src = source.get(member.contributionIdentity);
      if (!src || used.has(member.contributionIdentity))
        throw Error("Missing or multiply composed source contribution");
      used.add(member.contributionIdentity);
      if (src.persistedPlannedLocalDate && src.persistedPlannedLocalDate !== date)
        block("member_date_differs_from_persisted_draft", {
          hostIdentity: host,
          contributionIdentity: member.contributionIdentity,
        });
      if (!src.prescriptionSnapshot || !Number.isSafeInteger(src.prescriptionVersion))
        block("missing_versioned_prescription_snapshot", {
          contributionIdentity: member.contributionIdentity,
        });
      members.push({
        contributionIdentity: src.identity,
        trackKey: src.trackKey,
        sourceRuleKey: src.sourceRuleKey,
        recurrenceOrdinal: src.recurrenceOrdinal,
        prescriptionVersion: src.prescriptionVersion,
        prescriptionSnapshot: src.prescriptionSnapshot,
        order: member.order,
        required: member.required,
        durationMinutes: member.durationMinutes,
        equipment: member.equipment,
      });
    }
    candidates.push({
      // Immutable candidate snapshots are inputs to a future single-use
      // audited staging transaction, never sufficient to enable publication.
      // Stable logical identity, not a generated execution record ID.
      logicalKey: "v2-host:" + host,
      hostIdentity: host,
      plannedLocalDate: date,
      timezone: anchor?.timezone ?? null,
      windowKey: workout.windowKey ?? null,
      members,
    });
  }
  for (const identity of source.keys()) {
    if (!used.has(identity)) unresolved("source_not_composed", { contributionIdentity: identity });
  }
  // The draft source snapshot is authoritative. No published execution ID
  // or result is fabricated at preview time.
  candidates.sort(
    (a, b) =>
      a.plannedLocalDate.localeCompare(b.plannedLocalDate) ||
      a.logicalKey.localeCompare(b.logicalKey),
  );
  conflicts.sort((a, b) => serialize(a).localeCompare(serialize(b)));
  unknown.sort((a, b) => serialize(a).localeCompare(serialize(b)));
  return {
    status: "preflight",
    commitEnabled: false,
    ready: conflicts.length === 0 && unknown.length === 0,
    candidates,
    conflicts,
    unknown,
  };
};
module.exports = { publicationPreflight };
