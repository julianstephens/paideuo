/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  validAttempt,
  validateAck,
  canonicalAttempt,
} = require("./program-model-v2-completion-protocol.cjs");
const digest = (x) => x.repeat(64);
const published = () => ({
  schemaVersion: 2,
  kind: "v2_published_execution",
  state: "published",
  programId: "prog",
  executionId: "exec",
  stagingId: "stage",
  logicalKey: "v2-host:climb:1",
  hostIdentity: "climb:1",
  plannedLocalDate: "2027-01-06",
  timezone: "America/New_York",
  revision: 2,
  offlineSyncAuthority: "unverified",
  executionEnabled: false,
  completionEnabled: false,
  members: [
    {
      contributionIdentity: "climb:1",
      componentKey: "v2-member:climb:1",
      trackKey: "primary",
      sourceRuleKey: "climb",
      recurrenceOrdinal: 1,
      prescriptionVersion: 3,
      prescriptionSnapshot: { title: "Climbing" },
      order: 0,
      required: true,
    },
  ],
});
const attempt = () => ({
  schemaVersion: 2,
  kind: "v2_completion_attempt",
  attemptId: "local-attempt-1",
  operationId: "completion-1",
  programId: "prog",
  executionId: "exec",
  logicalKey: "v2-host:climb:1",
  executionRevision: 2,
  state: "finished",
  snapshotHash: digest("a"),
  finishedAt: "2027-01-06T20:00:00Z",
  elapsedMs: 5400000,
  componentResults: [
    {
      componentKey: "v2-member:climb:1",
      contributionIdentity: "climb:1",
      resultHash: digest("b"),
    },
  ],
});
const ack = () => ({
  schemaVersion: 2,
  kind: "v2_completion_ack",
  programId: "prog",
  executionId: "exec",
  attemptId: "local-attempt-1",
  operationId: "completion-1",
  executionRevision: 2,
  snapshotHash: digest("a"),
  status: "accepted",
  receiptId: "receipt-1",
  confirmedComponents: [{ componentKey: "v2-member:climb:1", resultHash: digest("b") }],
});
test("accepts fully attributed offline evidence without enabling publication", () => {
  assert.deepEqual(validAttempt(attempt(), published()), attempt());
  assert.match(canonicalAttempt(attempt()), /componentResults/);
});
test("rejects cross-execution, revision, and source contribution confusion", () => {
  for (const x of [
    { executionId: "other" },
    { programId: "other" },
    { executionRevision: 1 },
    { snapshotHash: "not-a-hash" },
    { state: "synced" },
    {
      componentResults: [
        { componentKey: "other", contributionIdentity: "climb:1", resultHash: digest("b") },
      ],
    },
    {
      componentResults: [
        {
          componentKey: "v2-member:climb:1",
          contributionIdentity: "other",
          resultHash: digest("b"),
        },
      ],
    },
  ])
    assert.throws(() => validAttempt({ ...attempt(), ...x }, published()));
});
test("a receipt and exact per-component echo are required before deleting local evidence", () => {
  assert.deepEqual(validateAck(attempt(), ack(), published()), {
    decision: "safe_to_mark_synced",
    receiptId: "receipt-1",
  });
  const a = ack();
  delete a.receiptId;
  assert.equal(validateAck(attempt(), a, published()).decision, "preserve_local");
  assert.equal(
    validateAck(attempt(), { ...ack(), confirmedComponents: [] }, published()).reason,
    "component_evidence_not_confirmed",
  );
  assert.equal(
    validateAck(
      attempt(),
      {
        ...ack(),
        confirmedComponents: [{ componentKey: "v2-member:climb:1", resultHash: digest("c") }],
      },
      published(),
    ).decision,
    "preserve_local",
  );
});
test("conflict, rejection and replay are explicit and never inferred from HTTP success", () => {
  for (const status of ["conflict", "rejected"])
    assert.equal(
      validateAck(attempt(), { ...ack(), status }, published()).decision,
      "preserve_local",
    );
  assert.equal(
    validateAck(attempt(), { ...ack(), status: "replayed" }, published()).decision,
    "safe_to_mark_synced",
  );
  assert.throws(
    () => validateAck(attempt(), { ...ack(), attemptId: "another" }, published()),
    /Mismatched/,
  );
});
