/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
global.__hooks = __dirname;
global.$security = { sha256: (value) => createHash("sha256").update(value).digest("hex") };
global.BadRequestError = class extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
};
global.ApiError = class extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
};
const {
  inspectExecution,
  nextTransition,
  state,
  validate,
} = require("./program-model-v2-download-authority.cjs");
const snapshotHash = "a".repeat(64);
const input = {
  operationId: "download:one",
  deviceKey: "android:device",
  executionId: "execution",
  publicationVersion: 1,
  snapshotHash,
};
const downloaded = {
  recordId: "download-record",
  operationId: "download:one",
  requestHash: "b".repeat(64),
  deviceKey: input.deviceKey,
  executionId: input.executionId,
  publicationVersion: 1,
  snapshotHash,
  publicationId: "publication-record",
  event: "downloaded",
  sequence: 1,
};

test("download authority state is explicit and ordered", () => {
  assert.deepEqual(state([], input.deviceKey, input.executionId), {
    state: "never-downloaded",
    event: null,
  });
  assert.deepEqual(state([downloaded], input.deviceKey, input.executionId), {
    state: "downloaded-unreleased",
    event: downloaded,
  });
  assert.throws(
    () => state([{ ...downloaded, sequence: 2 }], input.deviceKey, input.executionId),
    /sequence requires reconciliation/,
  );
});

test("download, release and redownload require exact forward transitions", () => {
  assert.equal(nextTransition([], input, "downloaded", "publication-record", false), 1);
  assert.throws(
    () => nextTransition([downloaded], input, "downloaded", "publication-record", false),
    /already protected/,
  );
  const release = {
    ...input,
    operationId: "release:one",
    downloadSequence: 1,
  };
  assert.equal(nextTransition([downloaded], release, "released", "publication-record", false), 2);
  assert.throws(
    () =>
      nextTransition(
        [downloaded],
        { ...release, downloadSequence: 2 },
        "released",
        "publication-record",
        false,
      ),
    /stale or ineligible/,
  );
  const released = { ...downloaded, recordId: "release-record", event: "released", sequence: 2 };
  assert.equal(state([downloaded, released], input.deviceKey, input.executionId).state, "released");
  assert.equal(
    nextTransition([downloaded, released], input, "downloaded", "publication-record", false),
    3,
  );
});

test("any unreleased device protects the execution", () => {
  const released = { ...downloaded, recordId: "release-record", event: "released", sequence: 2 };
  const otherDevice = {
    ...downloaded,
    recordId: "other-download",
    deviceKey: "android:other",
    operationId: "download:other",
  };
  assert.deepEqual(inspectExecution([downloaded, released], input.executionId), {
    state: "released",
    protected: false,
    protectedDevices: [],
  });
  const inspection = inspectExecution([downloaded, released, otherDevice], input.executionId);
  assert.equal(inspection.state, "downloaded-unreleased");
  assert.equal(inspection.protected, true);
  assert.deepEqual(
    inspection.protectedDevices.map((device) => device.deviceKey),
    ["android:other"],
  );
});

test("completed evidence permanently blocks release and redownload", () => {
  assert.throws(
    () => nextTransition([downloaded], input, "downloaded", "publication-record", true),
    /cannot be downloaded/,
  );
  assert.throws(
    () =>
      nextTransition(
        [downloaded],
        { ...input, operationId: "release:one", downloadSequence: 1 },
        "released",
        "publication-record",
        true,
      ),
    /permanently protects/,
  );
});

test("release requests require exact durable download sequence", () => {
  assert.deepEqual(validate(input, false), input);
  assert.throws(() => validate({ ...input, extra: true }, false), /Invalid/);
  assert.throws(() => validate({ ...input, downloadSequence: 0 }, true), /Invalid/);
  assert.doesNotThrow(() => validate({ ...input, downloadSequence: 1 }, true));
});

test("a release must follow and match the exact sealed download", () => {
  const release = { ...downloaded, recordId: "release-record", event: "released", sequence: 2 };
  for (const invalid of [
    [{ ...release, sequence: 1 }],
    [downloaded, { ...release, event: "downloaded" }],
    [downloaded, { ...release, snapshotHash: "c".repeat(64) }],
    [downloaded, { ...release, publicationId: "other" }],
    [downloaded, { ...release, publicationVersion: 2 }],
  ])
    assert.throws(() => inspectExecution(invalid, input.executionId), /reconciliation/);
});
