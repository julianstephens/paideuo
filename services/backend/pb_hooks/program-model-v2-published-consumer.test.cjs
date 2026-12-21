/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { serialize } = require("./program-model-v2-domain.cjs");
const { publishedSnapshot } = require("./program-model-v2-published-consumer.cjs");
const fixture = () => {
  const snapshot = {
    schemaVersion: 2,
    kind: "v2_published_execution",
    state: "published",
    programId: "program1",
    executionId: "execution1",
    stagingId: "stage1",
    logicalKey: "v2-host:climb:1",
    hostIdentity: "climb:1",
    plannedLocalDate: "2027-01-06",
    timezone: "America/New_York",
    revision: 1,
    executionEnabled: false,
    completionEnabled: false,
    offlineSyncAuthority: "unverified",
    members: [
      {
        contributionIdentity: "climb:1",
        componentKey: "v2-member:climb:1",
        trackKey: "primary",
        sourceRuleKey: "climb",
        recurrenceOrdinal: 1,
        prescriptionVersion: 3,
        prescriptionSnapshot: { title: "Climbing" },
        order: 0,
        required: true,
      },
    ],
  };
  const digest = (x) => createHash("sha256").update(x).digest("hex");
  const wrap = (id, values) => ({
    id,
    getString: (key) => values[key] ?? "",
    getInt: (key) => values[key] ?? 0,
  });
  const stage = wrap("stage1", {
    program: "program1",
    owner: "owner1",
    logical_key: "v2-host:climb:1",
    host_identity: "climb:1",
    planned_local_date: "2027-01-06",
    timezone: "America/New_York",
  });
  const reservation = wrap("execution1", {
    staging: "stage1",
    program: "program1",
    owner: "owner1",
    logical_key: "v2-host:climb:1",
    execution_key: "reservation:stage1",
  });
  const publication = wrap("published1", {
    reservation: "execution1",
    program: "program1",
    owner: "owner1",
    logical_key: "v2-host:climb:1",
    execution_key: "reservation:stage1",
    revision: 1,
    snapshot: JSON.stringify(snapshot),
    snapshot_hash: digest(serialize(snapshot)),
  });
  return { snapshot, digest, stage, reservation, publication };
};
test("sealed V2 publication returns provenance without V1 session fields", () => {
  const f = fixture();
  const read = publishedSnapshot(f.publication, f.reservation, f.stage, f.digest);
  assert.deepEqual(read, f.snapshot);
  assert.equal(read.members[0].prescriptionVersion, 3);
  assert.equal(read.executionEnabled, false);
  assert.equal(Object.hasOwn(read, "sessionId"), false);
});
test("changed snapshot contents fail even if execution IDs are stable", () => {
  const f = fixture();
  const mutated = {
    ...f.snapshot,
    members: [{ ...f.snapshot.members[0], prescriptionVersion: 4 }],
  };
  const row = {
    ...f.publication,
    getString: (key) =>
      key === "snapshot" ? JSON.stringify(mutated) : f.publication.getString(key),
  };
  assert.throws(() => publishedSnapshot(row, f.reservation, f.stage, f.digest), /checksum/);
});
test("staging or reservation mismatches fail closed", () => {
  const f = fixture();
  const changedStage = {
    ...f.stage,
    getString: (key) => (key === "planned_local_date" ? "2027-01-07" : f.stage.getString(key)),
  };
  assert.throws(
    () => publishedSnapshot(f.publication, f.reservation, changedStage, f.digest),
    /mismatch/,
  );
  const changedReservation = {
    ...f.reservation,
    getString: (key) => (key === "logical_key" ? "other" : f.reservation.getString(key)),
  };
  assert.throws(
    () => publishedSnapshot(f.publication, changedReservation, f.stage, f.digest),
    /mismatch/,
  );
});
test("invalid publication schema cannot impersonate an executable session", () => {
  const f = fixture();
  const bad = { ...f.snapshot, executionEnabled: true };
  const row = {
    ...f.publication,
    getString: (key) => (key === "snapshot" ? JSON.stringify(bad) : f.publication.getString(key)),
  };
  assert.throws(
    () => publishedSnapshot(row, f.reservation, f.stage, f.digest),
    /offline synchronization cutover/,
  );
});

const { read, index } = require("./program-model-v2-published-consumer.cjs");
const collectionFixture = () => {
  const f = fixture();
  const wrap = (id, values) => ({ id, getString: (key) => values[key] ?? "" });
  const receipt = wrap("receipt1", {
    program: "program1",
    owner: "owner1",
    kind: "publish",
    after_state: JSON.stringify({
      publicationResult: {
        programId: "program1",
        publishedCount: 1,
        published: [{ publicationId: "published1", executionId: "execution1" }],
        publicationFingerprint: f.digest(
          serialize([
            {
              reservationId: "execution1",
              executionKey: "reservation:stage1",
              snapshot: f.snapshot,
            },
          ]),
        ),
      },
    }),
  });
  const tables = {
    paideuo_programs: [
      wrap("program1", { owner: "owner1", name: "Plan" }),
      wrap("foreign", { owner: "owner2", name: "Other" }),
    ],
    paideuo_v2_published_executions: [f.publication],
    paideuo_v2_execution_reservations: [f.reservation],
    paideuo_v2_execution_staging: [f.stage],
    paideuo_v2_revisions: [receipt],
  };
  let transaction = false;
  const db = {
    runInTransaction: (fn) => {
      transaction = true;
      try {
        fn(db);
      } finally {
        transaction = false;
      }
    },
    findRecordsByFilter: (table, filter, sort, limit, offset, { owner, programId }) => {
      assert.equal(transaction, true);
      return tables[table].filter(
        (r) =>
          r.getString("owner") === owner &&
          (!programId ||
            (table === "paideuo_programs" ? r.id : r.getString("program")) === programId),
      );
    },
  };
  global.$security = { sha256: f.digest };
  global.ApiError = class extends Error {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  };
  global.NotFoundError = class extends Error {};
  const event = {
    app: db,
    auth: { id: "owner1" },
    request: { pathValue: () => "program1" },
    json: (status, value) => ({ status, value }),
  };
  return { ...f, tables, event, wrap };
};
test("published collection verifies the complete receipt and returns a seal per execution", () => {
  const f = collectionFixture();
  const response = read(f.event);
  assert.equal(response.status, 200);
  assert.deepEqual(response.value.items, [f.snapshot]);
  assert.deepEqual(response.value.seals, [
    { executionId: "execution1", snapshotHash: f.digest(serialize(f.snapshot)) },
  ]);
  f.tables.paideuo_v2_published_executions = [];
  assert.throws(() => read(f.event), /original receipt/);
  assert.equal(index(f.event).value.programs[0].publishedCount, 0);
});
test("a modified and resealed publication cannot override the original receipt", () => {
  const f = collectionFixture();
  const changed = {
    ...f.snapshot,
    members: [{ ...f.snapshot.members[0], prescriptionVersion: 4 }],
  };
  f.tables.paideuo_v2_published_executions = [
    {
      ...f.publication,
      getString: (key) =>
        key === "snapshot"
          ? JSON.stringify(changed)
          : key === "snapshot_hash"
            ? f.digest(serialize(changed))
            : f.publication.getString(key),
    },
  ];
  assert.throws(() => read(f.event), /original receipt/);
});
test("owner-scoped discovery reports missing program references without exposing foreign rows", () => {
  const f = collectionFixture();
  f.tables.paideuo_v2_published_executions.push(
    f.wrap("orphan", { program: "missing", owner: "owner1" }),
    f.wrap("other", { program: "foreign", owner: "owner2" }),
  );
  const value = index(f.event).value;
  assert.deepEqual(value.programs, [{ programId: "program1", name: "Plan", publishedCount: 1 }]);
  assert.equal(value.unresolvedRecordCount, 1);
  assert.equal(value.executionEnabled, false);
});
