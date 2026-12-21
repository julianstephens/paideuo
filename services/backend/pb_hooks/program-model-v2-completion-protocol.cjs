/* oxlint-disable import/no-commonjs */
const { serialize } = require("./program-model-v2-domain.cjs");
const {
  validatePublishedExecution,
} = require("./program-model-v2-published-execution-contract.cjs");

// Pure protocol only. This is NOT an endpoint; execution is still disabled.
// The caller of a future V2 completion route must independently authenticate
// the owner and verify actual executable/offline-sync authority.
const isKey = (x) => typeof x === "string" && x.length > 0 && x.length <= 240;
const isDigest = (x) => typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
const validAttempt = (request, published) => {
  validatePublishedExecution(published);
  if (
    !request ||
    typeof request !== "object" ||
    Array.isArray(request) ||
    request.schemaVersion !== 2 ||
    request.kind !== "v2_completion_attempt" ||
    !isKey(request.attemptId) ||
    !isKey(request.operationId) ||
    request.programId !== published.programId ||
    request.executionId !== published.executionId ||
    request.logicalKey !== published.logicalKey ||
    !Number.isSafeInteger(request.executionRevision) ||
    request.executionRevision !== published.revision ||
    request.state !== "finished" ||
    !isDigest(request.snapshotHash) ||
    !Array.isArray(request.componentResults)
  )
    throw Error("Invalid V2 completion attempt envelope");
  if (
    !request.finishedAt ||
    typeof request.finishedAt !== "string" ||
    Number.isNaN(Date.parse(request.finishedAt)) ||
    !Number.isFinite(request.elapsedMs) ||
    request.elapsedMs < 0
  )
    throw Error("V2 attempt time evidence missing");
  const members = new Map(published.members.map((m) => [m.componentKey, m]));
  const used = new Set();
  for (const component of request.componentResults) {
    if (
      !component ||
      typeof component !== "object" ||
      !isKey(component.componentKey) ||
      !isKey(component.contributionIdentity) ||
      !isDigest(component.resultHash)
    )
      throw Error("Malformed V2 component result");
    const member = members.get(component.componentKey);
    if (
      !member ||
      member.contributionIdentity !== component.contributionIdentity ||
      used.has(component.componentKey)
    )
      throw Error("Unknown, mismatched or duplicated V2 component result identity");
    used.add(component.componentKey);
  }
  if (request.componentResults.length === 0)
    throw Error("V2 completion attempt has no component evidence");
  return request;
};
const validateAck = (request, ack, published) => {
  validAttempt(request, published);
  if (
    !ack ||
    typeof ack !== "object" ||
    Array.isArray(ack) ||
    ack.schemaVersion !== 2 ||
    ack.kind !== "v2_completion_ack" ||
    ack.programId !== request.programId ||
    ack.executionId !== request.executionId ||
    ack.attemptId !== request.attemptId ||
    ack.operationId !== request.operationId ||
    ack.executionRevision !== request.executionRevision ||
    ack.snapshotHash !== request.snapshotHash ||
    !["accepted", "replayed", "conflict", "rejected"].includes(ack.status)
  )
    throw Error("Mismatched V2 completion acknowledgement");
  // Status alone is not proof of durability; a future server must provide
  // per-component stable result hashes AND an attempt-level receipt.
  const positive = ack.status === "accepted" || ack.status === "replayed";
  if (!positive) return { decision: "preserve_local", reason: "server_rejected_or_conflicted" };
  if (!isKey(ack.receiptId) || !Array.isArray(ack.confirmedComponents))
    return { decision: "preserve_local", reason: "missing_durable_receipt" };
  const confirmed = new Map();
  for (const c of ack.confirmedComponents) {
    if (!c || !isKey(c.componentKey) || !isDigest(c.resultHash) || confirmed.has(c.componentKey))
      return { decision: "preserve_local", reason: "invalid_component_acknowledgement" };
    confirmed.set(c.componentKey, c.resultHash);
  }
  if (
    confirmed.size !== request.componentResults.length ||
    request.componentResults.some((c) => confirmed.get(c.componentKey) !== c.resultHash)
  )
    return { decision: "preserve_local", reason: "component_evidence_not_confirmed" };
  return { decision: "safe_to_mark_synced", receiptId: ack.receiptId };
};
const canonicalAttempt = (x) => serialize(x);
module.exports = { validAttempt, validateAck, canonicalAttempt };
