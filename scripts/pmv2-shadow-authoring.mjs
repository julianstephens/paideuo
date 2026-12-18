import domain from "../services/backend/pb_hooks/program-model-v2-domain.cjs";
import prescriptionFields from "../services/backend/pb_hooks/prescription-fields.cjs";

const { serialize, validateModelGraph } = domain;
const { presentComponent } = prescriptionFields;

const id = (v) => typeof v === "string" && /^[A-Za-z0-9]{15}$/.test(v);

const assert = (ok, message) => {
  if (!ok) throw Error(message);
};

const types = new Set([
  "climbing",
  "strength",
  "conditioning",
  "mobility",
  "other",
  "rest",
]);

const text = (row, k) => {
  assert(typeof row[k] === "string", "Invalid source text: " + k);
  return row[k];
};

const number = (row, k) => {
  assert(
    typeof row[k] === "number" && Number.isFinite(row[k]) && row[k] >= 0,
    "Invalid source number: " + k,
  );
  return row[k];
};

const optionalNumber = (row, k) => (row[k] == null ? null : number(row, k));

const flag = (row, k) => {
  assert([0, 1].includes(row[k]), "Invalid source boolean: " + k);
  return row[k] === 1;
};

const optionalMaximumFlag = (row, flagKey, valueKey) => {
  if (row[flagKey] == null && row[valueKey] == null) {
    return false;
  }

  return flag(row, flagKey);
};

const json = (row, k) => {
  assert(Object.hasOwn(row, k), "Missing source JSON: " + k);

  if (row[k] === null || row[k] === "") return null;

  assert(typeof row[k] === "string", "Invalid source JSON: " + k);

  return JSON.parse(row[k]);
};

const positionOrder = (a, b) =>
  a.position - b.position || a.id.localeCompare(b.id);

// Reproduce the current V1 buildSchedule presentation contract,
// using its shared component presenter. Never use an extant dated
// row as the current source definition, and never replace that
// row's snapshot.
export const currentPrescriptionSnapshot = (p, components) => {
  const sessionType = text(p, "session_type");
  const title = text(p, "title");

  assert(
    types.has(sessionType) && title.trim(),
    "Invalid source prescription type/title.",
  );

  const optional = flag(p, "optional");
  const measurements = json(p, "required_measurements") ?? [];

  assert(Array.isArray(measurements), "Invalid source measurements.");

  const duration = number(p, "planned_duration_min");
  const durationSpecified = flag(p, "duration_specified");
  const maxSpecified = optionalMaximumFlag(
    p,
    "duration_max_specified",
    "planned_duration_max",
  );

  // An unspecified maximum may be NULL in SQLite.
  // Match V1: read and validate it only when specified.
  const max = maxSpecified ? number(p, "planned_duration_max") : null;

  const seen = new Set();

  const presented = [...components].sort(positionOrder).map((c) => {
    const key = text(c, "external_key") || c.id;

    assert(
      key &&
      !seen.has(key) &&
      Number.isSafeInteger(c.position) &&
      c.position > 0,
      "Duplicate/invalid component identity.",
    );

    seen.add(key);

    const componentMaxSpecified = optionalMaximumFlag(
      c,
      "duration_max_specified",
      "duration_max",
    );

    return presentComponent({
      key,
      name: text(c, "name"),
      exercise_id: text(c, "exercise_id"),
      instructions: text(c, "instructions"),
      duration_min: number(c, "duration_min"),
      duration_specified: flag(c, "duration_specified"),

      // Apply the same maximum-presence semantics
      // to individual workout components.
      duration_max: componentMaxSpecified ? number(c, "duration_max") : null,

      duration_max_specified: componentMaxSpecified,
      classification: text(c, "classification"),
      optional: flag(c, "optional"),
      targets: json(c, "targets"),
      sampling_protocol: json(c, "sampling_protocol"),
      routine: json(c, "routine"),
    });
  });

  return {
    title,
    sessionType,
    ...(optional ? { optional: true } : {}),
    ...(measurements.length ? { requiredMeasurements: measurements } : {}),
    description: text(p, "description"),
    notes: text(p, "notes"),
    plannedDurationMin: durationSpecified || duration > 0 ? duration : null,
    plannedDurationMax: maxSpecified ? max : null,
    plannedRpeMin: optionalNumber(p, "planned_rpe_min") || null,
    plannedRpeMax: optionalNumber(p, "planned_rpe_max") || null,
    plannedIntensity: text(p, "planned_intensity") || null,
    components: presented,
  };
};

const addDays = (start, days) => {
  const d = new Date(Date.parse(start + "T00:00:00Z") + days * 86400000);

  const result = d.toISOString().slice(0, 10);

  assert(
    /^\d{4}-\d{2}-\d{2}$/.test(result),
    "Source date exceeds supported range.",
  );

  return result;
};

const rows = (shadow, k) => shadow.source[k].map((e) => e.row);

const groupBy = (values, key) => {
  const grouped = new Map();

  for (const row of values) {
    const k = row[key];

    if (!grouped.has(k)) grouped.set(k, []);

    grouped.get(k).push(row);
  }

  return grouped;
};

export const buildAuthoringShadow = (shadow) => {
  const weeks = new Map(rows(shadow, "weeks").map((w) => [w.id, w]));

  const slots = new Map(rows(shadow, "slots").map((s) => [s.id, s]));

  const components = groupBy(rows(shadow, "components"), "prescription");

  const bySource = groupBy(rows(shadow, "sessions"), "source_prescription_id");

  const weekMaps = new Map(shadow.mappings.weeks.map((m) => [m.sourceId, m]));

  const instances = new Map(shadow.model.instances.map((i) => [i.key, i]));

  const start = rows(shadow, "schedule")[0].start_date;

  const tracks = new Map();
  const days = new Map();
  const sourceMappings = [];
  const conflicts = [];
  const relations = [];

  const conflict = (code, sourceId) => conflicts.push({ code, sourceId });

  const slotFor = (p) => slots.get(p.slot);

  const startFor = (p) =>
    instances.get(weekMaps.get(p.program_week)?.instanceKey)
      ?.startRelativeDay ?? Number.MAX_SAFE_INTEGER;

  const sourcePrescriptions = rows(shadow, "prescriptions").sort(
    (a, b) =>
      startFor(a) - startFor(b) ||
      (slotFor(a)?.weekday ?? 8) - (slotFor(b)?.weekday ?? 8) ||
      (slotFor(a)?.position ?? Number.MAX_SAFE_INTEGER) -
      (slotFor(b)?.position ?? Number.MAX_SAFE_INTEGER) ||
      a.id.localeCompare(b.id),
  );

  for (const p of sourcePrescriptions) {
    const week = weeks.get(p.program_week);
    const slot = slots.get(p.slot);
    const map = weekMaps.get(p.program_week);
    const instance = instances.get(map?.instanceKey);

    const mapping = {
      sourceId: p.id,
      slotId: p.slot,
      weekId: p.program_week,
      relativeDayKey: null,
      trackKey: null,
      ruleKey: null,
      projectedDate: null,
      slotPosition: null,
      componentKeys: [],
      disposition: "unresolved",
    };

    sourceMappings.push(mapping);

    if (!week || !slot || slot.block !== week.block || !instance || !id(p.id)) {
      conflict("unresolved_current_source_placement", p.id);
      continue;
    }

    let snapshot;

    try {
      snapshot = currentPrescriptionSnapshot(p, components.get(p.id) ?? []);
    } catch {
      conflict("invalid_current_prescription_fields", p.id);
      continue;
    }

    const cycleKey = map.cycleKey;
    const dayIndex = slot.weekday;
    const dayKey = cycleKey + ":" + dayIndex;

    const trackKey = "legacy-author-week-" + week.id;
    const ruleKey = "legacy-prescription-" + p.id;

    mapping.relativeDayKey = dayKey;
    mapping.slotPosition = slot.position;

    mapping.projectedDate = addDays(
      start,
      instance.startRelativeDay + dayIndex - 2,
    );

    mapping.componentKeys = [...(components.get(p.id) ?? [])]
      .sort(positionOrder)
      .map((c, i) => ({
        sourceComponentId: c.id,
        componentKey: snapshot.components[i].key,
      }));

    const rest = snapshot.sessionType === "rest";

    mapping.disposition = rest ? "explicit_rest" : "workout";

    const day = days.get(dayKey) ?? {
      cycleKey,
      dayIndex,
      kind: "training",
      protectedRest: false,
      prescriptions: [],
    };

    if (rest) {
      day.prescriptions.push({
        key: ruleKey,
        type: "rest",
        prescriptionSnapshot: snapshot,
      });
    } else {
      mapping.trackKey = trackKey;
      mapping.ruleKey = ruleKey;

      const track = tracks.get(trackKey) ?? {
        key: trackKey,
        name: "Legacy weekly source " + week.id,
        scopeCycleKey: cycleKey,
        temporalBasis: "cycle_relative",
        recurrence: {
          kind: "each_cycle_instance",
          dayIndices: [],
        },
        schedulingPolicy: "fixed",
        prescriptionRules: [],
      };

      if (!track.recurrence.dayIndices.includes(dayIndex)) {
        track.recurrence.dayIndices.push(dayIndex);
      }

      track.prescriptionRules.push({
        key: ruleKey,
        when: { dayIndex },
        version: 1,
        snapshot,
      });

      tracks.set(trackKey, track);

      day.prescriptions.push({
        key: ruleKey,
        type: "workout",
        binding: {
          trackKey,
          ruleKey,
        },
      });
    }

    const kinds = new Set(day.prescriptions.map((x) => x.type));

    day.kind =
      kinds.size > 1 ? "mixed" : kinds.has("rest") ? "rest" : "training";

    days.set(dayKey, day);

    const dated = bySource.get(p.id) ?? [];

    if (!dated.length) {
      conflict("current_prescription_without_dated_row", p.id);
      continue;
    }

    if (dated.length !== 1) {
      conflict("ambiguous_current_to_dated_mapping", p.id);
      continue;
    }

    const row = dated[0];

    let snapshotEqual = false;

    try {
      snapshotEqual =
        serialize(snapshot) ===
        serialize(JSON.parse(row.prescription_snapshot));
    } catch {
      conflict("malformed_dated_prescription_snapshot", row.id);
    }

    const sourceDateEqual = mapping.projectedDate === row.program_date;

    const sourceSlotEqual = slot.position === row.slot_position;

    const historical =
      row.status === "completed" ||
      row.status === "skipped" ||
      row.deleted === 1;

    const relation = {
      sourceId: p.id,
      executionId: row.id,
      snapshotEqual,
      sourceDateEqual,
      sourceSlotEqual,
      disposition: historical
        ? "historical_or_tombstone"
        : row.manually_edited === 1 || row.manually_moved === 1
          ? "manual_override"
          : "current_planned",
    };

    relations.push(relation);

    // A manually moved occurrence changes scheduled_date,
    // not program_date. Only history/tombstones can justify
    // a different program date or slot; an unedited planned
    // snapshot must match the current source.
    if (
      !historical &&
      (!sourceDateEqual ||
        !sourceSlotEqual ||
        (row.manually_moved !== 1 && row.scheduled_date !== row.program_date))
    ) {
      conflict("planned_source_placement_drift", row.id);
    }

    if (!historical && row.manually_edited !== 1 && !snapshotEqual) {
      conflict("planned_source_snapshot_drift", row.id);
    }
  }

  const currentIds = new Set(sourcePrescriptions.map((p) => p.id));

  for (const row of rows(shadow, "sessions")) {
    if (!currentIds.has(row.source_prescription_id)) {
      relations.push({
        sourceId: row.source_prescription_id,
        executionId: row.id,
        snapshotEqual: null,
        sourceDateEqual: null,
        sourceSlotEqual: null,
        disposition:
          row.deleted === 1
            ? "retained_tombstone"
            : row.source_removal_acknowledged === 1
              ? "acknowledged_removed_source"
              : "unresolved_removed_source",
      });

      if (row.deleted !== 1 && row.source_removal_acknowledged !== 1) {
        conflict("unresolved_removed_source", row.id);
      }
    }
  }

  for (const track of tracks.values()) {
    track.recurrence.dayIndices.sort((a, b) => a - b);
  }

  const model = {
    ...shadow.model,
    relativeDays: [...days.values()],
    tracks: [...tracks.values()],
    contributions: [],
  };

  validateModelGraph(model);

  return {
    model,
    sourceMappings,
    relations,
    conflicts,
    importable: false,
    executionEnabled: false,
    completionEnabled: false,
    offlineSyncAuthority: "unverified",
  };
};
