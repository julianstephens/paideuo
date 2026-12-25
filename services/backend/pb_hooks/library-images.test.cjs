/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const fixtures = require("../tests/fixtures/library-image-fixtures.json");
const format = require("./library-image-format.cjs");
const media = require("./library-images.cjs");
const owner = "111111111111111";
const other = "222222222222222";
const id = "333333333333333";
global.ApiError = class extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
};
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
test("bounded image format inspection accepts JPEG/PNG/WebP and rejects malformed, oversized and animated files", () => {
  for (const [name, encoded] of Object.entries(fixtures)) {
    const bytes = format.decodeBase64(encoded);
    assert.deepEqual(Buffer.from(bytes), Buffer.from(encoded, "base64"));
    assert.deepEqual(format.inspect(bytes), {
      contentType: "image/" + name,
      width: 320,
      height: 160,
    });
    assert.throws(() => format.inspect(bytes.slice(0, -2)));
  }
  for (const invalid of [
    "AAAA====",
    "Aa==",
    "A===",
    "AAAA\n",
    "data:image/png;base64,AAAA",
    "AA=A",
  ])
    assert.throws(() => format.decodeBase64(invalid));
  assert.throws(() => format.inspect(Buffer.from("<svg onload='alert(1)' />")));
  assert.throws(() => format.inspect(Buffer.alloc(format.MAX_UPLOAD + 1)));
  const png = Buffer.from(fixtures.png, "base64");
  png.writeUInt32BE(9000, 16);
  assert.throws(() => format.inspect(png));
  const animated = Buffer.concat([
    png.subarray(0, 33),
    Buffer.from([0, 0, 0, 0, 97, 99, 84, 76, 0, 0, 0, 0]),
    png.subarray(33),
  ]);
  animated.writeUInt32BE(320, 16);
  assert.throws(() => format.inspect(animated));
});
const fixture = () => {
  let sequence = 4;
  let rows = [];
  const parents = new Set([
    "exercise:" + owner + ":" + id,
    "routine:" + owner + ":" + id,
    "template:" + owner + ":" + id,
    "session:" + owner + ":stable-session:key",
  ]);
  const kinds = {
    paideuo_exercises: "exercise",
    paideuo_routines: "routine",
    paideuo_session_templates: "template",
    paideuo_v2_session_prescriptions: "session",
  };
  const now = "2026-12-25 00:00:00.000Z";
  global.Record = class {
    constructor() {
      this.id = String(sequence++).padStart(15, "0");
      this.fields = {};
    }
    set(key, value) {
      this.fields[key] = value;
    }
    getString(key) {
      return key === "variants" ? JSON.stringify(this.fields[key]) : (this.fields[key] ?? "");
    }
  };
  const db = {
    findCollectionByNameOrId: (name) => ({ name }),
    findRecordsByFilter: (table, filter, _sort, limit, _offset, params = {}) => {
      if (table === "paideuo_users") return params.id === owner ? [{}] : [];
      if (kinds[table])
        return parents.has(kinds[table] + ":" + params.owner + ":" + params.id) ? [{}] : [];
      let found = rows.filter(
        (r) =>
          (!params.owner || r.getString("owner") === params.owner) &&
          (!params.kind || r.getString("item_kind") === params.kind) &&
          (!params.id || r.getString("item_id") === params.id) &&
          (!params.state || r.getString("state") === params.state) &&
          (!filter.includes("state = 'active'") || r.getString("state") === "active") &&
          (!params.cutoff || r.getString("updated") < params.cutoff) &&
          (params.cursor === undefined || r.id > params.cursor),
      );
      return limit ? found.slice(0, limit) : found;
    },
    findRecordById: (_table, revision) => rows.find((r) => r.id === revision),
    save: (row) => {
      row.set("updated", now);
      if (!rows.includes(row)) rows.push(row);
    },
    delete: (row) => {
      rows = rows.filter((r) => r !== row);
    },
    runInTransaction: (fn) => fn(db),
  };
  const variants = {
    display: {
      metadata: { width: 320, height: 160, contentType: "image/png", byteSize: 3 },
      bytes: [1, 2, 3],
    },
    thumbnail: {
      metadata: { width: 128, height: 128, contentType: "image/png", byteSize: 3 },
      bytes: [1, 2, 3],
    },
  };
  const keys = new Set();
  const objects = {
    render: () => variants,
    put: (_owner, rev) => keys.add(rev),
    get: (_owner, rev) => {
      if (!keys.has(rev)) throw new ApiError(503, "unavailable");
      return [1, 2, 3];
    },
    remove: (_owner, rev) => keys.delete(rev),
  };
  return { db, objects, parents, keys, rows: () => rows };
};
test("all item kinds use owner-scoped identity and sessions retain a stable key", () => {
  const f = fixture();
  for (const kind of media.kinds) {
    const key = kind === "session" ? "stable-session:key" : id;
    assert.equal(media.get(f.db, owner, kind, key).image, null);
    const result = media.set(f.db, owner, kind, key, "none", [], f.objects);
    assert.equal(result.image.thumbnail.width, 128);
    assert.match(result.image.display.url, /^\/api\/paideuo\/library-images\//);
    assert.throws(() => media.get(f.db, other, kind, key), { status: 404 });
    assert.throws(
      () => media.content(f.db, other, kind, key, result.image.revision, "display", f.objects),
      { status: 404 },
    );
  }
  assert.equal(media.list(f.db, owner).items.length, 4);
  assert.equal(media.list(f.db, other).items.length, 0);
});
test("failed or racing replacement leaves previous cover active and retires uploaded receipts", () => {
  const f = fixture();
  const first = media.set(f.db, owner, "exercise", id, "none", [], f.objects).image.revision;
  assert.throws(() => media.set(f.db, owner, "exercise", id, "none", [], f.objects), {
    status: 409,
  });
  assert.throws(
    () =>
      media.set(f.db, owner, "exercise", id, first, [], {
        ...f.objects,
        put: (_o, rev) => {
          f.keys.add(rev);
          throw new ApiError(503, "unavailable");
        },
      }),
    { status: 503 },
  );
  assert.equal(media.get(f.db, owner, "exercise", id).image.revision, first);
  assert.equal(f.rows().filter((r) => r.getString("state") === "retired").length, 1);
  const next = media.set(f.db, owner, "exercise", id, first, [], f.objects).image.revision;
  assert.throws(() => media.content(f.db, owner, "exercise", id, first, "display", f.objects), {
    status: 404,
  });
  assert.throws(() => media.remove(f.db, owner, "exercise", id, first), { status: 409 });
  assert.equal(
    media.content(f.db, owner, "exercise", id, next, "display", f.objects).contentType,
    "image/png",
  );
  media.cleanup(f.db, f.objects, Date.parse("2026-12-27T00:00:00Z"));
  assert.deepEqual([...f.keys], [next]);
  assert.equal(media.get(f.db, owner, "exercise", id).image.revision, next);
  media.remove(f.db, owner, "exercise", id, next);
  assert.equal(media.get(f.db, owner, "exercise", id).image, null);
});
test("orphaned parents remove metadata immediately; retryable cleanup preserves rows during storage outage", () => {
  const f = fixture();
  const rev = media.set(f.db, owner, "exercise", id, "none", [], f.objects).image.revision;
  f.parents.clear();
  assert.throws(() => media.get(f.db, owner, "exercise", id), { status: 404 });
  assert.deepEqual(media.list(f.db, owner), { items: [] });
  // Use real current timestamp for the grace-period transition in the mock.
  media.cleanup(f.db, f.objects, Date.parse("2026-12-25T00:00:00Z"));
  assert.equal(f.rows()[0].getString("state"), "retired");
  media.cleanup(
    f.db,
    {
      ...f.objects,
      remove: () => {
        throw Error("storage outage");
      },
    },
    Date.parse("2026-12-27T00:00:00Z"),
  );
  assert.equal(f.rows().length, 1);
  assert.ok(f.keys.has(rev));
  media.cleanup(f.db, f.objects, Date.parse("2026-12-28T00:00:00Z"));
  assert.equal(f.rows().length, 0);
  assert.equal(f.keys.size, 0);
});

test("a concurrent successful replacement wins without deleting its active objects", () => {
  const f = fixture();
  const first = media.set(f.db, owner, "exercise", id, "none", [], f.objects).image.revision;
  let winner;
  assert.throws(
    () =>
      media.set(f.db, owner, "exercise", id, first, [], {
        ...f.objects,
        put: (_owner, revision) => {
          f.keys.add(revision);
          winner = media.set(f.db, owner, "exercise", id, first, [], f.objects).image.revision;
        },
      }),
    { status: 409 },
  );
  assert.equal(media.get(f.db, owner, "exercise", id).image.revision, winner);
  media.cleanup(f.db, f.objects, Date.parse("2026-12-27T00:00:00Z"));
  assert.deepEqual([...f.keys], [winner]);
});
