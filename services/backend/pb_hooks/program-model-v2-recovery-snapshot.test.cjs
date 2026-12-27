/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { serialize } = require("./program-model-v2-domain.cjs");
const { resolver } = require("./program-model-v2-recovery-snapshot.cjs");
global.$security = { sha256: (value) => createHash("sha256").update(value).digest("hex") };
global.ApiError = class extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
};
global.BadRequestError = class extends Error {};
const hash = (v) => $security.sha256(serialize(v));
const payload = {
  title: "Mobility",
  purpose: "Gentle movement",
  status: "active",
  activities: [{ title: "Mobility", durationMinutes: 10 }, { title: "Mobility" }],
  assessments: [],
};
const ref = { key: "mobility", version: 1, contentHash: hash(payload) };
const make = (version, body) => {
  const owner = "athlete",
    kind = "recoveryProtocol",
    key = "mobility",
    operationId = "op-" + version;
  const fields = {
    owner,
    entity_key: key,
    version,
    operation_id: operationId,
    content_hash: hash(body),
    payload: JSON.stringify(body),
    request_hash: hash({ kind, key, expectedVersion: version - 1, operationId, payload: body }),
  };
  return { getString: (key) => String(fields[key]), getInt: (key) => fields[key] };
};
const rows = [make(1, payload), make(2, { ...payload, title: "Archived", status: "archived" })];
const db = {
  findRecordsByFilter: (_table, _filter, _sort, _limit, _offset, { owner }) =>
    owner === "athlete" ? rows : [],
};
const day = {
  programId: "program",
  cycleKey: "cycle-1",
  day: 2,
  date: "2027-01-02",
  timezone: "UTC",
  kind: "rest",
  protectedRest: true,
  dayPolicy: { recoveryProtocol: ref },
};
test("pinned recovery snapshot is deterministic and independent of archived head and occurrence identity", () => {
  const resolve = resolver(db, "athlete");
  const first = resolve(day);
  assert.equal(first.summary.state, "assigned");
  assert.equal(first.snapshot.title, payload.title);
  assert.equal(first.snapshot.protectedRest, true);
  assert.notEqual(
    first.snapshot.activities[0].componentKey,
    first.snapshot.activities[1].componentKey,
  );
  const { snapshotHash, ...body } = first.snapshot;
  assert.equal(snapshotHash, hash(body));
  assert.deepEqual(first, resolver(db, "athlete")(day));
  const moved = resolve({ ...day, date: "2027-01-03" });
  assert.equal(moved.summary.occurrenceKey, first.summary.occurrenceKey);
  assert.notEqual(moved.summary.snapshotHash, first.summary.snapshotHash);
  const repeat = resolve({ ...day, cycleKey: "cycle-2", kind: "mixed", protectedRest: false });
  assert.notEqual(repeat.summary.occurrenceKey, first.summary.occurrenceKey);
  assert.deepEqual(repeat.snapshot.activities, first.snapshot.activities);
});
test("unassigned is explicit; missing, foreign, invalid references do not masquerade as rest", () => {
  const resolve = resolver(db, "athlete");
  assert.deepEqual(resolve({ ...day, dayPolicy: null }), {
    summary: { state: "unassigned" },
    snapshot: null,
  });
  assert.equal(resolve({ ...day, kind: "training", dayPolicy: null }), null);
  assert.throws(() => resolve({ ...day, kind: "training" }), { status: 409 });
  assert.throws(() => resolver(db, "other")(day), { status: 409 });
  assert.throws(
    () =>
      resolve({ ...day, dayPolicy: { recoveryProtocol: { ...ref, contentHash: "0".repeat(64) } } }),
    { status: 409 },
  );
});
