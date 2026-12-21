/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const loaded = import(
  pathToFileURL(path.resolve(__dirname, "../../../scripts/sync-pocketbase-collections.mjs")).href
);

const field = (name, id, extra = {}) => ({ name, id, type: "text", ...extra });
const collection = (name, id, fields = [], indexes = []) => ({
  name,
  id,
  type: "base",
  fields,
  indexes,
  listRule: null,
});
const FOREIGN = collection("otherapp_tasks", "foreign00000001", [field("title", "text001")]);
const LIVE = collection(
  "paideuo_training_components",
  "paideuocomp001",
  [
    field("id", "textid", { system: true }),
    field("name", "textname"),
    field("custom", "textcustom"),
  ],
  ["CREATE INDEX live_only ON paideuo_training_components (custom)"],
);
const DESIRED = collection(
  "paideuo_training_components",
  LIVE.id,
  [
    field("id", "textid", { system: true }),
    field("name", "textname", { max: 200 }),
    field("exercise_id", "textexercise"),
  ],
  ["CREATE INDEX desired_idx ON paideuo_training_components (exercise_id)"],
);
const NEW = collection("paideuo_performance_definitions", "paideuoperf0001", [
  field("slug", "textslug"),
]);

test("scoped merge updates existing Paideuo fields without dropping live-only fields or indexes", async () => {
  const { planCollectionImport } = await loaded;
  const plan = planCollectionImport([DESIRED, NEW], [LIVE, FOREIGN]);
  assert.deepEqual(plan.created, [NEW.name]);
  assert.deepEqual(plan.updated, [LIVE.name]);
  assert.equal(plan.changes.length, 2);
  const merged = plan.changes[0];
  assert.deepEqual(
    merged.fields.map((entry) => entry.name),
    ["id", "name", "custom", "exercise_id"],
  );
  assert.equal(merged.fields.find((entry) => entry.name === "name").max, 200);
  assert.equal(merged.fields.find((entry) => entry.name === "custom").id, "textcustom");
  assert.deepEqual(merged.indexes, [
    "CREATE INDEX live_only ON paideuo_training_components (custom)",
    "CREATE INDEX desired_idx ON paideuo_training_components (exercise_id)",
  ]);
  assert.ok(plan.changes.every((entry) => entry.name.startsWith("paideuo_")));
});

test("does not import foreign collections and refuses collisions or unsafe field changes", async () => {
  const { planCollectionImport } = await loaded;
  assert.throws(() => planCollectionImport([FOREIGN], [FOREIGN]), /outside Paideuo/);
  assert.throws(
    () => planCollectionImport([collection(LIVE.name, "differentid00001")], [LIVE]),
    /ID differs/,
  );
  assert.throws(
    () => planCollectionImport([collection("paideuo_new", FOREIGN.id)], [FOREIGN]),
    /ID collision/,
  );
  const wrongType = collection(LIVE.name, LIVE.id, [field("name", "textname", { type: "number" })]);
  assert.throws(() => planCollectionImport([wrongType], [LIVE]), /Unsafe field/);
});

test("merges own schema through import with deleteMissing=false and leaves other repos intact", async () => {
  const { synchronizeCollections } = await loaded;
  const live = [LIVE, FOREIGN];
  const calls = [];
  const fetchImpl = async (url, options) => {
    const u = new URL(url);
    assert.equal(u.origin, "https://example.test");
    assert.equal(options.headers["CF-Access-Client-Id"], "access-client-id");
    assert.equal(options.headers["CF-Access-Client-Secret"], "access-client-secret");
    assert.equal(options.redirect, "manual");
    calls.push({ path: u.pathname, options });
    const respond = (body, status = 200) => ({
      ok: true,
      status,
      json: async () => body,
    });
    if (u.pathname.endsWith("/auth-with-password")) {
      assert.equal(options.headers.Authorization, undefined);
      return respond({ token: "secret" });
    }
    if (u.pathname.endsWith("/api/collections/import")) {
      const payload = JSON.parse(options.body);
      assert.equal(payload.deleteMissing, false);
      assert.equal(options.headers.Authorization, "secret");
      assert.equal(payload.collections.length, 2);
      assert.ok(payload.collections.every((entry) => entry.name.startsWith("paideuo_")));
      for (const next of payload.collections) {
        const index = live.findIndex((entry) => entry.name === next.name);
        if (index >= 0) live[index] = next;
        else live.push(next);
      }
      return respond(null, 204);
    }
    if (u.pathname === "/api/collections") {
      assert.equal(options.headers.Authorization, "secret");
      return respond({ items: [...live], totalPages: 1 });
    }
    throw new Error("Unexpected request " + url);
  };
  const config = {
    exported: [DESIRED, NEW],
    baseUrl: "https://example.test",
    email: "admin@example.test",
    password: "example",
    cfAccessClientId: "access-client-id",
    cfAccessClientSecret: "access-client-secret",
    fetchImpl,
  };
  assert.deepEqual(await synchronizeCollections(config), {
    created: [NEW.name],
    updated: [LIVE.name],
    skipped: 0,
    changes: [live.find((item) => item.name === LIVE.name), NEW],
  });
  assert.deepEqual(
    live.find((entry) => entry.name === FOREIGN.name),
    FOREIGN,
  );
  assert.equal(calls.filter((call) => call.path.endsWith("/import")).length, 1);
  const repeated = await synchronizeCollections(config);
  assert.deepEqual(
    { created: repeated.created, updated: repeated.updated, skipped: repeated.skipped },
    { created: [], updated: [], skipped: 2 },
  );
  assert.equal(calls.filter((call) => call.path.endsWith("/import")).length, 1);
});

test("rejects incomplete Cloudflare Access credentials before requesting PocketBase", async () => {
  const { synchronizeCollections } = await loaded;
  for (const credentials of [
    { cfAccessClientId: "access-client-id", cfAccessClientSecret: " " },
    { cfAccessClientSecret: "access-client-secret" },
  ]) {
    await assert.rejects(
      synchronizeCollections({
        exported: [NEW],
        baseUrl: "https://example.test",
        email: "admin@example.test",
        password: "example",
        ...credentials,
        fetchImpl: () => assert.fail("Unexpected request with incomplete Access credentials"),
      }),
      /Set both CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET/,
    );
  }
});

test("rejects failed authorization without importing", async () => {
  const { synchronizeCollections } = await loaded;
  for (const [response, diagnostic] of [
    [
      Response.json({ status: 403, message: "Server-only detail" }, { status: 403 }),
      /HTTP 403.*superuser IP allowlist/,
    ],
    [
      new Response("Server-only detail", {
        status: 403,
        headers: { "cf-mitigated": "challenge", "cf-ray": "abc123-EWR" },
      }),
      /HTTP 403.*Cloudflare challenged.*abc123-EWR/,
    ],
    [
      Response.json({ mfaId: "Server-only detail" }, { status: 401 }),
      /HTTP 401.*second authentication factor/,
    ],
    [Response.redirect("https://proxy.example.test/sign-in", 307), /HTTP 307/],
  ]) {
    const paths = [];
    await assert.rejects(
      synchronizeCollections({
        exported: [NEW],
        baseUrl: "https://example.test",
        email: "admin@example.test",
        password: "example",
        fetchImpl: async (url, options) => {
          paths.push(new URL(url).pathname);
          assert.equal(options.redirect, "manual");
          assert.equal(options.headers["CF-Access-Client-Id"], undefined);
          assert.equal(options.headers["CF-Access-Client-Secret"], undefined);
          return response;
        },
      }),
      (error) => {
        assert.match(error.message, diagnostic);
        assert.doesNotMatch(error.message, /Server-only detail|proxy\.example\.test/);
        return true;
      },
    );
    assert.deepEqual(paths, ["/api/collections/_superusers/auth-with-password"]);
  }
});

test("refuses legacy collection import when V2 authority schema is present", async () => {
  const { synchronizeCollections } = await loaded;
  const calls = [];
  await assert.rejects(
    synchronizeCollections({
      exported: [DESIRED, NEW],
      baseUrl: "https://example.test",
      email: "admin@example.test",
      password: "example",
      fetchImpl: async (url, options) => {
        const route = new URL(url).pathname;
        calls.push({ route, method: options.method });
        if (route.endsWith("/auth-with-password")) return Response.json({ token: "test-token" });
        if (route === "/api/collections")
          return Response.json({
            totalPages: 1,
            items: [LIVE, FOREIGN, collection("paideuo_v2_cutover_authority", "authority000001")],
          });
        assert.fail("Schema write attempted on V2 database");
      },
    }),
    /V2 authority schema detected/,
  );
  assert.deepEqual(
    calls.map((call) => call.route),
    ["/api/collections/_superusers/auth-with-password", "/api/collections"],
  );
});
