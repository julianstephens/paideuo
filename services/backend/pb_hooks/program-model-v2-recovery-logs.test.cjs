/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { serialize } = require("./program-model-v2-domain.cjs");
const recovery = require("./program-model-v2-recovery-logs.cjs");
const schedule = require("./schedule-overview.cjs");
global.$security = { sha256: (value) => createHash("sha256").update(value).digest("hex") };
global.BadRequestError = class extends Error {
  status = 400;
};
global.ApiError = class extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
};
global.Record = class {
  constructor(_collection, data) {
    this.data = structuredClone(data);
  }
  getString(k) {
    return typeof this.data[k] === "object" ? JSON.stringify(this.data[k]) : String(this.data[k]);
  }
  getInt(k) {
    return this.data[k];
  }
};
const hash = (value) => $security.sha256(serialize(value));
const fixture = () => {
  const identity = { programId: "program", cycleKey: "cycle/instance", day: 2 };
  const protocol = { key: "mobility", version: 1, contentHash: "2".repeat(64) };
  const body = {
    schemaVersion: 1,
    ...identity,
    occurrenceKey: hash(identity),
    date: "2027-01-02",
    timezone: "UTC",
    kind: "rest",
    protectedRest: true,
    protocol,
    title: "Mobility",
    purpose: "Gentle movement",
    activities: ["Stretch", "Breathe"].map((title, index) => ({
      componentKey: "recovery:" + hash({ reference: protocol, index }),
      title,
    })),
    assessments: ["Soreness"],
  };
  const snapshot = { ...body, snapshotHash: hash(body) };
  const rows = [];
  const app = {
    runInTransaction(fn) {
      fn(this);
    },
    findCollectionByNameOrId: (name) => name,
    findRecordsByFilter(_name, _filter, _sort, _limit, _offset, p) {
      return rows.filter(
        ({ data }) =>
          data.owner === p.owner &&
          (!p.occurrenceKey || data.occurrence_key === p.occurrenceKey) &&
          (!p.operationId || data.operation_id === p.operationId) &&
          (!p.start || (data.scheduled_date >= p.start && data.scheduled_date <= p.end)),
      );
    },
    save(row) {
      rows.push(row);
    },
  };
  const input = {
    schemaVersion: 1,
    occurrenceKey: snapshot.occurrenceKey,
    snapshotHash: snapshot.snapshotHash,
    date: snapshot.date,
    operationId: "first",
    expectedVersion: 0,
    activities: [
      { componentKey: body.activities[1].componentKey, status: "unresolved", resolvedAt: null },
      {
        componentKey: body.activities[0].componentKey,
        status: "modified",
        resolvedAt: 1000,
        actualDurationSeconds: 60,
        reason: "Shorter",
      },
    ],
    notes: "",
  };
  return { app, rows, snapshot, input };
};
test("recovery writes pin a server snapshot, replay exact operations and append corrections after the assignment disappears", () => {
  const { app, rows, snapshot, input } = fixture();
  const original = schedule.recoverySnapshot;
  try {
    schedule.recoverySnapshot = (_db, owner, args) => {
      assert.equal(owner, "owner");
      assert.equal(args.snapshotHash, snapshot.snapshotHash);
      return snapshot;
    };
    const first = recovery.save(app, "owner", input);
    assert.equal(first.version, 1);
    assert.deepEqual(
      first.activities.map((a) => a.componentKey),
      snapshot.activities.map((a) => a.componentKey),
    );
    assert.deepEqual(recovery.save(app, "owner", input), { ...first, replayed: true });
    assert.throws(() => recovery.save(app, "owner", { ...input, notes: "changed" }), {
      status: 409,
    });
    schedule.recoverySnapshot = () => {
      throw new ApiError(404, "Removed");
    };
    // A later publication must never rebind activity evidence. Corrections can
    // only target the original immutable snapshot, including all-unresolved undo.
    assert.throws(
      () =>
        recovery.save(app, "owner", {
          ...input,
          expectedVersion: 1,
          operationId: "stale",
          snapshotHash: "0".repeat(64),
        }),
      { status: 409 },
    );
    const corrected = {
      ...input,
      expectedVersion: 1,
      operationId: "correct",
      activities: input.activities.map((a) => ({
        componentKey: a.componentKey,
        status: "unresolved",
        resolvedAt: null,
      })),
    };
    const second = recovery.save(app, "owner", corrected);
    assert.equal(second.version, 2);
    assert.equal(
      second.activities.every((a) => a.status === "unresolved"),
      true,
    );
    assert.deepEqual(recovery.save(app, "owner", input), { ...first, replayed: true });
    assert.equal(rows.length, 2);
    const history = recovery.get(app, "owner", { occurrenceKey: snapshot.occurrenceKey });
    assert.equal(history.latest.contentHash, second.contentHash);
    assert.equal(history.versions[0].contentHash, first.contentHash);
    assert.deepEqual(
      recovery.list(app, "owner", { start: snapshot.date, end: snapshot.date }).logs,
      [history.latest],
    );
    assert.equal(
      recovery.get(app, "other", { occurrenceKey: snapshot.occurrenceKey }).latest,
      null,
    );
    assert.throws(() => recovery.save(app, "other", input), { status: 404 });
    rows[0].data.payload.notes = "tampered";
    assert.throws(() => recovery.get(app, "owner", { occurrenceKey: snapshot.occurrenceKey }), {
      status: 409,
    });
  } finally {
    schedule.recoverySnapshot = original;
  }
});
test("recovery logs reject missing, duplicate, foreign activity keys and invented actuals", () => {
  const { snapshot, input } = fixture();
  assert.ok(recovery.validSnapshot(snapshot));
  assert.ok(recovery.normalize(input, snapshot));
  assert.equal(
    recovery.normalize({ ...input, activities: input.activities.slice(0, 1) }, snapshot),
    null,
  );
  assert.equal(
    recovery.normalize(
      { ...input, activities: [input.activities[0], input.activities[0]] },
      snapshot,
    ),
    null,
  );
  assert.equal(
    recovery.normalize(
      {
        ...input,
        activities: [
          input.activities[0],
          { ...input.activities[1], componentKey: "recovery:" + "3".repeat(64) },
        ],
      },
      snapshot,
    ),
    null,
  );
  assert.equal(
    recovery.normalize(
      {
        ...input,
        activities: [{ ...input.activities[0], actualDurationSeconds: 60 }, input.activities[1]],
      },
      snapshot,
    ),
    null,
  );
  assert.equal(
    recovery.normalize(
      { ...input, activities: [{ ...input.activities[0], resolvedAt: 1000 }, input.activities[1]] },
      snapshot,
    ),
    null,
  );
  assert.equal(recovery.validSnapshot({ ...snapshot, title: "Changed" }), false);
});
