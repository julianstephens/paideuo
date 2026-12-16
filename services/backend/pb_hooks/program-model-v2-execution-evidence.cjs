/* oxlint-disable import/no-commonjs */
// Owner-scoped, server-read audit of execution evidence for a linked session.
// No decision that an external/offline source is empty can be inferred here.
// Never return raw health or training measurements in the revision preview.
const families = [
  {
    collection: "paideuo_workout_component_results",
    label: "component_results",
    owner: false,
    fields: [
      "component_key",
      "planned_position",
      "observation",
      "strength_sets",
      "rounds",
      "aerobic_measurements",
    ],
  },
  {
    collection: "paideuo_health_connect_recordings",
    label: "health_connect_recording",
    owner: true,
    fields: ["content_hash", "recording"],
  },
  {
    collection: "paideuo_google_health_recordings",
    label: "google_health_recording",
    owner: true,
    fields: ["recording", "exercise"],
  },
  {
    collection: "paideuo_google_health_exercise_links",
    label: "google_health_exercise_link",
    owner: true,
    fields: ["exercise", "state", "revision"],
  },
  {
    collection: "paideuo_google_health_workout_checks",
    label: "google_health_workout_check",
    owner: false,
    fields: ["connection", "summary", "auto_link_revision"],
  },
];
const snapshotRecord = (record, fields) => [
  record.id,
  record.getString("updated"),
  ...fields.map((field) => record.getString(field)),
];
const inspectSessionEvidence = ({ db, sessionId, owner }) => {
  if (typeof sessionId !== "string" || !sessionId || typeof owner !== "string" || !owner)
    throw new Error("A verified session identity and owner are required");
  const barriers = [],
    fingerprintRows = [],
    counts = {};
  for (const family of families) {
    const filter = family.owner
      ? "session = {:sessionId} && owner = {:owner}"
      : "session = {:sessionId}";
    const records = db.findRecordsByFilter(family.collection, filter, "id", 0, 0, {
      sessionId,
      owner,
    });
    // A query failure must propagate: unavailable evidence is never an empty result.
    if (!Array.isArray(records)) throw new Error("Execution evidence query did not return records");
    counts[family.label] = records.length;
    if (records.length) {
      barriers.push({
        code: "execution_evidence_requires_review",
        severity: "hard",
        family: family.label,
        count: records.length,
      });
    }
    for (const record of records) {
      fingerprintRows.push([family.label, ...snapshotRecord(record, family.fields)]);
    }
  }
  fingerprintRows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  barriers.sort((a, b) => a.family.localeCompare(b.family));
  return { barriers, fingerprintRows, counts };
};
module.exports = { inspectSessionEvidence };
