/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { serialize } = require("./program-model-v2-domain.cjs");
const { validateReport, checkTransition } = require("./program-model-v2-device-sync-contract.cjs");
const digest = (x) => createHash("sha256").update(serialize(x)).digest("hex");
const example = (pendingAttemptIds = [], sequence = 1) => ({
  schemaVersion: 2,
  kind: "v2_device_queue_observation",
  deviceKey: "device-1",
  operationId: "report-" + sequence,
  sequence,
  publicationHash: "a".repeat(64),
  pendingAttemptIds,
  pendingCount: pendingAttemptIds.length,
  queueHash: digest(pendingAttemptIds),
});
test("requires exact sorted execution-qualified queue IDs and canonical digest", () => {
  const a = example(["execution-1:attempt-1", "execution-2:attempt-2"]);
  assert.deepEqual(validateReport(a, digest), a);
  for (const invalid of [
    { ...a, pendingCount: 0 },
    { ...a, queueHash: "b".repeat(64) },
    { ...a, pendingAttemptIds: [a.pendingAttemptIds[1], a.pendingAttemptIds[0]] },
    { ...a, pendingAttemptIds: [a.pendingAttemptIds[0], a.pendingAttemptIds[0]] },
    { ...a, deviceKey: "" },
    { ...a, sequence: 0 },
    { ...a, unknown: "surprise" },
  ])
    assert.throws(() => validateReport(invalid, digest), /Invalid/);
});
test("strict monotonic device sequence and no unaudited disappearance", () => {
  const first = example(["execution-1:attempt-1"], 1);
  assert.deepEqual(checkTransition(null, first, new Set()), []);
  assert.throws(() => checkTransition(null, example([], 2), new Set()), /sequence 1/);
  const second = example([], 2);
  assert.throws(() => checkTransition(first, second, new Set()), /Unacknowledged/);
  assert.deepEqual(checkTransition(first, second, new Set(["execution-1:attempt-1"])), [
    "execution-1:attempt-1",
  ]);
  assert.throws(() => checkTransition(first, example([], 4), new Set()), /sequence/);
  assert.deepEqual(
    checkTransition(
      first,
      example(["execution-1:attempt-1", "execution-2:attempt-2"], 2),
      new Set(),
    ),
    [],
  );
});
