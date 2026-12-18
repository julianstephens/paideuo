import test from "node:test";
import assert from "node:assert/strict";
import { inspectV2PublishedPlan } from "./v2PublishedPlanModel.ts";

const sample = () => ({
  schemaVersion: 2, kind: "v2_published_execution_collection", programId: "p",
  executionEnabled: false, completionEnabled: false, offlineSyncAuthority: "unverified",
  seals: [{executionId: "e", snapshotHash: "a".repeat(64)}],
  items: [{
    schemaVersion: 2, kind: "v2_published_execution", programId: "p", state: "published",
    executionId: "e", stagingId: "s", logicalKey: "l", hostIdentity: "h", revision: 1,
    plannedLocalDate: "2027-01-09", timezone: "America/New_York",
    executionEnabled: false, completionEnabled: false, offlineSyncAuthority: "unverified",
    members: [
      {contributionIdentity: "c2", componentKey: "m2", trackKey: "recovery", sourceRuleKey: "r2",
        recurrenceOrdinal: 1, prescriptionVersion: 3, order: 1, required: false,
        prescriptionSnapshot: {title: "Mobility", type: "recovery", recoveryAssignment: {kind: "one_off"}}},
      {contributionIdentity: "c1", componentKey: "m1", trackKey: "main", sourceRuleKey: "r1",
        recurrenceOrdinal: 1, prescriptionVersion: 2, order: 0, required: true,
        prescriptionSnapshot: {title: "Rest day"}},
    ],
  }],
});
test("published plans retain ordered identity and classify only explicit recovery evidence", () => {
  const [item] = inspectV2PublishedPlan(sample(), "p");
  assert.equal(item.snapshotHash, "a".repeat(64));
  assert.deepEqual(item.members.map(m => m.componentKey), ["m1", "m2"]);
  assert.equal(item.members[0].activity, "unclassified");
  assert.equal(item.members[1].activity, "recovery");
  assert.equal(item.members[1].recoveryAssignment, "one_off");
});
test("published plans reject missing seals, forged authority and duplicate identities", () => {
  const data = sample();
  assert.throws(() => inspectV2PublishedPlan({...data, seals: []}, "p"));
  assert.throws(() => inspectV2PublishedPlan(data, "foreign"));
  assert.throws(() => inspectV2PublishedPlan({...data, completionEnabled: true}, "p"));
  assert.throws(() => inspectV2PublishedPlan({...data, items: [
    {...data.items[0], plannedLocalDate: "2027-02-30"},
  ]}, "p"));
  assert.throws(() => inspectV2PublishedPlan({...data, items: [
    {...data.items[0], members: [data.items[0].members[0], data.items[0].members[0]]},
  ]}, "p"));
});
