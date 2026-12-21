/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
global.__hooks = __dirname;
global.$security = { sha256: (s) => createHash("sha256").update(s).digest("hex") };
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
  constructor(s, m) {
    super(m);
    this.status = s;
  }
};
let counter = 0;
global.Record = class Record {
  constructor(collection, data) {
    this.collection = collection.name;
    this.values = { ...data };
    this.id = String(++counter).padStart(15, "0");
  }
  getString(k) {
    return String(this.values[k] ?? "");
  }
  set(k, v) {
    this.values[k] = v;
  }
};
const { enroll, prove } = require("./program-model-v2-device-credentials.cjs");
const setup = () => {
  const owner = "owner",
    programId = "program",
    deviceKey = "android:one";
  const records = new Map([
    ["paideuo_programs", [{ id: programId, getString: (k) => (k === "owner" ? owner : "") }]],
    ["paideuo_program_schedules", []],
    [
      "paideuo_v2_published_executions",
      [
        new Record(
          { name: "paideuo_v2_published_executions" },
          {
            owner,
            program: programId,
          },
        ),
      ],
    ],
    [
      "paideuo_v2_device_registry",
      [
        new Record(
          { name: "paideuo_v2_device_registry" },
          {
            owner,
            program: programId,
            device_key: deviceKey,
          },
        ),
      ],
    ],
    ["paideuo_v2_device_sync_reports", []],
    ["paideuo_v2_device_lifecycle", []],
    ["paideuo_v2_device_credentials", []],
  ]);
  const app = {
    findRecordsByFilter: (table, _filter, _sort, _limit, _offset, params = {}) =>
      (records.get(table) || []).filter(
        (row) =>
          (!params.programId ||
            (table === "paideuo_programs"
              ? row.id === params.programId
              : row.getString("program") === params.programId)) &&
          (!params.owner || row.getString("owner") === params.owner),
      ),
    runInTransaction: (fn) => fn(app),
    findCollectionByNameOrId: (name) => ({ name }),
    save: (row) => {
      const rows = records.get(row.collection) || [];
      if (!rows.includes(row)) rows.push(row);
      records.set(row.collection, rows);
    },
  };
  const event = (body) => ({
    app,
    auth: { id: owner },
    request: { pathValue: () => programId },
    requestInfo: () => ({ body }),
    json: (status, data) => ({ status, data }),
  });
  const secret = "b".repeat(64);
  const enrollment = {
    schemaVersion: 2,
    kind: "v2_installation_credential_enrollment",
    deviceKey,
    operationId: "cred:android-one",
    credentialHash: global.$security.sha256(secret),
  };
  const proof = {
    schemaVersion: 2,
    kind: "v2_installation_credential_proof",
    deviceKey,
    credential: secret,
  };
  return { records, app, event, enrollment, proof, owner, programId, deviceKey };
};
test("a declared installation can enroll only a digest and prove possession", () => {
  const x = setup();
  const first = enroll(x.event(x.enrollment));
  assert.equal(first.status, 201);
  assert.equal(first.data.credentialObserved, false);
  assert.equal(first.data.installationVerified, false);
  assert.equal(first.data.canExecute, false);
  assert.equal(first.data.enrolledDeviceSetVerified, false);
  const saved = x.records.get("paideuo_v2_device_credentials");
  assert.equal(saved.length, 1);
  assert.equal(saved[0].getString("credential_hash"), x.enrollment.credentialHash);
  assert.ok(!JSON.stringify(saved).includes(x.proof.credential));
  const repeat = enroll(x.event(x.enrollment));
  assert.equal(repeat.status, 200);
  assert.equal(repeat.data.replayed, true);
  assert.equal(saved.length, 1);
  const observed = prove(x.event(x.proof));
  assert.equal(observed.status, 200);
  assert.equal(observed.data.credentialObserved, true);
  assert.equal(observed.data.offlineSyncAuthority, "unverified");
  assert.equal(observed.data.completionEnabled, false);
});
test("credential proofs reject wrong secrets, foreign users and undeclared keys", () => {
  const x = setup();
  enroll(x.event(x.enrollment));
  assert.throws(
    () => prove(x.event({ ...x.proof, credential: "a".repeat(64) })),
    (error) => error.status === 403,
  );
  assert.throws(
    () => prove(x.event({ ...x.proof, deviceKey: "android:unknown" })),
    (error) => error.status === 409,
  );
  assert.throws(
    () => prove({ ...x.event(x.proof), auth: { id: "intruder" } }),
    (error) => error.status === 404,
  );
});
test("credential enrollment refuses replacement and contradictory retry", () => {
  const x = setup();
  enroll(x.event(x.enrollment));
  assert.throws(
    () =>
      enroll(
        x.event({
          ...x.enrollment,
          credentialHash: "a".repeat(64),
        }),
      ),
    (error) => error.status === 409,
  );
  x.records.get("paideuo_v2_device_lifecycle").push(
    new Record(
      { name: "paideuo_v2_device_lifecycle" },
      {
        owner: x.owner,
        program: x.programId,
        device_key: x.deviceKey,
        disposition: "lost",
      },
    ),
  );
  assert.throws(
    () => prove(x.event(x.proof)),
    (error) => error.status === 409,
  );
});

test("another declared device cannot reuse an enrolled credential digest", () => {
  const x = setup();
  enroll(x.event(x.enrollment));
  const second = "android:two";
  x.records
    .get("paideuo_v2_device_registry")
    .push(
      new Record(
        { name: "paideuo_v2_device_registry" },
        { owner: x.owner, program: x.programId, device_key: second },
      ),
    );
  assert.throws(
    () => enroll(x.event({ ...x.enrollment, deviceKey: second, operationId: "second" })),
    (error) => error.status === 409,
  );
  // Legacy/corrupt duplicates must not yield a successful proof either.
  x.records.get("paideuo_v2_device_credentials").push(
    new Record(
      { name: "paideuo_v2_device_credentials" },
      {
        owner: x.owner,
        program: x.programId,
        device_key: second,
        credential_hash: x.enrollment.credentialHash,
      },
    ),
  );
  assert.throws(
    () => prove(x.event(x.proof)),
    (error) => error.status === 409,
  );
});

const { preview, assertRoster } = require("./program-model-v2-device-roster.cjs");
const assertion = (x, state = preview(x.event(null)).data) => ({
  schemaVersion: 2,
  kind: "v2_device_roster_assertion",
  operationId: "roster:one",
  rosterHash: state.rosterHash,
  deviceKeys: state.deviceKeys,
  assertComplete: true,
});
test("explicit exact roster assertion is durable but grants no authority", () => {
  const x = setup();
  const before = preview(x.event(null)).data;
  assert.deepEqual(before.deviceKeys, [x.deviceKey]);
  assert.equal(before.currentAssertionCount, 0);
  const input = assertion(x, before);
  const saved = assertRoster(x.event(input));
  assert.equal(saved.status, 201);
  assert.equal(saved.data.current, true);
  assert.equal(saved.data.ownerAssertedComplete, true);
  assert.equal(saved.data.enrolledDeviceSetVerified, false);
  assert.equal(saved.data.executionEnabled, false);
  assert.equal(saved.data.completionEnabled, false);
  assert.equal(preview(x.event(null)).data.currentAssertionCount, 1);
  assert.equal(assertRoster(x.event(input)).status, 200);
  assert.throws(
    () => assertRoster(x.event({ ...input, rosterHash: "a".repeat(64) })),
    (error) => error.status === 409,
  );
  assert.throws(
    () => assertRoster({ ...x.event(input), auth: { id: "intruder" } }),
    (error) => error.status === 404,
  );
  assert.throws(
    () => preview({ ...x.event(null), auth: { id: "intruder" } }),
    (error) => error.status === 404,
  );
});

test("new declaration and lifecycle evidence invalidate assertion without erasing it", () => {
  const x = setup();
  const input = assertion(x);
  assertRoster(x.event(input));
  x.records
    .get("paideuo_v2_device_registry")
    .push(
      new Record(
        { name: "paideuo_v2_device_registry" },
        { owner: x.owner, program: x.programId, device_key: "android:two" },
      ),
    );
  const changed = preview(x.event(null)).data;
  assert.equal(changed.currentAssertionCount, 0);
  assert.equal(changed.historicalAssertionCount, 1);
  assert.equal(assertRoster(x.event(input)).data.current, false);
  assert.throws(
    () => assertRoster(x.event({ ...input, operationId: "new" })),
    (e) => e.status === 409,
  );
  const next = { ...assertion(x, changed), operationId: "new" };
  assertRoster(x.event(next));
  x.records
    .get("paideuo_v2_device_lifecycle")
    .push(
      new Record(
        { name: "paideuo_v2_device_lifecycle" },
        { owner: x.owner, program: x.programId, device_key: x.deviceKey, disposition: "lost" },
      ),
    );
  const after = preview(x.event(null)).data;
  assert.equal(after.currentAssertionCount, 0);
  assert.deepEqual(after.deviceKeys, [x.deviceKey, "android:two"]);
  assert.equal(after.historicalAssertionCount, 2);
  assert.throws(
    () =>
      assertRoster(
        x.event({ ...assertion(x, after), operationId: "third", deviceKeys: ["android:two"] }),
      ),
    (e) => e.status === 409,
  );
});

test("unknown queue identity, empty roster and incomplete assertions fail closed", () => {
  const x = setup();
  const input = assertion(x);
  assert.throws(
    () => assertRoster(x.event({ ...input, assertComplete: false })),
    (e) => e.status === 400,
  );
  assert.throws(
    () => assertRoster(x.event({ ...input, deviceKeys: [] })),
    (e) => e.status === 400,
  );
  assert.throws(
    () => assertRoster(x.event({ ...input, deviceKeys: [x.deviceKey, x.deviceKey] })),
    (e) => e.status === 400,
  );
  x.records
    .get("paideuo_v2_device_sync_reports")
    .push(
      new Record(
        { name: "paideuo_v2_device_sync_reports" },
        { owner: x.owner, program: x.programId, device_key: "android:unknown" },
      ),
    );
  const state = preview(x.event(null)).data;
  assert.deepEqual(state.unknownDeviceKeys, ["android:unknown"]);
  assert.throws(
    () => assertRoster(x.event(assertion(x, state))),
    (e) => e.status === 409,
  );
  x.records.set("paideuo_v2_device_registry", []);
  assert.ok(preview(x.event(null)).data.blockers.includes("no_declared_devices"));
});

test("credential enrollment changes the roster fingerprint without exposing the digest", () => {
  const x = setup();
  const input = assertion(x);
  assertRoster(x.event(input));
  enroll(x.event(x.enrollment));
  const state = preview(x.event(null)).data;
  assert.notEqual(state.rosterHash, input.rosterHash);
  assert.equal(state.currentAssertionCount, 0);
  assert.ok(!JSON.stringify(state).includes(x.enrollment.credentialHash));
});

test("account-wide terminal lifecycle and cross-program digest reuse block credentials", () => {
  const x = setup();
  enroll(x.event(x.enrollment));
  x.records.get("paideuo_v2_device_credentials").push(
    new Record(
      { name: "paideuo_v2_device_credentials" },
      {
        owner: x.owner,
        program: "other-program",
        device_key: "android:other",
        credential_hash: x.enrollment.credentialHash,
      },
    ),
  );
  assert.throws(
    () => prove(x.event(x.proof)),
    (e) => e.status === 409,
  );
  x.records.get("paideuo_v2_device_credentials").pop();
  x.records
    .get("paideuo_v2_device_lifecycle")
    .push(
      new Record(
        { name: "paideuo_v2_device_lifecycle" },
        { owner: x.owner, program: "other-program", device_key: x.deviceKey, disposition: "lost" },
      ),
    );
  assert.throws(
    () => prove(x.event(x.proof)),
    (e) => e.status === 409,
  );
  assert.throws(
    () => enroll(x.event(x.enrollment)),
    (e) => e.status === 409,
  );
});

test("account inventory retains terminal, replacement, and undeclared evidence across programs", () => {
  const x = setup();
  const { read } = require("./program-model-v2-device-account.cjs");
  x.records
    .get("paideuo_programs")
    .push({ id: "other-program", getString: (k) => (k === "owner" ? x.owner : "") });
  const add = (table, values) =>
    x.records
      .get(table)
      .push(new Record({ name: table }, { owner: x.owner, program: "other-program", ...values }));
  add("paideuo_v2_device_registry", { device_key: x.deviceKey });
  add("paideuo_v2_device_lifecycle", {
    device_key: x.deviceKey,
    disposition: "replaced",
    replacement_device_key: "android:replacement",
  });
  add("paideuo_v2_device_sync_reports", { device_key: "android:unknown" });
  add("paideuo_v2_device_credentials", {
    device_key: x.deviceKey,
    credential_hash: "f".repeat(64),
  });
  add("paideuo_v2_device_registry", { owner: "intruder", device_key: "android:foreign" });
  add("paideuo_v2_device_sync_reports", {
    program: "unowned-program",
    device_key: "android:unowned",
  });
  const data = read(x.event(null)).data;
  assert.equal(data.ownerId, x.owner);
  assert.equal(data.unresolvedRecordCount, 1);
  assert.equal(data.devices.filter((d) => d.deviceKey === x.deviceKey).length, 2);
  assert.ok(
    data.devices.filter((d) => d.deviceKey === x.deviceKey).every((d) => d.terminalAnywhere),
  );
  assert.ok(
    data.devices.some(
      (d) => d.deviceKey === "android:replacement" && d.replacementReferenceCount === 1,
    ),
  );
  assert.ok(
    data.devices.some((d) => d.deviceKey === "android:unknown" && d.declarationCount === 0),
  );
  assert.ok(!JSON.stringify(data).includes("android:foreign"));
  assert.ok(!JSON.stringify(data).includes("android:unowned"));
  assert.ok(!JSON.stringify(data).includes("f".repeat(64)));
  assert.equal(data.enrolledDeviceSetVerified, false);
  assert.equal(data.executionEnabled, false);
  assert.ok(data.devices.every((d) => !d.offlineEvidenceResolved && !d.safeToRetire));
});
