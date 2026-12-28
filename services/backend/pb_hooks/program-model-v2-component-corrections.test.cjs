/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { serialize } = require("./program-model-v2-domain.cjs");
const { readProgram, overlay } = require("./program-model-v2-component-corrections.cjs");

test("verified corrections form a canonical, receipt-bound chain and fail closed on tampering", () => {
  const digest = (value) => createHash("sha256").update(value).digest("hex");
  global.$security = { sha256: digest };
  global.ApiError = class extends Error {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  };
  const record = (id, fields) => ({
    id,
    getString: (key) =>
      typeof fields[key] === "object" ? JSON.stringify(fields[key]) : (fields[key] ?? ""),
    getInt: (key) => fields[key],
  });
  const identity = {
    owner: "owner",
    programId: "program",
    executionId: "execution",
    receiptId: "receipt",
    snapshotHash: "snapshot",
    requestHash: "request",
  };
  const receipt = record("receipt", {
    owner: "owner",
    program: "program",
    execution: "execution",
    snapshot_hash: "snapshot",
    request_hash: "request",
  });
  const projection = {
    prescription: { components: [{ key: "a" }, { key: "b" }] },
    componentExecutions: [
      { componentKey: "b", status: "unresolved", resolvedAt: null },
      { componentKey: "a", status: "completed_as_prescribed", resolvedAt: 1 },
    ],
    componentResults: [{ componentKey: "a", actual: 42 }],
  };
  const receipts = new Map([["receipt", { row: receipt, projection }]]);
  const rows = [];
  const db = { hasTable: () => true, findRecordsByFilter: () => rows };
  const head = () => readProgram(db, "program", "owner", receipts).get("execution");
  const initial = head();
  assert.equal(
    initial.revision,
    digest(serialize({ kind: "v2_component_correction_root", ...identity })),
  );
  assert.equal(overlay(projection, initial).componentExecutions, projection.componentExecutions);
  const payload = {
    kind: "v2_component_correction",
    ...identity,
    version: 1,
    previousRevision: initial.revision,
    recordedAt: 2,
    componentExecutions: [{ componentKey: "a", status: "skipped", resolvedAt: 2 }],
  };
  const fields = {
    owner: "owner",
    program: "program",
    receipt: "receipt",
    version: 1,
    previous_hash: initial.revision,
    content_hash: digest(serialize(payload)),
    payload,
  };
  rows.push(record("correction", fields));
  const corrected = overlay(projection, head());
  assert.deepEqual(corrected.componentExecutions, payload.componentExecutions);
  assert.equal(corrected.componentResults, projection.componentResults);
  assert.equal(corrected.componentExecutionCorrectionCount, 1);
  for (const change of [
    { owner: "foreign" },
    { receipt: "foreign" },
    { version: 2 },
    { previous_hash: "broken" },
    { content_hash: "broken" },
    { payload: { ...payload, requestHash: "different" } },
    {
      payload: {
        ...payload,
        componentExecutions: [{ componentKey: "foreign", status: "unresolved", resolvedAt: null }],
      },
    },
  ]) {
    rows[0] = record("correction", { ...fields, ...change });
    assert.throws(head, { status: 409 });
  }
  rows[0] = record("correction", fields);
  rows.push(record("duplicate", fields));
  assert.throws(head, { status: 409 });
});
