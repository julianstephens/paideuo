import test from "node:test";
import assert from "node:assert/strict";
import {
  changeOutcome,
  initialActivities,
  receiptMatches,
  validActivity,
} from "./recoveryLogModel.ts";

const snapshot = {
  schemaVersion: 1,
  occurrenceKey: "occurrence",
  snapshotHash: "hash",
  date: "2027-01-01",
  activities: [{ componentKey: "first" }, { componentKey: "second" }],
};
test("new recovery logs have explicit unresolved activities and no invented actual duration", () => {
  const entries = initialActivities(snapshot);
  assert.equal(entries.length, 2);
  assert.ok(
    entries.every(
      (e) =>
        e.status === "unresolved" &&
        e.resolvedAt === null &&
        !Object.hasOwn(e, "actualDurationSeconds"),
    ),
  );
  assert.ok(entries.every(validActivity));
  const modified = {
    ...changeOutcome(entries[0], "modified", 1000),
    actualDurationSeconds: 20,
    reason: "Shorter",
  };
  assert.ok(validActivity(modified));
  assert.deepEqual(changeOutcome(modified, "unresolved", 2000), entries[0]);
  assert.equal(changeOutcome(modified, "modified", 2000).resolvedAt, 1000);
  const skipped = changeOutcome(modified, "skipped", 2000);
  assert.equal(skipped.resolvedAt, 2000);
  assert.equal(skipped.actualDurationSeconds, undefined);
  assert.equal(validActivity({ ...skipped, actualDurationSeconds: 0 }), false);
});
test("a stale, partial or duplicate receipt cannot initialize a recovery correction", () => {
  const receipt = {
    schemaVersion: 1,
    occurrenceKey: snapshot.occurrenceKey,
    snapshotHash: snapshot.snapshotHash,
    date: snapshot.date,
    version: 1,
    snapshot,
    activities: initialActivities(snapshot),
  };
  assert.ok(receiptMatches(snapshot, receipt));
  assert.equal(receiptMatches(snapshot, { ...receipt, snapshotHash: "changed" }), false);
  assert.equal(
    receiptMatches(snapshot, { ...receipt, activities: receipt.activities.slice(0, 1) }),
    false,
  );
  assert.equal(
    receiptMatches(snapshot, {
      ...receipt,
      activities: [receipt.activities[0], receipt.activities[0]],
    }),
    false,
  );
});
