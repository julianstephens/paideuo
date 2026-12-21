/* oxlint-disable import/no-commonjs */
const { serialize } = require("./program-model-v2-domain.cjs");
const { validAttempt } = require("./program-model-v2-completion-protocol.cjs");

// The digest is computed over the exact canonical structure stored by the
// server; an arbitrary 64-character client hash is not evidence of integrity.
const verifiedEvidence = (request, published, snapshotHash, digest) => {
  validAttempt(request, published);
  if (request.snapshotHash !== snapshotHash || digest(serialize(published)) !== snapshotHash)
    throw Error("Published snapshot fingerprint has changed");
  for (const component of request.componentResults) {
    if (
      !component.result ||
      typeof component.result !== "object" ||
      Array.isArray(component.result) ||
      digest(serialize(component.result)) !== component.resultHash
    )
      throw Error("Component evidence checksum mismatch");
  }
  return request;
};
const acknowledgement = (attempt, receiptId, status) => ({
  schemaVersion: 2,
  kind: "v2_completion_ack",
  programId: attempt.programId,
  executionId: attempt.executionId,
  executionRevision: attempt.executionRevision,
  attemptId: attempt.attemptId,
  operationId: attempt.operationId,
  snapshotHash: attempt.snapshotHash,
  status,
  receiptId,
  confirmedComponents: attempt.componentResults.map((c) => ({
    componentKey: c.componentKey,
    resultHash: c.resultHash,
  })),
});
module.exports = { verifiedEvidence, acknowledgement };
