/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
global.__hooks = __dirname;
global.$security = { sha256: (x) => createHash("sha256").update(x).digest("hex") };
global.BadRequestError = class extends Error {
  constructor(m) {
    super(m);
    this.status = 400;
  }
};
global.NotFoundError = class extends Error {
  constructor(m) {
    super(m);
    this.status = 404;
  }
};
global.ApiError = class extends Error {
  constructor(status, m) {
    super(m);
    this.status = status;
  }
};
const { serialize } = require("./program-model-v2-domain.cjs");
const { acknowledgement } = require("./program-model-v2-result-integrity.cjs");
const { compare, verifiedQueueAttemptIds } = require("./program-model-v2-receipt-parity.cjs");
const sync = require("./program-model-v2-device-sync-api.cjs");
const hash = (x) => $security.sha256(serialize(x));
const row = (id, data) => ({
  id,
  data,
  getString: (k) => (typeof data[k] === "object" ? JSON.stringify(data[k]) : String(data[k] ?? "")),
  getInt: (k) => Number(data[k] ?? 0),
});
const setup = () => {
  const owner = "owner",
    programId = "prog",
    executionId = "exec";
  const p = {
    schemaVersion: 2,
    kind: "v2_published_execution",
    state: "published",
    programId,
    executionId,
    stagingId: "stage",
    logicalKey: "host-key",
    hostIdentity: "host",
    plannedLocalDate: "2027-01-06",
    timezone: "America/New_York",
    revision: 1,
    offlineSyncAuthority: "unverified",
    executionEnabled: false,
    completionEnabled: false,
    members: [
      {
        componentKey: "component",
        contributionIdentity: "contribution",
        trackKey: "primary",
        sourceRuleKey: "rule",
        recurrenceOrdinal: 1,
        prescriptionVersion: 1,
        prescriptionSnapshot: { title: "Climbing" },
        order: 0,
        required: true,
      },
    ],
  };
  const result = { sets: [{ reps: 5, load: 20 }] };
  const evidence = {
    schemaVersion: 2,
    kind: "v2_completion_attempt",
    programId,
    executionId,
    logicalKey: p.logicalKey,
    executionRevision: 1,
    attemptId: "attempt",
    operationId: "op",
    state: "finished",
    snapshotHash: hash(p),
    finishedAt: "2027-01-06T20:00:00Z",
    elapsedMs: 1000,
    componentResults: [
      {
        componentKey: "component",
        contributionIdentity: "contribution",
        resultHash: hash(result),
        result,
      },
    ],
  };
  const attempt = {
    executionId,
    attemptId: "attempt",
    operationId: "op",
    localState: "pending",
    localReceiptId: null,
    payload: structuredClone(evidence),
  };
  const receipt = row("receipt", {
    owner,
    program: programId,
    execution: executionId,
    publication: "publication",
    attempt_id: "attempt",
    operation_id: "op",
    execution_revision: 1,
    snapshot_hash: evidence.snapshotHash,
    request_hash: hash(evidence),
    evidence,
    acknowledgement: acknowledgement(evidence, "receipt", "accepted"),
  });
  const report = {
    schemaVersion: 2,
    kind: "v2_device_queue_observation",
    deviceKey: "old-key",
    operationId: "report-op",
    sequence: 1,
    publicationHash: "a".repeat(64),
    pendingAttemptIds: ["exec:attempt"],
    pendingCount: 1,
    queueHash: hash(["exec:attempt"]),
  };
  const reportRow = row("report-receipt", {
    owner,
    program: programId,
    device_key: report.deviceKey,
    operation_id: report.operationId,
    sequence: report.sequence,
    publication_hash: report.publicationHash,
    pending_attempt_ids: report.pendingAttemptIds,
    pending_count: 1,
    queue_hash: report.queueHash,
    request_hash: hash(report),
  });
  const localReport = {
    deviceKey: "old-key",
    sequence: 1,
    operationId: "report-op",
    localReceiptId: null,
    payload: structuredClone(report),
  };
  const records = {
    paideuo_programs: [row(programId, { owner })],
    paideuo_program_schedules: [],
    paideuo_v2_execution_results: [receipt],
    paideuo_v2_published_executions: [
      row("publication", {
        owner,
        program: programId,
        reservation: executionId,
        snapshot: p,
        snapshot_hash: hash(p),
        revision: 1,
      }),
    ],
    paideuo_v2_execution_reservations: [
      row(executionId, { owner, program: programId, staging: "stage" }),
    ],
    paideuo_v2_device_sync_reports: [reportRow],
  };
  let transactions = 0;
  const app = {
    runInTransaction: (fn) => {
      transactions++;
      fn(app);
    },
    findRecordsByFilter: (table, _filter, _sort, _limit, _offset, params) =>
      records[table].filter(
        (r) =>
          r.getString("owner") === params.owner &&
          (table === "paideuo_programs"
            ? r.id === params.programId
            : r.getString("program") === params.programId),
      ),
    save: () => assert.fail("Parity must never write"),
  };
  const request = {
    schemaVersion: 2,
    kind: "v2_receipt_parity_request",
    entries: [attempt],
    reports: [localReport],
  };
  const event = (body = request, user = owner) => ({
    app,
    auth: { id: user },
    request: { pathValue: () => programId },
    requestInfo: () => ({ body }),
    json: (status, data) => ({ status, data }),
  });
  return {
    event,
    request,
    attempt,
    localReport,
    records,
    receipt,
    reportRow,
    transactions: () => transactions,
  };
};
test("exact pending and acknowledged receipts are observational and atomic", () => {
  const x = setup(),
    before = JSON.stringify(x.records);
  const first = compare(x.event()).data;
  assert.equal(first.results[0].status, "matched_pending");
  assert.equal(first.results[0].serverReceiptId, "receipt");
  assert.equal(first.reportResults[0].status, "matched_pending");
  assert.equal(first.reportResults[0].serverReceiptId, "report-receipt");
  assert.equal(first.serverReceiptCount, 1);
  assert.equal(first.unverifiableServerReceiptCount, 0);
  assert.equal(first.ready, false);
  assert.equal(first.completionEnabled, false);
  assert.equal(x.transactions(), 1);
  x.attempt.localState = "acknowledged";
  x.attempt.localReceiptId = "receipt";
  x.localReport.localReceiptId = "report-receipt";
  const second = compare(x.event()).data;
  assert.equal(second.results[0].status, "matched_acknowledged");
  assert.equal(second.reportResults[0].status, "matched_acknowledged");
  assert.equal(JSON.stringify(x.records), before);
});
test("local content and receipt identity discrepancies never match", () => {
  const x = setup();
  x.attempt.payload.elapsedMs++;
  assert.equal(compare(x.event()).data.results[0].status, "conflicting_attempt_evidence");
  x.attempt.payload.elapsedMs--;
  x.attempt.localState = "acknowledged";
  x.attempt.localReceiptId = "wrong";
  x.localReport.localReceiptId = "wrong";
  const r = compare(x.event()).data;
  assert.equal(r.results[0].status, "conflicting_local_receipt");
  assert.equal(r.reportResults[0].status, "conflicting_local_receipt");
  x.attempt.localState = "pending";
  x.attempt.localReceiptId = null;
  delete x.attempt.payload.componentResults[0].result;
  assert.equal(compare(x.event()).data.results[0].status, "invalid_local_evidence");
});
test("corrupt or stale server evidence and malformed acknowledgement cannot clear local", () => {
  const x = setup();
  x.receipt.data.acknowledgement.confirmedComponents = [];
  x.reportRow.data.queue_hash = "0".repeat(64);
  const invalid = compare(x.event()).data;
  assert.equal(invalid.results[0].status, "unverifiable_server_receipt");
  assert.equal(invalid.unverifiableServerReceiptCount, 1);
  assert.equal(invalid.reportResults[0].status, "unverifiable_server_receipt");
  assert.equal(invalid.unverifiableServerReportCount, 1);
  x.receipt.data.acknowledgement = acknowledgement(x.receipt.data.evidence, "receipt", "accepted");
  x.records.paideuo_v2_published_executions[0].data.snapshot.revision = 2;
  assert.equal(compare(x.event()).data.results[0].status, "unverifiable_server_receipt");
});
test("missing and unrepresented receipts, operation collisions, duplicates and owner isolation", () => {
  const x = setup();
  const empty = compare(x.event({ ...x.request, entries: [], reports: [] })).data;
  assert.equal(empty.serverReceiptsNotRepresentedCount, 1);
  assert.equal(empty.serverReportsNotRepresentedCount, 1);
  assert.equal(empty.ready, false);
  x.attempt.operationId = "other";
  x.attempt.payload.operationId = "other";
  assert.equal(compare(x.event()).data.results[0].status, "conflicting_receipt_identity");
  x.records.paideuo_v2_execution_results = [];
  x.records.paideuo_v2_device_sync_reports = [];
  const missing = compare(x.event()).data;
  assert.equal(missing.results[0].status, "missing_server_receipt");
  assert.equal(missing.reportResults[0].status, "missing_server_receipt");
  assert.throws(
    () => compare(x.event(x.request, "intruder")),
    (e) => e.status === 404,
  );
  assert.throws(
    () => compare(x.event({ ...x.request, entries: [x.attempt, x.attempt] })),
    (e) => e.status === 400,
  );
  assert.throws(
    () => compare(x.event({ ...x.request, reports: [x.localReport, x.localReport] })),
    (e) => e.status === 400,
  );
});

test("historical queue receipt replay works after publication change, but a new stale report cannot", () => {
  const x = setup(),
    before = JSON.stringify(x.records);
  const original = x.localReport.payload;
  const event = x.event(original);
  const result = sync.report(event);
  assert.equal(result.status, 200);
  assert.equal(result.data.receiptId, "report-receipt");
  assert.equal(result.data.publicationHash, original.publicationHash);
  assert.equal(result.data.replayed, true);
  assert.equal(JSON.stringify(x.records), before);
  assert.throws(
    () => sync.report(x.event({ ...original, operationId: "new", sequence: 2 })),
    (e) => e.status === 409,
  );
  x.reportRow.data.queue_hash = "f".repeat(64);
  assert.throws(
    () => sync.report(event),
    (e) => e.status === 409,
  );
});

test("queue removal is allowed only by an integrity-verified unambiguous receipt", () => {
  const x = setup();
  const event = x.event();
  const app = event.app;
  const current = sync.context(app, "prog", "owner").fingerprint;
  const next = {
    ...x.localReport.payload,
    sequence: 2,
    operationId: "next",
    publicationHash: current,
    pendingAttemptIds: [],
    pendingCount: 0,
    queueHash: hash([]),
  };
  assert.deepEqual([...verifiedQueueAttemptIds(app, "prog", "owner")], ["exec:attempt"]);
  x.receipt.data.acknowledgement.confirmedComponents = [];
  assert.equal(verifiedQueueAttemptIds(app, "prog", "owner").size, 0);
  assert.throws(
    () => sync.report(x.event(next)),
    (e) => e.status === 409 && /Unacknowledged/.test(e.message),
  );
  x.receipt.data.acknowledgement = acknowledgement(x.receipt.data.evidence, "receipt", "accepted");
  // A duplicate receipt is corrupt even if one of the rows has a valid payload.
  x.records.paideuo_v2_execution_results.push(row("duplicate", { ...x.receipt.data }));
  assert.equal(verifiedQueueAttemptIds(app, "prog", "owner").size, 0);
  assert.throws(
    () => sync.report(x.event(next)),
    (e) => e.status === 409,
  );
  x.records.paideuo_v2_execution_results.pop();
  global.Record = class {
    constructor(_collection, data) {
      Object.assign(this, data);
      this.id = "next-receipt";
    }
  };
  const commit = x.event(next);
  let saved = 0;
  commit.app.findCollectionByNameOrId = () => ({});
  commit.app.save = () => {
    saved++;
  };
  assert.equal(sync.report(commit).status, 201);
  assert.equal(saved, 1);
});
