/* oxlint-disable import/no-commonjs */
// A relative-day prescription and a track contribution are distinct
// entities. Only an explicit {trackKey,ruleKey} binding connects them.
const key = (v) => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(v);
const validateRelativeDayBindings = (model) => {
  const byTrack = new Map((model.tracks ?? []).map((t) => [t.key, t]));
  const duplicate = new Set();
  for (const day of model.relativeDays ?? []) {
    for (const p of day.prescriptions ?? []) {
      if (p.type !== "workout") {
        if (p.binding !== undefined)
          throw new Error("Only workout prescriptions may bind to programming tracks");
        continue;
      }
      // Older additive V2 drafts may contain unbound prescriptions. Preserve
      // the draft, but make every unresolved workout a hard preview conflict.
      if (p.binding === undefined) continue;
      const binding = p.binding;
      if (
        !binding ||
        typeof binding !== "object" ||
        Array.isArray(binding) ||
        Object.keys(binding).some(
          (k) => !["ruleKey", "trackKey", "variants", "activeOrdinals"].includes(k),
        ) ||
        !key(binding.trackKey) ||
        !key(binding.ruleKey)
      ) {
        throw new Error("Relative-day workout requires a typed track/rule binding");
      }
      const track = byTrack.get(binding.trackKey);
      if (
        !track ||
        track.temporalBasis !== "cycle_relative" ||
        track.scopeCycleKey !== day.cycleKey
      ) {
        throw new Error(
          "Relative-day binding must reference a cycle-relative track scoped to its cycle",
        );
      }
      const trackRules = track.prescriptionRules ?? [];
      const selectsDay = (ruleKey) => {
        const rule = trackRules.find((r) => r.key === ruleKey);
        if (
          !rule ||
          rule.when?.dayIndex !== day.dayIndex ||
          !track.recurrence?.dayIndices?.includes(day.dayIndex)
        ) {
          throw new Error(
            "Relative-day binding must reference a rule selecting that exact cycle day",
          );
        }
        return rule;
      };
      const baseRule = selectsDay(binding.ruleKey);
      // An explicit selection must match the exact rule and real cycle
      // ordinals. Missing or forged bindings still fail closed.
      if (Object.hasOwn(binding, "activeOrdinals")) {
        const active = binding.activeOrdinals;
        const ordinals = new Set(
          (model.instances ?? []).filter((i) => i.cycleKey === day.cycleKey).map((i) => i.ordinal),
        );
        if (
          !Array.isArray(active) ||
          !active.length ||
          active.some((n) => !Number.isSafeInteger(n) || n < 1 || !ordinals.has(n)) ||
          new Set(active).size !== active.length ||
          binding.variants !== undefined ||
          !Array.isArray(baseRule.when?.ordinals) ||
          baseRule.when.ordinals.length !== active.length ||
          !active.every((n) => baseRule.when.ordinals.includes(n))
        ) {
          throw new Error(
            "Relative-day active ordinals must match the selected rule and cycle instances",
          );
        }
      }
      const variants = binding.variants ?? [];
      if (!Array.isArray(variants)) throw new Error("Relative-day variants must be an array");
      const variantOrdinals = new Set();
      const claimedRules = [binding.ruleKey];
      for (const variant of variants) {
        if (
          !variant ||
          typeof variant !== "object" ||
          Array.isArray(variant) ||
          Object.keys(variant).sort().join(",") !== "ordinals,ruleKey" ||
          !key(variant.ruleKey) ||
          variant.ruleKey === binding.ruleKey ||
          !Array.isArray(variant.ordinals) ||
          variant.ordinals.length === 0 ||
          !variant.ordinals.every((n) => Number.isSafeInteger(n) && n > 0)
        ) {
          throw new Error("Invalid relative-day ordinal variant");
        }
        const rule = selectsDay(variant.ruleKey);
        if (!variant.ordinals.every((n) => rule.when?.ordinals?.includes(n))) {
          throw new Error("Variant rule must explicitly select its configured recurrence ordinals");
        }
        for (const ordinal of variant.ordinals) {
          if (variantOrdinals.has(ordinal))
            throw new Error("Overlapping relative-day variant ordinals");
          variantOrdinals.add(ordinal);
        }
        claimedRules.push(variant.ruleKey);
      }
      for (const ruleKey of claimedRules) {
        const identity = day.cycleKey + ":" + day.dayIndex + ":" + binding.trackKey + ":" + ruleKey;
        if (duplicate.has(identity)) {
          throw new Error(
            "Two relative-day prescriptions cannot claim the same track rule on one day",
          );
        }
        duplicate.add(identity);
      }
    }
  }
  return true;
};

const reconcileRelativeDays = ({ model, contributions, range, programStartLocalDate }) => {
  validateRelativeDayBindings(model);
  const byDate = (date, offset) => {
    const ms = Date.parse(date + "T00:00:00.000Z");
    return new Date(ms + offset * 86400000).toISOString().slice(0, 10);
  };
  const indices = new Map();
  for (const contribution of contributions) {
    const id = [
      contribution.cycleInstanceKey,
      contribution.relativeDayIndex,
      contribution.trackKey,
      contribution.sourceRuleKey,
    ].join("|");
    if (!indices.has(id)) indices.set(id, []);
    indices.get(id).push(contribution);
  }
  const conflicts = [],
    bindings = [];
  for (const day of model.relativeDays ?? []) {
    const instances = (model.instances ?? []).filter((i) => i.cycleKey === day.cycleKey);
    for (const instance of instances) {
      const date = byDate(programStartLocalDate, instance.startRelativeDay + day.dayIndex - 2);
      if (date < range.start || date > range.end) continue;
      for (const p of day.prescriptions ?? []) {
        if (p.type !== "workout") continue;
        const common = {
          cycleKey: day.cycleKey,
          dayIndex: day.dayIndex,
          instanceKey: instance.key,
          relativePrescriptionKey: p.key,
          date,
        };
        if (!p.binding) {
          conflicts.push({
            code: "unbound_relative_day_prescription",
            severity: "hard",
            ...common,
          });
          continue;
        }
        if (p.binding.activeOrdinals && !p.binding.activeOrdinals.includes(instance.ordinal))
          continue;
        const variant = (p.binding.variants ?? []).find((v) =>
          v.ordinals.includes(instance.ordinal),
        );
        const selectedRuleKey = variant?.ruleKey ?? p.binding.ruleKey;
        const matches =
          indices.get(
            [instance.key, day.dayIndex, p.binding.trackKey, selectedRuleKey].join("|"),
          ) ?? [];
        if (matches.length !== 1) {
          conflicts.push({
            code:
              matches.length === 0 ? "missing_bound_contribution" : "ambiguous_bound_contribution",
            severity: "hard",
            ...common,
            trackKey: p.binding.trackKey,
            sourceRuleKey: selectedRuleKey,
            matchedContributions: matches.length,
          });
          continue;
        }
        const contribution = matches[0];
        if (contribution.originalLocalDate !== date) {
          conflicts.push({
            code: "relative_day_source_date_mismatch",
            severity: "hard",
            ...common,
            contributionIdentity: contribution.identity,
            projectedDate: contribution.originalLocalDate,
          });
          continue;
        }
        bindings.push({
          ...common,
          trackKey: p.binding.trackKey,
          sourceRuleKey: selectedRuleKey,
          contributionIdentity: contribution.identity,
          prescriptionVersion: contribution.prescriptionVersion,
        });
      }
    }
  }
  const stable = (a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b));
  conflicts.sort(stable);
  bindings.sort(stable);
  return { bindings, conflicts };
};
module.exports = { validateRelativeDayBindings, reconcileRelativeDays };
