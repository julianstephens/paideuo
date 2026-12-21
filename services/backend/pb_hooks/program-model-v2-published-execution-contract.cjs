/* oxlint-disable import/no-commonjs */
// Future V2 publication contract. Validation is pure: no sessions, execution
// evidence, Room cache, or PocketBase records are written by this module.
const key = (x) => typeof x === "string" && x.length > 0 && x.length <= 240;
const validDate = (x) =>
  typeof x === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(x) &&
  !Number.isNaN(Date.parse(x + "T00:00:00Z")) &&
  new Date(x + "T00:00:00Z").toISOString().slice(0, 10) === x;
const validatePublishedExecution = (session) => {
  if (
    !session ||
    typeof session !== "object" ||
    Array.isArray(session) ||
    session.schemaVersion !== 2 ||
    session.kind !== "v2_published_execution" ||
    session.state !== "published" ||
    !key(session.programId) ||
    !key(session.executionId) ||
    !key(session.stagingId) ||
    !key(session.logicalKey) ||
    !key(session.hostIdentity) ||
    !validDate(session.plannedLocalDate) ||
    !key(session.timezone) ||
    !Number.isSafeInteger(session.revision) ||
    session.revision < 1 ||
    !Array.isArray(session.members) ||
    session.members.length === 0
  )
    throw Error("Invalid published V2 execution identity");
  if (
    session.executionId === session.stagingId ||
    session.executionId === session.logicalKey ||
    session.executionId === session.hostIdentity
  )
    throw Error("Execution identity must differ from logical and staging identities");
  if (
    session.offlineSyncAuthority !== "unverified" ||
    session.executionEnabled !== false ||
    session.completionEnabled !== false
  )
    throw Error("V2 execution requires a verified offline synchronization cutover");
  const used = new Set(),
    componentKeys = new Set(),
    orders = new Set();
  for (const m of session.members) {
    if (
      !m ||
      !key(m.contributionIdentity) ||
      !key(m.componentKey) ||
      !key(m.trackKey) ||
      !key(m.sourceRuleKey) ||
      !Number.isSafeInteger(m.recurrenceOrdinal) ||
      m.recurrenceOrdinal < 1 ||
      !Number.isSafeInteger(m.prescriptionVersion) ||
      m.prescriptionVersion < 1 ||
      !Number.isSafeInteger(m.order) ||
      m.order < 0 ||
      typeof m.required !== "boolean" ||
      !m.prescriptionSnapshot ||
      typeof m.prescriptionSnapshot !== "object" ||
      Array.isArray(m.prescriptionSnapshot)
    )
      throw Error("Invalid V2 execution component snapshot");
    if (
      used.has(m.contributionIdentity) ||
      componentKeys.has(m.componentKey) ||
      orders.has(m.order)
    )
      throw Error("Duplicate V2 execution contribution, component key or order");
    used.add(m.contributionIdentity);
    componentKeys.add(m.componentKey);
    orders.add(m.order);
  }
  return session;
};
const reconcilePublishedExecution = ({ previous, incoming, pendingLocalAttempts = [] }) => {
  validatePublishedExecution(incoming);
  if (
    !Array.isArray(pendingLocalAttempts) ||
    pendingLocalAttempts.some(
      (a) =>
        !a ||
        typeof a !== "object" ||
        !key(a.executionId) ||
        !["ready", "active", "paused", "finished", "synced"].includes(a.state),
    )
  )
    throw Error("Invalid offline attempt inventory");
  const affected = pendingLocalAttempts.filter((a) => a.executionId === incoming.executionId);
  if (previous) {
    validatePublishedExecution(previous);
    if (
      previous.executionId !== incoming.executionId ||
      previous.programId !== incoming.programId ||
      previous.logicalKey !== incoming.logicalKey ||
      previous.stagingId !== incoming.stagingId
    )
      return { decision: "reject", reason: "execution_identity_changed" };
    if (incoming.revision < previous.revision)
      return { decision: "reject", reason: "revision_regressed" };
    const snapshots = (x) =>
      JSON.stringify(
        x.members.map((m) => [
          m.componentKey,
          m.contributionIdentity,
          m.prescriptionVersion,
          m.prescriptionSnapshot,
          m.order,
          m.required,
        ]),
      );
    const incompatible =
      previous.plannedLocalDate !== incoming.plannedLocalDate ||
      snapshots(previous) !== snapshots(incoming);
    if (incompatible && affected.length)
      return { decision: "preserve_local", reason: "offline_execution_evidence_present" };
  }
  if (affected.some((a) => a.state !== "synced"))
    return { decision: "preserve_local", reason: "offline_execution_evidence_present" };
  // The contract can be read as a non-executable snapshot only. It does
  // not confer permission to start workouts or upload completion results.
  return { decision: "observe_only", reason: "offline_authority_unverified" };
};
module.exports = { validatePublishedExecution, reconcilePublishedExecution };
