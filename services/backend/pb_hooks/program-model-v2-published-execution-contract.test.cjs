/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  validatePublishedExecution,
  reconcilePublishedExecution,
} = require("./program-model-v2-published-execution-contract.cjs");
const session = () => ({
  schemaVersion: 2,
  kind: "v2_published_execution",
  state: "published",
  programId: "program1",
  executionId: "execution1",
  stagingId: "stage1",
  logicalKey: "v2-host:primary:climb:1",
  hostIdentity: "primary:climb:1",
  plannedLocalDate: "2027-01-06",
  timezone: "America/New_York",
  revision: 1,
  offlineSyncAuthority: "unverified",
  executionEnabled: false,
  completionEnabled: false,
  members: [
    {
      contributionIdentity: "primary:climb:1",
      componentKey: "component-climb",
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
test("published contract preserves independent execution, stage and provenance identity", () => {
  assert.equal(validatePublishedExecution(session()).executionId, "execution1");
  assert.notEqual(session().executionId, session().stagingId);
});
test("published contract refuses executable authority until offline cutover", () => {
  for (const patch of [
    { executionEnabled: true },
    { completionEnabled: true },
    { offlineSyncAuthority: "confirmed" },
    { executionId: "stage1" },
    { state: "staged" },
    { revision: 0 },
  ])
    assert.throws(() => validatePublishedExecution({ ...session(), ...patch }));
});
test("every source and component key must be unique and immutable", () => {
  const s = session();
  s.members.push({ ...s.members[0], order: 1 });
  assert.throws(() => validatePublishedExecution(s), /Duplicate/);
  s.members[1] = {
    ...s.members[0],
    contributionIdentity: "sat:mobility:1",
    componentKey: "component-mobility",
    order: 1,
    prescriptionSnapshot: { title: "Mobility" },
  };
  assert.doesNotThrow(() => validatePublishedExecution(s));
});
test("unsynced or finished attempts are preserved against date and version changes", () => {
  const original = session(),
    moved = session();
  moved.revision = 2;
  moved.plannedLocalDate = "2027-01-07";
  for (const state of ["active", "paused", "finished", "ready"]) {
    const result = reconcilePublishedExecution({
      previous: original,
      incoming: moved,
      pendingLocalAttempts: [{ executionId: "execution1", state }],
    });
    assert.deepEqual(result, {
      decision: "preserve_local",
      reason: "offline_execution_evidence_present",
    });
  }
});
test("identity changes and revision regression are rejected", () => {
  const original = session();
  assert.equal(
    reconcilePublishedExecution({
      previous: original,
      incoming: { ...original, executionId: "execution2" },
    }).decision,
    "reject",
  );
  const revised = { ...original, revision: 3 };
  assert.equal(
    reconcilePublishedExecution({ previous: revised, incoming: original }).reason,
    "revision_regressed",
  );
});
test("even clean snapshots are observe-only while offline authority is unverified", () => {
  assert.deepEqual(reconcilePublishedExecution({ incoming: session() }), {
    decision: "observe_only",
    reason: "offline_authority_unverified",
  });
  assert.equal(
    reconcilePublishedExecution({
      incoming: session(),
      pendingLocalAttempts: [{ executionId: "execution1", state: "finished" }],
    }).decision,
    "preserve_local",
  );
});
