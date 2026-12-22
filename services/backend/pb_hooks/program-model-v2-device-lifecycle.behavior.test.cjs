/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
global.__hooks = __dirname;
global.$security = { sha256: (s) => createHash("sha256").update(s).digest("hex") };
global.BadRequestError = class extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
};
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
let next = 0;
global.Record = class {
  constructor(collection, values) {
    this.collection = collection.name;
    this.values = { ...values };
    this.id = String(++next).padStart(15, "0");
  }
  getString(key) {
    return String(this.values[key] ?? "");
  }
  get(key) {
    return this.values[key];
  }
};
const { declare, list } = require("./program-model-v2-device-lifecycle.cjs");
const makeApp = () => {
  const tables = new Map();
  const table = (name) => {
    if (!tables.has(name)) tables.set(name, []);
    return tables.get(name);
  };
  const app = {
    tables,
    table,
    findCollectionByNameOrId: (name) => ({ name }),
    findRecordsByFilter: (name, _filter, _sort, _limit, _offset, params = {}) =>
      table(name).filter(
        (r) =>
          (name !== "paideuo_programs" || r.id === params.programId) &&
          (!params.programId ||
            name === "paideuo_programs" ||
            r.get("program") === params.programId) &&
          (!params.owner || r.get("owner") === params.owner),
      ),
    save: (r) => table(r.collection).push(r),
    runInTransaction: (fn) => fn(app),
  };
  const owner = "owner",
    programId = "program";
  const p = new Record({ name: "paideuo_programs" }, { owner });
  p.id = programId;
  app.save(p);
  app.save(
    new Record(
      { name: "paideuo_v2_published_executions" },
      {
        owner,
        program: programId,
      },
    ),
  );
  const register = (deviceKey) =>
    app.save(
      new Record(
        {
          name: "paideuo_v2_device_registry",
        },
        { owner, program: programId, device_key: deviceKey },
      ),
    );
  register("android:old");
  register("android:new");
  return { app, owner, programId, register };
};
const event = (app, body, owner = "owner") => ({
  app,
  auth: { id: owner },
  request: { pathValue: () => "program" },
  requestInfo: () => ({ body }),
  json: (status, data) => ({ status, data }),
});
const declaration = (overrides = {}) => ({
  schemaVersion: 2,
  kind: "v2_device_lifecycle_declaration",
  operationId: "lifecycle-op",
  deviceKey: "android:old",
  disposition: "replaced",
  replacementDeviceKey: "android:new",
  ...overrides,
});
test("owner-scoped replacement is append-only and idempotently replayed", () => {
  const { app } = makeApp();
  const first = declare(event(app, declaration()));
  assert.equal(first.status, 201);
  assert.equal(first.data.safeToRetire, false);
  assert.equal(first.data.offlineEvidenceResolved, false);
  const retry = declare(event(app, declaration()));
  assert.equal(retry.status, 200);
  assert.equal(retry.data.replayed, true);
  assert.equal(app.table("paideuo_v2_device_lifecycle").length, 1);
  const inventory = list(event(app));
  assert.equal(inventory.status, 200);
  assert.equal(inventory.data.events[0].replacementDeclared, true);
  assert.equal(inventory.data.events[0].safeToRetire, false);
});
test("conflicting replays and second declarations cannot erase first event", () => {
  const { app } = makeApp();
  declare(event(app, declaration()));
  assert.throws(
    () =>
      declare(
        event(
          app,
          declaration({
            disposition: "lost",
            replacementDeviceKey: undefined,
          }),
        ),
      ),
    (e) => e.status === 409,
  );
  assert.throws(
    () =>
      declare(
        event(
          app,
          declaration({
            operationId: "new-op",
            disposition: "lost",
            replacementDeviceKey: undefined,
          }),
        ),
      ),
    (e) => e.status === 409,
  );
  assert.equal(app.table("paideuo_v2_device_lifecycle").length, 1);
});
test("replacement must already be declared, and owner scope is enforced", () => {
  const { app } = makeApp();
  assert.throws(
    () =>
      declare(
        event(
          app,
          declaration({
            replacementDeviceKey: "android:missing",
          }),
        ),
      ),
    (e) => e.status === 409,
  );
  assert.throws(
    () => declare(event(app, declaration(), "another-owner")),
    (e) => e.status === 404,
  );
  assert.equal(app.table("paideuo_v2_device_lifecycle").length, 0);
});
test("lost device without a queue report is retained as unresolved", () => {
  const { app } = makeApp();
  const written = declare(
    event(
      app,
      declaration({
        disposition: "lost",
        replacementDeviceKey: undefined,
      }),
    ),
  );
  assert.equal(written.status, 201);
  const result = list(event(app)).data;
  assert.equal(result.events[0].disposition, "lost");
  assert.equal(result.events[0].sourceReported, false);
  assert.equal(result.events[0].offlineEvidenceResolved, false);
  assert.equal(result.enrolledDeviceSetVerified, false);
});
