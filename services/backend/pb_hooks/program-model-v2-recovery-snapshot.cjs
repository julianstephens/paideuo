/* oxlint-disable import/no-commonjs */
// A published recovery protocol is a separate, read-only occurrence. Neither
// a rest day nor its activity list grants workout execution authority.
const { serialize } = require("./program-model-v2-domain.cjs");
const hash = (value) => $security.sha256(serialize(value));
const fail = () => {
  throw new ApiError(409, "Published recovery requires reconciliation.");
};
const resolver = (db, owner) => {
  let resolve;
  return ({ programId, cycleKey, day, date, timezone, kind, protectedRest, dayPolicy }) => {
    if (!["rest", "mixed"].includes(kind)) {
      if (dayPolicy?.recoveryProtocol) fail();
      return null;
    }
    const reference = dayPolicy?.recoveryProtocol;
    if (!reference) return { summary: { state: "unassigned" }, snapshot: null };
    let payload;
    try {
      resolve ??= require("./program-model-v2-planning-library.cjs").reader(db, owner);
      payload = resolve("recoveryProtocol", reference);
    } catch {
      fail();
    }
    // A cycle instance and relative day identify the occurrence, not its
    // calendar date or current library head. Activity keys are scoped to the
    // immutable protocol version: a different version cannot reuse evidence.
    const occurrenceKey = hash({ programId, cycleKey, day });
    const snapshot = {
      schemaVersion: 1,
      occurrenceKey,
      programId,
      cycleKey,
      day,
      date,
      timezone,
      kind,
      protectedRest,
      protocol: reference,
      title: payload.title,
      purpose: payload.purpose,
      activities: payload.activities.map((activity, index) => ({
        ...activity,
        componentKey: "recovery:" + hash({ reference, index }),
      })),
      assessments: payload.assessments,
    };
    const snapshotHash = hash(snapshot);
    return {
      summary: { state: "assigned", occurrenceKey, snapshotHash, title: snapshot.title },
      snapshot: { ...snapshot, snapshotHash },
    };
  };
};
module.exports = { resolver };
