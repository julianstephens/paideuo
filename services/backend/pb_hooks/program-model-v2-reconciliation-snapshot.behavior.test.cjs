/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
global.__hooks = __dirname;
global.$security = { sha256: (s) => createHash("sha256").update(s).digest("hex") };
global.NotFoundError = class extends Error {
  constructor(message) {
    super(message);
    this.status = 404;
  }
};
global.ApiError = class extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
};
const { serialize } = require("./program-model-v2-domain.cjs");
const { snapshot } = require("./program-model-v2-device-reconciliation-api.cjs");
const row = (id, values) => ({
  id,
  getString: (k) => String(values[k] ?? ""),
  getInt: (k) => Number(values[k] ?? 0),
  get: (k) => values[k],
});
const setup = () => {
  const owner = "owner",
    programId = "program";
  const tables = new Map([
    ["paideuo_programs", [row(programId, { owner })]],
    ["paideuo_program_schedules", []],
    [
      "paideuo_v2_published_executions",
      [
        row("execution", {
          owner,
          program: programId,
          reservation: "reservation",
          snapshot_hash: "a".repeat(64),
          revision: 1,
        }),
      ],
    ],
    [
      "paideuo_v2_device_registry",
      [
        row("declaration", {
          owner,
          program: programId,
          device_key: "android:one",
          label: "Phone",
        }),
      ],
    ],
    ["paideuo_v2_device_sync_reports", []],
    ["paideuo_v2_execution_results", []],
    ["paideuo_v2_device_lifecycle", []],
  ]);
  const app = {
    runInTransaction: (fn) => fn(app),
    findRecordsByFilter: (name, _filter, _sort, _limit, _offset, params = {}) =>
      (tables.get(name) || []).filter(
        (r) =>
          (!params.programId ||
            (name === "paideuo_programs"
              ? r.id === params.programId
              : r.get("program") === params.programId)) &&
          (!params.owner || r.get("owner") === params.owner),
      ),
  };
  const event = {
    app,
    auth: { id: owner },
    request: { pathValue: () => programId },
    json: (status, data) => ({ status, data }),
  };
  return { tables, event, owner, programId };
};
test("single reconciliation response has identical declared and missing identities", () => {
  const { event } = setup();
  const { status, data } = snapshot(event);
  assert.equal(status, 200);
  assert.equal(data.kind, "v2_device_reconciliation_snapshot");
  assert.equal(data.inventory.declaredDeviceCount, 1);
  assert.equal(data.diagnostics.declaredDeviceCount, 1);
  assert.deepEqual(data.diagnostics.missingDeviceKeys, ["android:one"]);
  assert.equal(data.inventory.unreportedDeclaredDeviceCount, 1);
  assert.equal(data.ready, false);
  assert.equal(data.offlineSyncAuthority, "unverified");
  assert.equal(data.diagnostics.enrolledDeviceSetVerified, false);
});
test("unknown reports and terminal lifecycle records remain visible together", () => {
  const { tables, event, owner, programId } = setup();
  const pending = [];
  tables.get("paideuo_v2_device_sync_reports").push(
    row("report", {
      owner,
      program: programId,
      device_key: "android:undeclared",
      sequence: 1,
      pending_attempt_ids: pending,
      pending_count: 0,
      queue_hash: global.$security.sha256(serialize(pending)),
      publication_hash: "b".repeat(64),
    }),
  );
  tables.get("paideuo_v2_device_lifecycle").push(
    row("lost", {
      owner,
      program: programId,
      device_key: "android:one",
      disposition: "lost",
    }),
  );
  const result = snapshot(event).data;
  assert.deepEqual(result.inventory.unknownReportKeys, ["android:undeclared"]);
  assert.deepEqual(result.diagnostics.unknownReportKeys, ["android:undeclared"]);
  assert.deepEqual(result.diagnostics.staleDeviceKeys, ["android:undeclared"]);
  assert.equal(result.diagnostics.terminalDevices[0].safeToRetire, false);
  assert.equal(result.inventory.executionEnabled, false);
  assert.equal(result.diagnostics.completionEnabled, false);
});
test("foreign user cannot read another owner's V2 reconciliation snapshot", () => {
  const { event } = setup();
  event.auth.id = "intruder";
  assert.throws(
    () => snapshot(event),
    (error) => error.status === 404,
  );
});

test("the combined reconciliation read uses one transaction", () => {
  const { event } = setup();
  let transactions = 0;
  event.app.runInTransaction = (fn) => {
    transactions++;
    return fn(event.app);
  };
  snapshot(event);
  assert.equal(transactions, 1);
});
test("duplicate device declarations fail closed rather than hide ambiguous inventory", () => {
  const { tables, event, owner, programId } = setup();
  tables.get("paideuo_v2_device_registry").push(
    row("duplicate", {
      owner,
      program: programId,
      device_key: "android:one",
    }),
  );
  assert.throws(
    () => snapshot(event),
    (error) => error.status === 409,
  );
});
test("duplicate report sequences fail closed, including empty queues", () => {
  const { tables, event, owner, programId } = setup();
  const pending = [];
  for (const id of ["one", "two"])
    tables.get("paideuo_v2_device_sync_reports").push(
      row(id, {
        owner,
        program: programId,
        device_key: "android:one",
        sequence: 1,
        pending_attempt_ids: pending,
        pending_count: 0,
        queue_hash: global.$security.sha256(serialize(pending)),
        publication_hash: "a".repeat(64),
      }),
    );
  assert.throws(
    () => snapshot(event),
    (error) => error.status === 409,
  );
});
