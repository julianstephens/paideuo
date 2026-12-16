/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { visibleStaging } = require("./program-model-v2-consumer.cjs");
const fixture = (fields = {}) => {
  const values = {
    program: "program1",
    logical_key: "v2-host:primary:climb:1",
    host_identity: "primary:climb:1",
    planned_local_date: "2027-01-06",
    timezone: "America/New_York",
    state: "staged",
    member_snapshots: JSON.stringify([
      {
        contributionIdentity: "primary:climb:1",
        trackKey: "primary",
        sourceRuleKey: "climb",
        recurrenceOrdinal: 1,
        prescriptionVersion: 2,
        prescriptionSnapshot: { title: "Climbing" },
        order: 0,
        required: true,
        durationMinutes: 90,
        equipment: ["wall"],
      },
    ]),
    ...fields,
  };
  return {
    id: "stage123",
    getString: (key) => values[key] ?? "",
    getInt: (key) => (key === "revision" ? 1 : 0),
  };
};
test("V2 staging serializes separate identity and immutable member provenance", () => {
  const out = visibleStaging(fixture());
  assert.equal(out.schemaVersion, 2);
  assert.equal(out.state, "staged");
  assert.equal(out.stagingId, "stage123");
  assert.equal(out.logicalKey, "v2-host:primary:climb:1");
  assert.equal(out.members[0].prescriptionVersion, 2);
  assert.deepEqual(out.members[0].prescriptionSnapshot, { title: "Climbing" });
  assert.equal(out.executionEnabled, false);
  assert.equal(out.completionEnabled, false);
  assert.equal(out.offlineSyncAuthority, "unverified");
  assert.ok(!Object.hasOwn(out, "sessionId"));
  assert.ok(!Object.hasOwn(out, "scheduledSessionId"));
});
test("missing source snapshots and lifecycle mismatches fail closed", () => {
  assert.throws(
    () => visibleStaging(fixture({ member_snapshots: "[]" })),
    /invalid member snapshots/,
  ); // note: an empty stage is invalid
  assert.throws(
    () => visibleStaging(fixture({ state: "cancelled" })),
    /Unexpected V2 staging lifecycle/,
  );
  const members = JSON.parse(fixture().getString("member_snapshots"));
  assert.throws(
    () =>
      visibleStaging(
        fixture({
          member_snapshots: JSON.stringify([members[0], members[0]]),
        }),
      ),
    /invalid member snapshots/,
  );
});
