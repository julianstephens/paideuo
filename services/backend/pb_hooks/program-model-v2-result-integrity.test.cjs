/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { serialize } = require("./program-model-v2-domain.cjs");
const { verifiedEvidence, acknowledgement } = require("./program-model-v2-result-integrity.cjs");
const { validateAck } = require("./program-model-v2-completion-protocol.cjs");
const digest = (x) => createHash("sha256").update(x).digest("hex");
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
  revision: 1,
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
      prescriptionVersion: 2,
      prescriptionSnapshot: { title: "Climbing" },
      order: 0,
      required: true,
    },
  ],
});
const attempt = (snapshot = published()) => {
  const result = { sets: [{ setNumber: 1, reps: 5, load: 20 }] };
  return {
    schemaVersion: 2,
    kind: "v2_completion_attempt",
    attemptId: "attempt1",
    operationId: "operation1",
    programId: "prog",
    executionId: "exec",
    logicalKey: "v2-host:climb:1",
    executionRevision: 1,
    state: "finished",
    snapshotHash: digest(serialize(snapshot)),
    finishedAt: "2027-01-06T20:00:00Z",
    elapsedMs: 3600000,
    componentResults: [
      {
        componentKey: "v2-member:climb:1",
        contributionIdentity: "climb:1",
        resultHash: digest(serialize(result)),
        result,
      },
    ],
  };
};
test("exact result contents and immutable publication are bound to digest", () => {
  const p = published(),
    a = attempt(p);
  assert.deepEqual(verifiedEvidence(a, p, a.snapshotHash, digest), a);
  const receipt = acknowledgement(a, "durable-record", "accepted");
  assert.deepEqual(validateAck(a, receipt, p), {
    decision: "safe_to_mark_synced",
    receiptId: "durable-record",
  });
});
test("syntactically valid fabricated hash cannot substitute for source evidence", () => {
  const p = published(),
    a = attempt(p);
  assert.throws(
    () => verifiedEvidence({ ...a, snapshotHash: "f".repeat(64) }, p, a.snapshotHash, digest),
    /fingerprint/,
  );
  assert.throws(() => verifiedEvidence(a, p, "a".repeat(64), digest), /fingerprint/);
});
test("tampering with result contents while retaining digest is rejected", () => {
  const p = published(),
    a = attempt(p);
  const changed = {
    ...a,
    componentResults: [
      {
        ...a.componentResults[0],
        result: { sets: [{ setNumber: 1, reps: 20, load: 20 }] },
      },
    ],
  };
  assert.throws(() => verifiedEvidence(changed, p, a.snapshotHash, digest), /checksum mismatch/);
  assert.throws(
    () =>
      verifiedEvidence(
        {
          ...a,
          componentResults: [
            {
              ...a.componentResults[0],
              result: null,
            },
          ],
        },
        p,
        a.snapshotHash,
        digest,
      ),
    /checksum mismatch/,
  );
});
test("duplicate or foreign component source identity cannot be stored", () => {
  const p = published(),
    a = attempt(p);
  const mismatched = {
    ...a,
    componentResults: [
      {
        ...a.componentResults[0],
        contributionIdentity: "foreign:workout",
      },
    ],
  };
  assert.throws(() => verifiedEvidence(mismatched, p, a.snapshotHash, digest), /mismatched/);
  assert.throws(
    () =>
      verifiedEvidence(
        {
          ...a,
          componentResults: [a.componentResults[0], a.componentResults[0]],
        },
        p,
        a.snapshotHash,
        digest,
      ),
    /duplicated/,
  );
});
