import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import domain from "../services/backend/pb_hooks/program-model-v2-domain.cjs";

const { serialize, validateModelGraph } = domain;
const hash = (value) => createHash("sha256").update(serialize(value)).digest("hex");
const isId = (v) => typeof v === "string" && /^[A-Za-z0-9]{15}$/.test(v);
const positive = (v) => Number.isSafeInteger(v) && v > 0;
const civilDate = (v) =>
  typeof v === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(v + "T00:00:00Z")) &&
  new Date(v + "T00:00:00Z").toISOString().slice(0, 10) === v;
const validZone = (v) => {
  try {
    return typeof v === "string" && !!v && !!new Intl.DateTimeFormat("en", { timeZone: v });
  } catch {
    return false;
  }
};
const objectJson = (v) => {
  try {
    const x = JSON.parse(v);
    return x && typeof x === "object" && !Array.isArray(x) ? x : null;
  } catch {
    return null;
  }
};
const order = (a, b) => a.position - b.position || a.id.localeCompare(b.id);
const assert = (condition, message) => {
  if (!condition) throw Error(message);
};
const evidence = (rows) =>
  [...rows]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((row) => ({ id: row.id, sourceHash: hash(row), row }));
const columns = {
  paideuo_programs: ["id", "owner"],
  paideuo_program_schedules: ["id", "program", "start_date", "timezone"],
  paideuo_blocks: ["id", "program", "position", "duration_weeks"],
  paideuo_program_weeks: ["id", "block", "position", "week_type"],
  paideuo_session_slots: ["id", "block", "weekday", "position"],
  paideuo_session_prescriptions: ["id", "program_week", "slot", "session_type"],
  paideuo_training_components: ["id", "prescription", "position"],
  paideuo_scheduled_sessions: [
    "id",
    "schedule",
    "source_prescription_id",
    "source_attribution",
    "original_date",
    "program_date",
    "scheduled_date",
    "slot_position",
    "prescription_snapshot",
    "status",
    "deleted",
    "manually_moved",
    "manually_edited",
    "source_removal_acknowledged",
  ],
};

/**
 * A private, non-importable shadow of the copied source. Never publish the
 * graph: its absolute-date tracks represent extant dated prescriptions,
 * not recurring authoring intent or execution authority. The ledger records
 * ALL rows including deleted/skipped, which must not be regenerated.
 */
export const buildShadow = ({
  program,
  schedule,
  blocks,
  weeks,
  slots,
  prescriptions,
  components,
  sessions,
}) => {
  assert(
    isId(program.id) && isId(program.owner) && isId(schedule.id) && schedule.program === program.id,
    "Invalid program/schedule ownership.",
  );
  assert(
    civilDate(schedule.start_date) && validZone(schedule.timezone),
    "Invalid schedule date/timezone.",
  );
  for (const rows of [blocks, weeks, slots, prescriptions, components, sessions]) {
    assert(
      rows.every((r) => isId(r.id)) && new Set(rows.map((r) => r.id)).size === rows.length,
      "Missing or duplicated source identity.",
    );
  }
  assert(
    blocks.length > 0 &&
      blocks.every(
        (b) =>
          b.program === program.id &&
          positive(b.position) &&
          positive(b.duration_weeks) &&
          b.duration_weeks <= 5200,
      ) &&
      new Set(blocks.map((b) => b.position)).size === blocks.length,
    "Invalid block structure.",
  );
  const blockIds = new Set(blocks.map((b) => b.id));
  assert(
    weeks.every((w) => blockIds.has(w.block) && positive(w.position)),
    "Invalid week structure.",
  );
  const weekById = new Map(weeks.map((w) => [w.id, w]));
  const slotById = new Map(slots.map((s) => [s.id, s]));
  const prescriptionById = new Map(prescriptions.map((p) => [p.id, p]));
  assert(
    slots.every(
      (s) => blockIds.has(s.block) && positive(s.weekday) && s.weekday <= 7 && positive(s.position),
    ),
    "Invalid slot structure.",
  );
  assert(
    prescriptions.every((p) => weekById.has(p.program_week)),
    "Foreign prescription week.",
  );
  assert(
    components.every((c) => prescriptionById.has(c.prescription) && positive(c.position)),
    "Invalid source component structure.",
  );
  const conflicts = [];
  const conflict = (code, sourceId) => conflicts.push({ code, sourceId });
  const rootKey = "legacy-program-" + program.id,
    rootInstance = rootKey + "-instance";
  const totalDays = blocks.reduce((n, b) => n + b.duration_weeks * 7, 0);
  assert(positive(totalDays), "Invalid total program duration.");
  const cycles = [
    {
      key: rootKey,
      kind: "macro",
      position: 1,
      durationDays: totalDays,
      boundaryPolicy: "fixed",
      schedulingPolicy: "fixed",
    },
  ];
  const instances = [
    {
      key: rootInstance,
      cycleKey: rootKey,
      ordinal: 1,
      startRelativeDay: 1,
      endRelativeDayExclusive: totalDays + 1,
    },
  ];
  const mappings = {
    program: { sourceId: program.id, cycleKey: rootKey, instanceKey: rootInstance },
    blocks: [],
    weeks: [],
    sessions: [],
  };
  const weekInstances = new Map();
  let offset = 0;
  for (const block of [...blocks].sort(order)) {
    const blockKey = "legacy-block-" + block.id,
      blockInstance = blockKey + "-instance";
    const duration = block.duration_weeks * 7;
    cycles.push({
      key: blockKey,
      kind: "meso",
      parentKey: rootKey,
      position: block.position,
      durationDays: duration,
      startOffsetDays: offset,
      boundaryPolicy: "fixed",
      schedulingPolicy: "fixed",
    });
    instances.push({
      key: blockInstance,
      cycleKey: blockKey,
      ordinal: 1,
      parentKey: rootInstance,
      startRelativeDay: offset + 1,
      endRelativeDayExclusive: offset + duration + 1,
    });
    mappings.blocks.push({ sourceId: block.id, cycleKey: blockKey, instanceKey: blockInstance });
    const defined = weeks.filter((w) => w.block === block.id).sort(order);
    assert(
      new Set(defined.map((w) => w.position)).size === defined.length,
      "Duplicated week position.",
    );
    for (const week of defined) {
      if (week.position > block.duration_weeks) {
        conflict("week_outside_current_block", week.id);
        mappings.weeks.push({ sourceId: week.id, cycleKey: null, instanceKey: null });
        continue;
      }
      const weekOffset = (week.position - 1) * 7,
        key = "legacy-week-" + week.id,
        instanceKey = key + "-instance";
      cycles.push({
        key,
        kind: "micro",
        parentKey: blockKey,
        position: week.position,
        durationDays: 7,
        startOffsetDays: weekOffset,
        boundaryPolicy: "fixed",
        schedulingPolicy: "fixed",
      });
      instances.push({
        key: instanceKey,
        cycleKey: key,
        ordinal: 1,
        parentKey: blockInstance,
        startRelativeDay: offset + weekOffset + 1,
        endRelativeDayExclusive: offset + weekOffset + 8,
      });
      weekInstances.set(week.id, instanceKey);
      mappings.weeks.push({ sourceId: week.id, cycleKey: key, instanceKey });
    }
    offset += duration;
  }
  for (const p of prescriptions) {
    const slot = slotById.get(p.slot);
    if (!slot || slot.block !== weekById.get(p.program_week).block)
      conflict("source_prescription_slot_mismatch", p.id);
  }
  // Historical rows can have removed source prescriptions and moved dates.
  // Use the persisted row ID, never a regenerated occurrence ID.
  const candidates = [],
    sourceKeys = new Set();
  for (const row of [...sessions].sort((a, b) => a.id.localeCompare(b.id))) {
    assert(row.schedule === schedule.id, "Foreign scheduled session.");
    const snapshot = objectJson(row.prescription_snapshot);
    const attribution = objectJson(row.source_attribution);
    const source = prescriptionById.get(row.source_prescription_id);
    const validFlags = [
      "deleted",
      "manually_moved",
      "manually_edited",
      "source_removal_acknowledged",
    ].every((k) => [0, 1].includes(row[k]));
    const validDates = [row.original_date, row.program_date, row.scheduled_date].every(civilDate);
    const validStatus = ["planned", "completed", "skipped"].includes(row.status);
    const ruleKey = "legacy-session-" + row.id;
    const mapping = {
      sourceId: row.id,
      executionId: row.id,
      sourcePrescriptionId: row.source_prescription_id,
      sourceAttribution: attribution,
      originalLocalDate: row.original_date,
      programLocalDate: row.program_date,
      plannedLocalDate: row.scheduled_date,
      state: row.status,
      deleted: row.deleted === 1,
      sourceHash: hash(row),
      contributionIdentity: null,
      disposition: "unresolved",
    };
    mappings.sessions.push(mapping);
    if (sourceKeys.has(row.source_prescription_id)) conflict("duplicate_schedule_source", row.id);
    sourceKeys.add(row.source_prescription_id);
    if (!source && row.source_removal_acknowledged !== 1 && row.deleted !== 1)
      conflict("missing_unacknowledged_source_prescription", row.id);
    if (!attribution || !isId(attribution.weekId) || !isId(attribution.blockId))
      conflict("missing_historical_source_attribution", row.id);
    if (
      source &&
      attribution &&
      (attribution.weekId !== source.program_week ||
        attribution.blockId !== weekById.get(source.program_week).block)
    )
      conflict("changed_source_attribution", row.id);
    if (
      !validFlags ||
      !validDates ||
      !validStatus ||
      !snapshot ||
      !positive(row.slot_position) ||
      typeof row.source_prescription_id !== "string" ||
      !row.source_prescription_id
    ) {
      conflict("invalid_dated_session", row.id);
      continue;
    }
    if (row.deleted === 1 || row.status === "skipped") {
      mapping.disposition = row.deleted === 1 ? "retained_tombstone" : "retained_skipped";
      continue;
    }
    mapping.disposition = row.status === "completed" ? "historical_snapshot" : "dated_snapshot";
    const attributedWeek = weekById.get(attribution?.weekId);
    const instanceKey =
      attributedWeek?.block === attribution?.blockId
        ? weekInstances.get(attributedWeek?.id)
        : undefined;
    if (!instanceKey) conflict("historical_cycle_attribution_unresolved", row.id);
    candidates.push({ row, snapshot, ruleKey, mapping, instanceKey });
  }
  const contributions = [],
    tracks = [];
  // One archival track per original scheduled ID, not a reusable authoring
  // track. Ordinal 1 is stable if another occurrence is inserted, moved or
  // retired; there is no positional re-keying of historical identities.
  for (const { row, snapshot, ruleKey, mapping, instanceKey } of candidates) {
    const trackKey = "legacy-dated-" + row.id;
    const ordinal = 1;
    mapping.contributionIdentity = trackKey + ":" + ruleKey + ":" + ordinal;
    tracks.push({
      key: trackKey,
      name: "Legacy dated snapshot " + row.id,
      temporalBasis: "absolute_date",
      recurrence: { kind: "dates", dates: [row.original_date] },
      schedulingPolicy: "fixed",
      prescriptionRules: [
        { key: ruleKey, when: { date: row.original_date }, version: 1, snapshot },
      ],
    });
    contributions.push({
      trackKey,
      ruleKey,
      ordinal,
      prescriptionVersion: 1,
      ...(instanceKey ? { cycleInstanceKey: instanceKey } : {}),
      originalLocalDate: row.original_date,
      plannedLocalDate: row.scheduled_date,
      scheduleTimezone: schedule.timezone,
      prescriptionSnapshot: snapshot,
    });
  }
  // No rest day is inferred from missing slots. No current authoring rule
  // is inferred from a historical prescription snapshot.
  const model = {
    modelVersion: 2,
    programKey: program.id,
    timezone: schedule.timezone,
    cycles,
    instances,
    relativeDays: [],
    tracks,
    contributions,
  };
  validateModelGraph(model);
  const source = {
    program: evidence([program]),
    schedule: evidence([schedule]),
    blocks: evidence(blocks),
    weeks: evidence(weeks),
    slots: evidence(slots),
    prescriptions: evidence(prescriptions),
    components: evidence(components),
    sessions: evidence(sessions),
  };
  const body = {
    schemaVersion: 1,
    kind: "pmv2_migration_shadow",
    programId: program.id,
    source,
    sourceHash: hash(source),
    mappings,
    model,
    conflicts: conflicts.sort(
      (a, b) => a.code.localeCompare(b.code) || a.sourceId.localeCompare(b.sourceId),
    ),
    sourceSessionCount: sessions.length,
    mappedSessionCount: mappings.sessions.length,
    importable: false,
    executionEnabled: false,
    completionEnabled: false,
    offlineSyncAuthority: "unverified",
    parityVerified: false,
    productionCutoverAllowed: false,
  };
  return { ...body, shadowHash: hash(body) };
};

// Caller controls the read transaction; this lets the evidence comparison
// regenerate the ledger against the same SQLite snapshot it compares.
export const inspectShadowDatabase = (db, programId) => {
  assert(isId(programId), "An exact 15-character PocketBase program ID is required.");
  for (const [table, required] of Object.entries(columns)) {
    const present = new Set(
      db
        .prepare(`PRAGMA table_info("${table}")`)
        .all()
        .map((r) => r.name),
    );
    assert(
      required.every((k) => present.has(k)),
      `Snapshot missing required fields in ${table}.`,
    );
  }
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const programs = all("SELECT * FROM paideuo_programs WHERE id=?", programId);
  const schedules = all("SELECT * FROM paideuo_program_schedules WHERE program=?", programId);
  assert(
    programs.length === 1 && schedules.length === 1,
    "Expected exactly one owned program and schedule.",
  );
  const blocks = all("SELECT * FROM paideuo_blocks WHERE program=? ORDER BY id", programId);
  const weeks = all(
    `SELECT w.* FROM paideuo_program_weeks w JOIN paideuo_blocks b
    ON b.id=w.block WHERE b.program=? ORDER BY w.id`,
    programId,
  );
  const slots = all(
    `SELECT s.* FROM paideuo_session_slots s JOIN paideuo_blocks b
    ON b.id=s.block WHERE b.program=? ORDER BY s.id`,
    programId,
  );
  const prescriptions = all(
    `SELECT p.* FROM paideuo_session_prescriptions p
    JOIN paideuo_program_weeks w ON w.id=p.program_week JOIN paideuo_blocks b
    ON b.id=w.block WHERE b.program=? ORDER BY p.id`,
    programId,
  );
  const components = all(
    `SELECT c.* FROM paideuo_training_components c
    JOIN paideuo_session_prescriptions p ON p.id=c.prescription
    JOIN paideuo_program_weeks w ON w.id=p.program_week JOIN paideuo_blocks b
    ON b.id=w.block WHERE b.program=? ORDER BY c.id`,
    programId,
  );
  const sessions = all(
    "SELECT * FROM paideuo_scheduled_sessions WHERE schedule=? ORDER BY id",
    schedules[0].id,
  );
  return buildShadow({
    program: programs[0],
    schedule: schedules[0],
    blocks,
    weeks,
    slots,
    prescriptions,
    components,
    sessions,
  });
};

export const inspectShadow = (dbFile, programId) => {
  assert(isId(programId), "An exact 15-character PocketBase program ID is required.");
  const db = new DatabaseSync(resolve(dbFile), { readOnly: true });
  try {
    db.exec("BEGIN");
    const result = inspectShadowDatabase(db, programId);
    db.exec("ROLLBACK");
    return result;
  } finally {
    db.close();
  }
};

export const parseShadowArgs = (args) => {
  assert(
    args.length === 4,
    "Usage: node scripts/pmv2-shadow.mjs --snapshot <copied-data.db> --program <15-char-id>",
  );
  const options = new Map();
  for (let i = 0; i < args.length; i += 2) {
    assert(
      ["--snapshot", "--program"].includes(args[i]) && args[i + 1] && !options.has(args[i]),
      "Invalid shadow arguments.",
    );
    options.set(args[i], args[i + 1]);
  }
  assert(
    options.has("--snapshot") && options.has("--program"),
    "Both --snapshot and --program are required.",
  );
  return { snapshot: options.get("--snapshot"), programId: options.get("--program") };
};
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const { snapshot, programId } = parseShadowArgs(process.argv.slice(2));
    const shadow = inspectShadow(snapshot, programId);
    process.stdout.write(JSON.stringify(shadow, null, 2) + "\n");
    if (shadow.conflicts.length) process.exitCode = 2;
  } catch (error) {
    process.stderr.write(String(error.message) + "\n");
    process.exitCode = 1;
  }
}
