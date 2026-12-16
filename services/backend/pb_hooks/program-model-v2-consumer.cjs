/* oxlint-disable import/no-commonjs */
// Read-only V2 staging representation. Staged identities are NOT sessions:
// never expose a V1 sessionId or mark them executable/sync-authoritative.
const visibleStaging = (row) => {
  const members = JSON.parse(row.getString("member_snapshots") || "null");
  if (
    !Array.isArray(members) ||
    members.length === 0 ||
    members.some(
      (m) =>
        !m ||
        typeof m.contributionIdentity !== "string" ||
        !m.contributionIdentity ||
        typeof m.trackKey !== "string" ||
        !m.trackKey ||
        typeof m.sourceRuleKey !== "string" ||
        !m.sourceRuleKey ||
        !Number.isSafeInteger(m.recurrenceOrdinal) ||
        m.recurrenceOrdinal < 1 ||
        !Number.isSafeInteger(m.prescriptionVersion) ||
        m.prescriptionVersion < 1 ||
        !Number.isSafeInteger(m.order) ||
        m.order < 0 ||
        typeof m.required !== "boolean" ||
        !m.prescriptionSnapshot ||
        typeof m.prescriptionSnapshot !== "object" ||
        Array.isArray(m.prescriptionSnapshot),
    ) ||
    new Set(members.map((m) => m.contributionIdentity)).size !== members.length
  )
    throw Error("V2 staging record has invalid member snapshots");
  if (row.getString("state") !== "staged") throw Error("Unexpected V2 staging lifecycle");
  return {
    schemaVersion: 2,
    kind: "v2_execution_staging",
    state: "staged",
    stagingId: row.id,
    programId: row.getString("program"),
    logicalKey: row.getString("logical_key"),
    hostIdentity: row.getString("host_identity"),
    plannedLocalDate: row.getString("planned_local_date"),
    timezone: row.getString("timezone"),
    revision: row.getInt("revision"),
    members,
    executionEnabled: false,
    completionEnabled: false,
    offlineSyncAuthority: "unverified",
  };
};
const read = (event) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  const programs = event.app.findRecordsByFilter(
    "paideuo_programs",
    "id = {:programId} && owner = {:owner}",
    "id",
    0,
    0,
    { programId, owner },
  );
  if (!programs.length) throw new NotFoundError("Program not found.");
  const rows = event.app.findRecordsByFilter(
    "paideuo_v2_execution_staging",
    "program = {:programId} && owner = {:owner}",
    "planned_local_date,logical_key,id",
    0,
    0,
    { programId, owner },
  );
  const staging = rows.map(visibleStaging);
  return event.json(200, {
    schemaVersion: 2,
    kind: "v2_execution_staging_collection",
    programId,
    executionEnabled: false,
    offlineSyncAuthority: "unverified",
    items: staging,
  });
};
module.exports = { read, visibleStaging };
