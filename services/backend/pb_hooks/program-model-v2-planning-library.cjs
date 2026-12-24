/* oxlint-disable import/no-commonjs */
// Stable entity keys are logical identities; each full payload is an immutable
// version. Only the head may be advanced, with exact idempotent retries.
const { serialize } = require("./program-model-v2-domain.cjs");
const { validProjection } = require("./program-model-v2-consumer-contract.cjs");
const tables = Object.freeze({
  sessionPrescription: "paideuo_v2_session_prescriptions",
  trainingGoal: "paideuo_v2_training_goals",
  seasonPlanEntry: "paideuo_v2_season_plan_entries",
  recoveryProtocol: "paideuo_v2_recovery_protocols",
  progressionRule: "paideuo_v2_progression_rules",
});
const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const fields = (v, required, optional = []) => object(v) && required.every((k) => Object.hasOwn(v, k)) &&
  Object.keys(v).every((k) => required.includes(k) || optional.includes(k));
const key = (v) => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(v);
const id = (v) => typeof v === "string" && /^[A-Za-z0-9]{15}$/.test(v);
const integer = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;
const text = (v, max = 2000) => typeof v === "string" && !!v.trim() && v.length <= max;
const date = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(v)) && new Date(Date.parse(v)).toISOString().slice(0, 10) === v;
const strings = (v, max = 100) => Array.isArray(v) && v.length <= max &&
  v.every((s) => text(s, 500)) && new Set(v).size === v.length;
const array = (v, max = 100) => Array.isArray(v) && v.length <= max;
const hash = (v) => $security.sha256(serialize(v));
const digest = (v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const bad = (m) => { throw new BadRequestError(m || "Invalid planning entity."); };
const conflict = (m) => { throw new ApiError(409, m || "Planning library requires reconciliation."); };
const ref = (v) => fields(v, ["key", "version", "contentHash"]) && key(v.key) && integer(v.version, 1, 2147483647) && digest(v.contentHash);
const kinds = Object.keys(tables);
const statuses = ["active", "archived"];
const goalTarget = (v) => {
  if (!object(v)) return false;
  if (v.kind === "milestone") return fields(v, ["kind", "description"]) && text(v.description);
  return fields(v, ["kind", "comparison", "value", "unit"], ["fieldKey"]) && v.kind === "numeric" &&
    ["at_least", "at_most", "equal"].includes(v.comparison) && Number.isFinite(v.value) &&
    text(v.unit, 64) && (v.fieldKey === undefined || key(v.fieldKey));
};
const validPayload = (kind, p) => {
  switch (kind) {
    case "sessionPrescription":
      return fields(p, ["title", "status", "prescription"], ["context"]) && text(p.title, 200) &&
        statuses.includes(p.status) && (p.context === undefined || text(p.context)) &&
        p.prescription?.title === p.title && p.prescription.trainingPeriod === undefined && p.prescription.components?.length > 0 &&
        p.prescription.rest !== true && p.prescription.sessionType !== "rest" &&
        validProjection({ prescription: p.prescription, completion: null, componentResults: [] });
    case "trainingGoal":
      return fields(p, ["title", "category", "targetDate", "target", "status", "evidenceReferences"],
        ["metricDefinitionId", "context"]) && text(p.title, 200) &&
        ["climbing", "strength", "conditioning", "mobility", "recovery", "other"].includes(p.category) &&
        (p.targetDate === null || date(p.targetDate)) && goalTarget(p.target) &&
        ["planned", "active", "achieved", "abandoned", "archived"].includes(p.status) &&
        (p.context === undefined || text(p.context)) &&
        (p.metricDefinitionId === undefined || (id(p.metricDefinitionId) && p.target.kind === "numeric" && key(p.target.fieldKey))) &&
        array(p.evidenceReferences) && p.evidenceReferences.every((e) => id(e)) &&
        new Set(p.evidenceReferences).size === p.evidenceReferences.length &&
        (!p.evidenceReferences.length || id(p.metricDefinitionId));
    case "seasonPlanEntry":
      return fields(p, ["title", "kind", "startLocalDate", "endLocalDate", "status"], ["context", "programId", "goalReferences"]) &&
        text(p.title, 200) && ["phase", "competition", "camp", "benchmark", "break", "intention"].includes(p.kind) &&
        date(p.startLocalDate) && date(p.endLocalDate) && p.startLocalDate <= p.endLocalDate &&
        ["tentative", "confirmed", "cancelled", "archived"].includes(p.status) &&
        (p.context === undefined || text(p.context)) && (p.programId === undefined || id(p.programId)) &&
        (p.goalReferences === undefined || (array(p.goalReferences) && p.goalReferences.every(ref) &&
          new Set(p.goalReferences.map((r) => r.key)).size === p.goalReferences.length));
    case "recoveryProtocol":
      return fields(p, ["title", "purpose", "status", "activities", "assessments"]) && text(p.title, 200) &&
        text(p.purpose) && statuses.includes(p.status) && array(p.activities) && p.activities.length > 0 &&
        p.activities.every((a) => fields(a, ["title"], ["durationMinutes", "instructions"]) &&
          text(a.title, 200) && (a.durationMinutes === undefined || integer(a.durationMinutes, 1, 1440)) &&
          (a.instructions === undefined || text(a.instructions))) && strings(p.assessments);
    case "progressionRule": return require("./program-model-v2-review-rules.cjs").valid(p);
    default: return false;
  }
};
const readRows = (db, kind, owner) => {
  const rows = db.findRecordsByFilter(tables[kind], "owner = {:owner}", "id", 0, 0, { owner });
  const chains = new Map(), operations = new Set();
  for (const r of rows) {
    const entityKey = r.getString("entity_key"), version = r.getInt("version"), operationId = r.getString("operation_id");
    const contentHash = r.getString("content_hash");
    let payload;
    try { payload = JSON.parse(r.getString("payload")); } catch { conflict(); }
    if (r.getString("owner") !== owner || !key(entityKey) || !integer(version, 1, 2147483647) ||
        !key(operationId) || operations.has(operationId) || !validPayload(kind, payload) ||
        contentHash !== hash(payload) ||
        r.getString("request_hash") !== hash({ kind, key: entityKey, expectedVersion: version - 1, operationId, payload }))
      conflict();
    operations.add(operationId);
    if (!chains.has(entityKey)) chains.set(entityKey, []);
    chains.get(entityKey).push({ kind, key: entityKey, version, contentHash, payload, operationId });
  }
  for (const versions of chains.values()) {
    versions.sort((a, b) => a.version - b.version);
    if (versions.some((v, i) => v.version !== i + 1)) conflict();
  }
  return chains;
};
const reader = (db, owner) => {
  const cache = new Map();
  return (kind, reference) => {
    if (!kinds.includes(kind) || !ref(reference)) bad("Invalid planning reference.");
    if (!cache.has(kind)) cache.set(kind, readRows(db, kind, owner));
    const version = cache.get(kind).get(reference.key)?.[reference.version - 1];
    if (!version || version.contentHash !== reference.contentHash || version.payload.status === "archived")
      bad("An owned, exact, non-archived planning version is required.");
    return version.payload;
  };
};
const find = (db, table, recordId) => db.findRecordsByFilter(table, "id = {:id}", "id", 2, 0, { id: recordId })[0];
const validateReferences = (db, owner, kind, p) => {
  if (kind === "progressionRule") require("./program-model-v2-review-rules.cjs").validateReferences(db, owner, p);
  if (kind === "sessionPrescription")
    require("./program-model-v2-phase-components.cjs").assertReferences(db, owner, [{ days: [{ workouts: [p.prescription] }] }]);
  if (kind === "seasonPlanEntry") {
    if (p.programId && find(db, "paideuo_programs", p.programId)?.getString("owner") !== owner) bad("Program is not owned.");
    const resolve = reader(db, owner);
    for (const r of p.goalReferences ?? []) resolve("trainingGoal", r);
  }
  if (kind === "trainingGoal" && p.metricDefinitionId) {
    const def = find(db, "paideuo_performance_definitions", p.metricDefinitionId);
    if (!def || (def.getString("owner") !== owner && !(def.getString("owner") === "" && def.getString("source") === "system")))
      bad("Metric definition is not available.");
    const metric = JSON.parse(def.getString("fields") || "[]").find((f) => f.key === p.target.fieldKey);
    if (!metric || !["number", "duration"].includes(metric.type) ||
        p.target.unit !== (metric.unit || (metric.type === "duration" ? "seconds" : "unitless")))
      bad("Goal target must match the metric field and unit.");
    for (const recordId of p.evidenceReferences) {
      const record = find(db, "paideuo_performance_records", recordId);
      if (!record || record.getString("owner") !== owner || record.getString("definition_id") !== p.metricDefinitionId)
        bad("Goal evidence must belong to the athlete and selected metric.");
    }
  }
};
const get = (event) => {
  let result;
  event.app.runInTransaction((db) => {
    result = Object.fromEntries(kinds.map((kind) => [kind, [...readRows(db, kind, event.auth.id).values()]
      .map((versions) => ({ key: versions[0].key, latest: versions.at(-1), versions }))
      .sort((a, b) => a.key.localeCompare(b.key))]));
  });
  return event.json(200, result);
};
const save = (event) => {
  const input = event.requestInfo().body;
  if (!fields(input, ["kind", "key", "expectedVersion", "operationId", "payload"]) || !kinds.includes(input.kind) ||
      !key(input.key) || !key(input.operationId) || !integer(input.expectedVersion, 0, 2147483646) ||
      !validPayload(input.kind, input.payload) || serialize(input.payload).length > 250000) bad();
  let result, replayed = false;
  event.app.runInTransaction((db) => {
    const owner = event.auth.id, chains = readRows(db, input.kind, owner);
    const prior = [...chains.values()].flat().find((v) => v.operationId === input.operationId);
    if (prior) {
      if (prior.key !== input.key || prior.version !== input.expectedVersion + 1 || prior.contentHash !== hash(input.payload))
        conflict("Operation identity was reused.");
      result = prior; replayed = true; return;
    }
    const head = chains.get(input.key)?.at(-1);
    if ((head?.version ?? 0) !== input.expectedVersion) conflict("Planning version changed; refresh before editing.");
    validateReferences(db, owner, input.kind, input.payload);
    const { kind, key: entityKey, expectedVersion, operationId, payload } = input;
    result = { kind, key: entityKey, version: expectedVersion + 1, operationId, contentHash: hash(payload), payload };
    db.save(new Record(db.findCollectionByNameOrId(tables[kind]), {
      owner, entity_key: entityKey, version: result.version, operation_id: operationId,
      request_hash: hash(input), content_hash: result.contentHash, payload,
    }));
  });
  return event.json(replayed ? 200 : 201, { ...result, replayed });
};
module.exports = { get, save, reader, readRows, fields, key, integer, text, strings, ref, array, kinds };
