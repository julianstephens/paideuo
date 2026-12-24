/* oxlint-disable import/no-commonjs */
// Generic evidence criteria. No rule can mutate a prescription or publish
// work: its result is a recommendation for a separately reviewed revision.
const { serialize } = require("./program-model-v2-domain.cjs");
const { fields, key, text, integer } = require("./program-model-v2-planning-library.cjs");
const id = (v) => typeof v === "string" && /^[a-zA-Z0-9]{15}$/.test(v);
const civil = (v) =>
  typeof v === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(Date.parse(v)).toISOString().slice(0, 10) === v;
const numeric = (v) => typeof v === "number" && Number.isFinite(v);
const hash = (v) => $security.sha256(serialize(v));
const bad = (message) => {
  throw new BadRequestError(message);
};
const conflict = () => {
  throw new ApiError(409, "Performance evidence requires reconciliation.");
};
const find = (db, table, recordId) =>
  db.findRecordsByFilter(table, "id = {:id}", "", 2, 0, { id: recordId })[0];
const units = {
  rpe: ["RPE"],
  durationMin: ["min"],
  sets: ["sets"],
  load: ["kg", "lb"],
  maxSetLoad: ["kg", "lb"],
};
const comparison = (value, op, threshold) =>
  op === "at_least"
    ? value >= threshold
    : op === "at_most"
      ? value <= threshold
      : value === threshold;
const valid = (p) =>
  fields(p, ["title", "programId", "status", "metric", "criterion", "recommendation"]) &&
  text(p.title, 200) &&
  id(p.programId) &&
  ["active", "archived"].includes(p.status) &&
  ((fields(p.metric, ["kind", "exerciseId", "field", "unit"]) &&
    p.metric.kind === "component" &&
    id(p.metric.exerciseId) &&
    Object.hasOwn(units, p.metric.field) &&
    units[p.metric.field].includes(p.metric.unit)) ||
    (fields(p.metric, ["kind", "metricDefinitionId", "fieldKey", "unit"]) &&
      p.metric.kind === "performance" &&
      id(p.metric.metricDefinitionId) &&
      key(p.metric.fieldKey) &&
      text(p.metric.unit, 64))) &&
  fields(p.criterion, ["comparison", "threshold", "aggregation", "minimumSamples"]) &&
  ["at_least", "at_most", "equal"].includes(p.criterion.comparison) &&
  numeric(p.criterion.threshold) &&
  ["all", "mean", "latest"].includes(p.criterion.aggregation) &&
  integer(p.criterion.minimumSamples, 1, 1000) &&
  fields(p.recommendation, ["scope", "action", "description"]) &&
  ["occurrence", "source-prescription", "cycle", "program"].includes(p.recommendation.scope) &&
  ["increase", "decrease", "maintain", "substitute", "recover"].includes(p.recommendation.action) &&
  text(p.recommendation.description, 2000);
const metricField = (db, owner, metric) => {
  const def = find(db, "paideuo_performance_definitions", metric.metricDefinitionId);
  if (
    !def ||
    !(
      def.getString("owner") === owner ||
      (def.getString("owner") === "" && def.getString("source") === "system")
    )
  )
    bad("Metric definition is not available.");
  const field = JSON.parse(def.getString("fields") || "[]").find((f) => f.key === metric.fieldKey);
  if (
    !field ||
    !["number", "duration"].includes(field.type) ||
    metric.unit !== (field.unit || (field.type === "duration" ? "seconds" : "unitless"))
  )
    bad("Metric must match the definition field and unit.");
  return { id: def.id, version: def.getInt("version") };
};
const validateReferences = (db, owner, p) => {
  if (find(db, "paideuo_programs", p.programId)?.getString("owner") !== owner)
    bad("Program is not owned.");
  if (
    p.metric.kind === "component" &&
    find(db, "paideuo_exercises", p.metric.exerciseId)?.getString("owner") !== owner
  )
    bad("Exercise is not owned.");
  if (p.metric.kind === "performance") metricField(db, owner, p.metric);
};
const performanceSamples = (db, owner, metric) => {
  const def = metricField(db, owner, metric);
  const samples = [];
  for (const row of db.findRecordsByFilter(
    "paideuo_performance_records",
    "owner = {:owner} && definition_id = {:definitionId}",
    "recorded_at,id",
    0,
    0,
    { owner, definitionId: def.id },
  )) {
    if (row.getString("owner") !== owner || row.getString("definition_id") !== def.id) conflict();
    let snapshot, values;
    try {
      snapshot = JSON.parse(row.getString("definition_snapshot"));
      values = JSON.parse(row.getString("values"));
    } catch {
      conflict();
    }
    const version = row.getInt("definition_version"),
      recordedAt = row.getString("recorded_at");
    const field = snapshot?.fields?.find((f) => f.key === metric.fieldKey);
    if (
      !field ||
      snapshot.id !== def.id ||
      snapshot.version !== version ||
      version !== def.version ||
      !["number", "duration"].includes(field.type) ||
      metric.unit !== (field.unit || (field.type === "duration" ? "seconds" : "unitless")) ||
      !values ||
      typeof values !== "object" ||
      !Number.isFinite(Date.parse(recordedAt))
    )
      conflict();
    const value = values[metric.fieldKey];
    if (value !== undefined && value !== null && !numeric(value)) conflict();
    const localDate = row.getString("local_date") || null;
    if (localDate && !civil(localDate)) conflict();
    samples.push({
      kind: "performance",
      recordId: row.id,
      revision: row.getInt("revision") || 1,
      definitionId: def.id,
      definitionVersion: version,
      fieldKey: metric.fieldKey,
      recordedAt,
      localDate,
      value: numeric(value) ? value : null,
      unit: metric.unit,
      evidenceHash: hash({ definitionVersion: version, snapshot, values, recordedAt, localDate }),
    });
  }
  return samples.sort(
    (a, b) =>
      Date.parse(a.recordedAt) - Date.parse(b.recordedAt) || a.recordId.localeCompare(b.recordId),
  );
};
const componentSamples = (sessions, metric) =>
  sessions.flatMap((s) => {
    const results = new Map((s.componentResults ?? []).map((r) => [r.componentKey, r]));
    return (s.prescription.components ?? [])
      .filter((c) => c.exerciseId === metric.exerciseId)
      .map((c) => {
        const result = s.status === "completed" ? results.get(c.key) : null;
        let value = null;
        if (metric.field === "load") {
          if (result?.load?.unit === metric.unit && numeric(result.load.value))
            value = result.load.value;
        } else if (metric.field === "maxSetLoad") {
          const sets = result?.strengthSets ?? [];
          if (
            sets.length &&
            sets.every((set) => set.load?.unit === metric.unit && numeric(set.load.value))
          )
            value = Math.max(...sets.map((set) => set.load.value));
        } else if (numeric(result?.[metric.field])) value = result[metric.field];
        return {
          kind: "component",
          sessionId: s.id,
          sessionRevision: s.revision,
          date: s.scheduledDate,
          componentKey: c.key,
          value,
          unit: metric.unit,
          evidenceHash: hash(result ?? null),
        };
      });
  });
const evaluate = (rule, samples) => {
  const measured = samples.filter((s) => numeric(s.value));
  const { aggregation, comparison: op, minimumSamples, threshold } = rule.criterion;
  // Unknown opportunities are not zero and cannot justify progress.
  if (measured.length < minimumSamples || measured.length !== samples.length)
    return {
      status: "insufficient_evidence",
      measured: measured.length,
      missing: samples.length - measured.length,
      value: null,
    };
  const values = measured.map((s) => s.value);
  const value =
    aggregation === "latest"
      ? values.at(-1)
      : aggregation === "mean"
        ? values.reduce((sum, v) => sum + v, 0) / values.length
        : null;
  const met =
    aggregation === "all"
      ? values.every((v) => comparison(v, op, threshold))
      : comparison(value, op, threshold);
  return { status: met ? "eligible" : "not_met", measured: measured.length, missing: 0, value };
};
const progressionFor = (db, owner, programId, window, sessions) => {
  const { readRows } = require("./program-model-v2-planning-library.cjs");
  const results = [];
  for (const versions of readRows(db, "progressionRule", owner).values()) {
    const latest = versions.at(-1),
      rule = latest.payload;
    if (rule.status !== "active" || rule.programId !== programId) continue;
    const samples =
      rule.metric.kind === "component"
        ? componentSamples(sessions, rule.metric)
        : performanceSamples(db, owner, rule.metric).filter(
            (s) => s.localDate && s.localDate >= window.start && s.localDate <= window.end,
          );
    results.push({
      rule: { key: latest.key, version: latest.version, contentHash: latest.contentHash },
      title: rule.title,
      metric: rule.metric,
      criterion: rule.criterion,
      samples,
      ...evaluate(rule, samples),
      recommendation: rule.recommendation,
    });
  }
  return results.sort((a, b) => a.rule.key.localeCompare(b.rule.key));
};
module.exports = {
  valid,
  validateReferences,
  performanceSamples,
  componentSamples,
  evaluate,
  progressionFor,
  comparison,
  civil,
};
