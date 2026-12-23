/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { serialize } = require("./program-model-v2-domain.cjs");
global.__hooks = __dirname;
global.$security = {
  sha256: (value) => createHash("sha256").update(value).digest("hex"),
};
global.ApiError = class extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
};
const { loadSuccessor, selectedChain } = require("./program-model-v2-selected-publication.cjs");
const digest = (value) => $security.sha256(serialize(value));
const fixture = () => {
  const owner = "owner",
    program = "program";
  const record = (id, fields) => ({
    id,
    fields,
    getString: (key) =>
      typeof fields[key] === "object" ? JSON.stringify(fields[key]) : String(fields[key] ?? ""),
    getInt: (key) => Number(fields[key] ?? 0),
  });
  const snapshot = (number, revision, date) => ({
    schemaVersion: 2,
    kind: "v2_published_execution",
    state: "published",
    programId: program,
    executionId: "execution" + number,
    stagingId: "stage" + number,
    logicalKey: "host:" + number,
    hostIdentity: "host-" + number,
    plannedLocalDate: date,
    timezone: "UTC",
    revision,
    offlineSyncAuthority: "unverified",
    executionEnabled: false,
    completionEnabled: false,
    members: [
      {
        contributionIdentity: "contribution:" + number,
        componentKey: "member:" + number,
        trackKey: "track",
        sourceRuleKey: "source:" + number,
        recurrenceOrdinal: number,
        prescriptionVersion: revision,
        prescriptionSnapshot: { title: "Workout " + number },
        order: 0,
        required: true,
      },
    ],
  });
  const first = snapshot(1, 1, "2027-01-02"),
    oldSecond = snapshot(2, 1, "2027-01-03"),
    movedSecond = snapshot(2, 2, "2027-01-04");
  const seal = (item) => digest(item);
  const publicationRows = [first, oldSecond, movedSecond].map((item, index) =>
    record(index === 2 ? "publication2-r2" : "publication" + (index + 1), {
      owner,
      program,
      reservation: item.executionId,
      logical_key: item.logicalKey,
      execution_key: "reserved:" + item.stagingId,
      revision: item.revision,
      snapshot: item,
      snapshot_hash: seal(item),
      operation_id: item.revision === 1 ? "publish-1" : "publish-2",
    }),
  );
  const initialIds = ["publication1", "publication2"];
  const selectedIds = ["publication1", "publication2-r2"];
  const publicationFingerprint = digest(
    [first, movedSecond].map((item) => ({
      executionId: item.executionId,
      snapshotHash: seal(item),
    })),
  );
  const basisHash = digest({
    kind: "v2_successor_authority_basis",
    programId: program,
    previousSelectionId: "selection1",
    version: 2,
    publicationFingerprint,
    selectedPublicationIds: selectedIds,
  });
  const successorResult = {
    kind: "v2_successor_publication",
    status: "published",
    programId: program,
    version: 2,
    previousSelectionId: "selection1",
    selectedPublicationIds: selectedIds,
    publicationFingerprint,
    basisHash,
    published: [
      {
        publicationId: "publication2-r2",
        executionId: movedSecond.executionId,
        logicalKey: movedSecond.logicalKey,
      },
    ],
  };
  const successorRequest = { operationId: "publish-2" };
  const revisions = [
    record("receipt1", {
      owner,
      program,
      kind: "publish",
      operation_id: "publish-1",
      request_hash: digest({ operationId: "publish-1" }),
      after_state: {
        publicationResult: {
          published: initialIds.map((id, index) => ({
            publicationId: id,
            executionId: [first, oldSecond][index].executionId,
          })),
        },
      },
    }),
    record("receipt2", {
      owner,
      program,
      kind: "publish_revision",
      operation_id: "publish-2",
      request_hash: digest(successorRequest),
      after_state: { revisionPublicationResult: successorResult },
    }),
  ];
  const selections = [
    record("selection1", {
      owner,
      program,
      version: 1,
      previous_selection: "",
      publication_receipt: "receipt1",
      operation_id: "activate-1",
      request_hash: "a".repeat(64),
      basis_hash: "b".repeat(64),
    }),
    record("selection2", {
      owner,
      program,
      version: 2,
      previous_selection: "selection1",
      publication_receipt: "receipt2",
      operation_id: "publish-2",
      request_hash: digest(successorRequest),
      basis_hash: basisHash,
    }),
  ];
  const tables = {
    paideuo_v2_publication_selections: selections,
    paideuo_v2_revisions: revisions,
    paideuo_v2_published_executions: publicationRows,
    paideuo_v2_execution_reservations: [first, oldSecond].map((item) =>
      record(item.executionId, {
        owner,
        program,
        staging: item.stagingId,
        logical_key: item.logicalKey,
        execution_key: "reserved:" + item.stagingId,
      }),
    ),
    paideuo_v2_execution_staging: [first, oldSecond].map((item) =>
      record(item.stagingId, {
        owner,
        program,
        logical_key: item.logicalKey,
      }),
    ),
  };
  const db = {
    findRecordsByFilter: (table, filter, _sort, _limit, _offset, params) =>
      tables[table].filter((row) => {
        const values = row.fields;
        return (
          (params.programId == null || values.program === params.programId) &&
          (params.id == null || row.id === params.id) &&
          (params.operationId == null || values.operation_id === params.operationId)
        );
      }),
  };
  return { db, tables, selections, successorResult };
};

test("selected successor retains one R1 snapshot and one stable identity at R2", () => {
  const f = fixture();
  const chain = selectedChain(f.db, "program", "owner");
  const selected = loadSuccessor(f.db, "program", "owner", chain[1]);
  assert.equal(selected.plan.items.length, 2);
  assert.deepEqual(
    selected.plan.items.map((item) => item.executionId),
    ["execution1", "execution2"],
  );
  assert.deepEqual(
    selected.plan.items.map((item) => item.revision),
    [1, 2],
  );
  assert.equal(selected.plan.items[1].plannedLocalDate, "2027-01-04");
});

test("selected successor rejects duplicate, foreign or tampered authority", () => {
  for (const mutate of [
    (f) => f.successorResult.selectedPublicationIds.push("publication1"),
    (f) => {
      f.selections[1].fields.owner = "other";
    },
    (f) => {
      f.successorResult.basisHash = "0".repeat(64);
      f.selections[1].fields.basis_hash = "0".repeat(64);
    },
  ]) {
    const f = fixture();
    mutate(f);
    const selections = () => selectedChain(f.db, "program", "owner");
    if (mutate.toString().includes("owner")) assert.throws(selections, /foreign/);
    else
      assert.throws(
        () => loadSuccessor(f.db, "program", "owner", selections()[1]),
        /reconciliation|incomplete|invalid/,
      );
  }
});
