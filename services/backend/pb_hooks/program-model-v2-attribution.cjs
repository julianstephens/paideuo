/* oxlint-disable import/no-commonjs */
const { validatePlacementConstraints } = require("./program-model-v2-constraints.cjs");

const key = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(value);
const date = (value) =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value + "T00:00:00Z")) &&
  new Date(Date.parse(value + "T00:00:00Z")).toISOString().slice(0, 10) === value;

// Each rule selects one recurrence slot. Several rules may select the same
// slot and remain separate contributions; they must never be implicitly
// merged into an executable workout (#135).
const validatePrescriptionRules = (track) => {
  const rules = track.prescriptionRules ?? [];
  if (!Array.isArray(rules)) throw new Error("prescriptionRules must be an array");
  const seen = new Set();
  for (const rule of rules) {
    if (
      !rule ||
      typeof rule !== "object" ||
      Array.isArray(rule) ||
      !key(rule.key) ||
      seen.has(rule.key)
    )
      throw new Error("Duplicate or invalid prescription rule key");
    seen.add(rule.key);
    if (!Number.isSafeInteger(rule.version) || rule.version < 1) {
      throw new Error("Prescription rule version must be a positive integer");
    }
    if (!rule.snapshot || typeof rule.snapshot !== "object" || Array.isArray(rule.snapshot))
      throw new Error("Prescription snapshot must be an object");
    const when = rule.when;
    if (!when || typeof when !== "object" || Array.isArray(when)) {
      throw new Error("Prescription rule requires a typed slot selector");
    }
    const basis = track.temporalBasis;
    const slot =
      basis === "cycle_relative" ? "dayIndex" : basis === "calendar_relative" ? "weekday" : "date";
    if (Object.keys(when).some((k) => ![slot, "ordinals"].includes(k))) {
      throw new Error("Prescription selector is incompatible with track temporal basis");
    }
    if (basis === "cycle_relative") {
      if (
        !Number.isSafeInteger(when.dayIndex) ||
        !track.recurrence.dayIndices.includes(when.dayIndex)
      ) {
        throw new Error("Prescription dayIndex must select a recurrence day");
      }
    } else if (basis === "calendar_relative") {
      if (
        !Number.isSafeInteger(when.weekday) ||
        !track.recurrence.weekdays.includes(when.weekday)
      ) {
        throw new Error("Prescription weekday must select a recurrence weekday");
      }
    } else if (!date(when.date) || !track.recurrence.dates.includes(when.date)) {
      throw new Error("Prescription date must select a recurrence date");
    }
    if (
      when.ordinals != null &&
      (!Array.isArray(when.ordinals) ||
        when.ordinals.length === 0 ||
        new Set(when.ordinals).size !== when.ordinals.length ||
        !when.ordinals.every((n) => Number.isSafeInteger(n) && n > 0))
    ) {
      throw new Error("Invalid prescription recurrence ordinals");
    }
    if (
      rule.schedulingPolicy != null &&
      !["fixed", "sequential", "hybrid"].includes(rule.schedulingPolicy)
    ) {
      throw new Error("Invalid prescription rule scheduling policy");
    }
    validatePlacementConstraints(rule.constraints);
    if (rule.dependencies != null) {
      if (!Array.isArray(rule.dependencies)) throw new Error("Dependencies must be an array");
      for (const dep of rule.dependencies) {
        if (
          !dep ||
          typeof dep !== "object" ||
          Array.isArray(dep) ||
          !key(dep.beforeContributionIdentity) ||
          Object.keys(dep).some(
            (k) =>
              ![
                "beforeContributionIdentity",
                "minSeparationDays",
                "maxSeparationDays",
                "minRecoveryHours",
              ].includes(k),
          ) ||
          !Number.isSafeInteger(dep.minSeparationDays ?? 0) ||
          (dep.minSeparationDays ?? 0) < 0 ||
          (dep.maxSeparationDays != null &&
            (!Number.isSafeInteger(dep.maxSeparationDays) ||
              dep.maxSeparationDays < (dep.minSeparationDays ?? 0))) ||
          (dep.minRecoveryHours != null &&
            (!Number.isFinite(dep.minRecoveryHours) || dep.minRecoveryHours < 0))
        ) {
          throw new Error("Invalid explicit prescription dependency");
        }
      }
    }
  }
  return rules;
};
const matches = (rule, track, occurrence) => {
  const when = rule.when;
  if (when.ordinals && !when.ordinals.includes(occurrence.recurrenceOrdinal)) return false;
  if (track.temporalBasis === "cycle_relative")
    return when.dayIndex === occurrence.relativeDayIndex;
  if (track.temporalBasis === "calendar_relative") {
    const weekday =
      ((new Date(occurrence.originalLocalDate + "T00:00:00Z").getUTCDay() + 6) % 7) + 1;
    return when.weekday === weekday;
  }
  return when.date === occurrence.originalLocalDate;
};
const mergeConstraints = (base, override) => ({ ...(base ?? {}), ...(override ?? {}) });
const canonical = (value) => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical(value[k])]),
    );
  }
  return value;
};
const equalSnapshot = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

const attributeOccurrences = ({ model, occurrences, range }) => {
  const byTrack = new Map((model.tracks ?? []).map((t) => [t.key, t]));
  const persisted = new Map();
  const conflicts = [],
    unknown = [];
  for (const c of model.contributions ?? []) {
    const identity = c.trackKey + ":" + c.ruleKey + ":" + c.ordinal;
    if (persisted.has(identity)) throw new Error("Duplicate persisted contribution identity");
    persisted.set(identity, c);
  }
  const used = new Set(),
    contributions = [],
    perOccurrenceRules = {};
  for (const occurrence of occurrences) {
    const track = byTrack.get(occurrence.trackKey);
    if (!track) throw new Error("Projection refers to a missing programming track");
    const rules = validatePrescriptionRules(track);
    const matching = rules.filter((rule) => matches(rule, track, occurrence));
    const assigned = [];
    for (const rule of matching) {
      const identity = track.key + ":" + rule.key + ":" + occurrence.recurrenceOrdinal;
      if (used.has(identity)) {
        conflicts.push({
          code: "duplicate_projection_contribution",
          severity: "hard",
          occurrenceId: occurrence.identity,
          contributionIdentity: identity,
        });
        continue;
      }
      used.add(identity);
      const saved = persisted.get(identity);
      if (
        saved &&
        ((saved.cycleInstanceKey ?? null) !== (occurrence.cycleInstanceKey ?? null) ||
          (saved.relativeDayIndex ?? null) !== (occurrence.relativeDayIndex ?? null))
      ) {
        conflicts.push({
          code: "persisted_contribution_source_mismatch",
          severity: "hard",
          occurrenceId: occurrence.identity,
          contributionIdentity: identity,
        });
      }
      if (saved && saved.prescriptionVersion !== rule.version) {
        conflicts.push({
          code: "prescription_revision_requires_review",
          severity: "hard",
          occurrenceId: occurrence.identity,
          contributionIdentity: identity,
          storedVersion: saved.prescriptionVersion,
          proposedVersion: rule.version,
        });
      }
      if (
        saved &&
        saved.prescriptionVersion === rule.version &&
        !equalSnapshot(saved.prescriptionSnapshot, rule.snapshot)
      ) {
        conflicts.push({
          code: "snapshot_changed_without_version_increment",
          severity: "hard",
          occurrenceId: occurrence.identity,
          contributionIdentity: identity,
        });
      }
      if (saved?.originalLocalDate && saved.originalLocalDate !== occurrence.originalLocalDate) {
        conflicts.push({
          code: "original_date_lineage_requires_review",
          severity: "hard",
          occurrenceId: occurrence.identity,
          contributionIdentity: identity,
          originalLocalDate: saved.originalLocalDate,
          projectedSourceDate: occurrence.originalLocalDate,
        });
      }
      const metadata = {
        identity,
        occurrenceId: occurrence.identity,
        trackKey: track.key,
        sourceRuleKey: rule.key,
        recurrenceOrdinal: occurrence.recurrenceOrdinal,
        cycleInstanceKey: occurrence.cycleInstanceKey,
        relativeDayIndex: occurrence.relativeDayIndex,
        prescriptionVersion: rule.version,
        // Persisted evidence wins as source history. Changing the authored
        // rule never rewrites its stored prescription snapshot.
        prescriptionSnapshot: saved?.prescriptionSnapshot ?? rule.snapshot,
        authoredSnapshot: rule.snapshot,
        persistedContributionId: saved?.persistedId ?? null,
        originalLocalDate: occurrence.originalLocalDate,
        plannedLocalDate: occurrence.plannedLocalDate,
        persistedOriginalLocalDate: saved?.originalLocalDate ?? null,
        persistedPlannedLocalDate: saved?.plannedLocalDate ?? null,
        schedulingPolicy: rule.schedulingPolicy ?? occurrence.schedulingPolicy,
        constraints: mergeConstraints(track.constraints, rule.constraints),
        dependencies: (rule.dependencies ?? []).map((dep) => ({ ...dep })),
      };
      if (saved?.plannedLocalDate && saved.plannedLocalDate !== occurrence.plannedLocalDate) {
        unknown.push({
          code: "persisted_placement_differs_from_projection",
          severity: "unknown",
          contributionIdentity: identity,
          occurrenceId: occurrence.identity,
          persistedDate: saved.plannedLocalDate,
          projectedDate: occurrence.plannedLocalDate,
        });
      }
      assigned.push(metadata);
      contributions.push(metadata);
    }
    perOccurrenceRules[occurrence.identity] = assigned;
    // A track may declare an unprescribed day; do not invent an executable
    // session from the recurrence alone.
    if (matching.length === 0 && rules.length > 0) {
      unknown.push({
        code: "unattributed_recurrence",
        severity: "unknown",
        occurrenceId: occurrence.identity,
        trackKey: track.key,
      });
    }
  }
  for (const [identity, saved] of persisted) {
    if (used.has(identity)) continue;
    // Other future/historical dates may be outside a deliberately truncated
    // projection horizon. Do not label those as broken.
    const dated = saved.originalLocalDate ?? saved.plannedLocalDate;
    if (dated && (dated < range.start || dated > range.end)) continue;
    unknown.push({
      code: "unmatched_persisted_contribution",
      severity: "unknown",
      contributionIdentity: identity,
      trackKey: saved.trackKey,
    });
  }
  conflicts.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  unknown.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return { contributions, perOccurrenceRules, conflicts, unknown };
};
module.exports = { validatePrescriptionRules, attributeOccurrences };
