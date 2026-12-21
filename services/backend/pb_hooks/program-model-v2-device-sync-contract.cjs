/* oxlint-disable import/no-commonjs */
// A report is a device's self-reported view of its local queue. It is NOT
// cryptographic attestation, nor proof that every device has been enrolled.
const key = (x) => typeof x === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(x);
const digest = (x) => typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
const validateReport = (input, hash) => {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some(
      (k) =>
        ![
          "schemaVersion",
          "kind",
          "operationId",
          "deviceKey",
          "sequence",
          "publicationHash",
          "pendingAttemptIds",
          "pendingCount",
          "queueHash",
        ].includes(k),
    ) ||
    input.schemaVersion !== 2 ||
    input.kind !== "v2_device_queue_observation" ||
    !key(input.operationId) ||
    !key(input.deviceKey) ||
    !Number.isSafeInteger(input.sequence) ||
    input.sequence < 1 ||
    !digest(input.publicationHash) ||
    !digest(input.queueHash) ||
    !Array.isArray(input.pendingAttemptIds) ||
    input.pendingAttemptIds.length > 10000 ||
    !Number.isSafeInteger(input.pendingCount) ||
    input.pendingCount < 0 ||
    input.pendingCount !== input.pendingAttemptIds.length ||
    input.pendingAttemptIds.some((id) => !key(id)) ||
    new Set(input.pendingAttemptIds).size !== input.pendingAttemptIds.length ||
    input.pendingAttemptIds.some((id, i, a) => i > 0 && a[i - 1] >= id) ||
    hash(input.pendingAttemptIds) !== input.queueHash
  )
    throw Error("Invalid V2 device queue observation");
  return input;
};
const checkTransition = (previous, next, receiptedAttemptIds) => {
  if (!previous) {
    if (next.sequence !== 1) throw Error("First device report must begin at sequence 1");
    return [];
  }
  if (next.sequence !== previous.sequence + 1)
    throw Error("Device observation sequence must advance by one");
  const now = new Set(next.pendingAttemptIds);
  const removed = previous.pendingAttemptIds.filter((id) => !now.has(id));
  if (removed.some((id) => !receiptedAttemptIds.has(id)))
    throw Error("Unacknowledged offline attempts cannot disappear from device report");
  return removed;
};
module.exports = { validateReport, checkTransition };
