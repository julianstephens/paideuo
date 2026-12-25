/* oxlint-disable import/no-commonjs */
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createHash } = require("node:crypto");
const nativeRead = require("./program-model-v2-native-read.cjs");
const lifecycle = require("./program-model-v2-lifecycle.cjs");
const { list, save } = require("./program-model-v2-schedule-drafts.cjs");
const basis = "a".repeat(64);

test("saved exact sets are private, idempotent and stale after authority or lifecycle changes", (t) => {
  class ApiError extends Error {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  }
  class Record {
    constructor(_collection, data) {
      this.data = data;
      this.id = "draft-" + rows.length;
    }
    getString(key) {
      return typeof this.data[key] === "object"
        ? JSON.stringify(this.data[key])
        : String(this.data[key] ?? "");
    }
  }
  const rows = [];
  const table = "paideuo_v2_schedule_revision_drafts";
  const app = {
    findRecordsByFilter(name, _filter, _sort, _limit, _offset, params) {
      if (name === "paideuo_programs")
        return params.owner === "owner" && params.programId === "program" ? [{}] : [];
      assert.equal(name, table);
      return rows;
    },
    findCollectionByNameOrId(name) {
      assert.equal(name, table);
      return name;
    },
    save(row) {
      rows.push(row);
      row.data.created = "2026-12-25 12:00:00.000Z";
    },
    runInTransaction(fn) {
      fn(app);
    },
  };
  const globals = {
    ApiError,
    BadRequestError: class extends ApiError {
      constructor(message) {
        super(400, message);
      }
    },
    NotFoundError: class extends ApiError {
      constructor(message) {
        super(404, message);
      }
    },
    Record,
    $security: { sha256: (value) => createHash("sha256").update(value).digest("hex") },
  };
  for (const [key, value] of Object.entries(globals)) {
    const prior = global[key];
    global[key] = value;
    t.after(() => {
      if (prior === undefined) delete global[key];
      else global[key] = prior;
    });
  }
  let authority = { authorityVersion: 1, basis: { basisHash: basis } };
  let status = "active";
  t.mock.method(nativeRead, "read", () => authority);
  t.mock.method(lifecycle, "status", () => status);
  const body = {
    operationId: "save-1",
    expectedPublicationVersion: 1,
    expectedAuthorityBasis: basis,
    commands: [
      { commandId: "one", kind: "skip", scope: "occurrence", contributionIdentity: "member-1" },
    ],
  };
  const event = (input = body, owner = "owner") => ({
    app,
    auth: { id: owner },
    request: { pathValue: () => "program" },
    requestInfo: () => ({ body: input }),
    json: (status, value) => ({ status, value }),
  });
  const saved = save(event()).value;
  assert.equal(saved.state, "current");
  assert.deepEqual(list(event()).value, [saved]);
  assert.deepEqual(save(event()).value, saved);
  assert.equal(rows.length, 1);
  assert.throws(() => save(event({ ...body, commands: [] })), { status: 400 });
  assert.throws(
    () => save(event({ ...body, commands: [{ ...body.commands[0], reason: "changed" }] })),
    { status: 409 },
  );
  assert.throws(() => list(event(body, "other")), { status: 404 });
  assert.throws(() => save(event(body, "other")), { status: 404 });
  authority = { authorityVersion: 2, basis: { basisHash: "b".repeat(64) } };
  assert.equal(list(event()).value[0].state, "stale");
  assert.equal(save(event()).value.state, "stale");
  assert.throws(() => save(event({ ...body, operationId: "save-2" })), { status: 409 });
  authority = { authorityVersion: 1, basis: { basisHash: basis } };
  status = "completed";
  assert.equal(list(event()).value[0].state, "stale");
  assert.throws(() => save(event({ ...body, operationId: "save-2" })), { status: 409 });
  assert.equal(rows.length, 1);
  assert.deepEqual(list(event()).value[0].commands, body.commands);
});
