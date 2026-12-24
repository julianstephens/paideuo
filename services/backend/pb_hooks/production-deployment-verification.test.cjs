/* oxlint-disable import/no-commonjs */
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const test = require("node:test");
const loaded = import("../../../scripts/verify-production-deployment.mjs");

const temp = (t) => {
  const dir = mkdtempSync(join(tmpdir(), "deploy-verify-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test("reviewed baseline permits hook-only release but blocks schema drift even on bypass", async (t) => {
  const { verifySchemaBaseline } = await loaded;
  const dir = temp(t);
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git("init");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "Test");
  mkdirSync(join(dir, "services/backend/pb_migrations"), { recursive: true });
  writeFileSync(join(dir, "services/backend/paideuo-collections.json"), "[]");
  git("add", ".");
  git("commit", "-m", "baseline");
  const baseline = git("rev-parse", "HEAD");
  writeFileSync(join(dir, "hook.js"), "// hook");
  git("add", ".");
  git("commit", "-m", "hook only");
  verifySchemaBaseline(baseline, dir);
  writeFileSync(join(dir, "services/backend/pb_migrations/new.js"), "// new schema");
  git("add", ".");
  git("commit", "-m", "schema");
  assert.throws(() => verifySchemaBaseline(baseline, dir), /schema differs/);
  verifySchemaBaseline(git("rev-parse", "HEAD"), dir);
  assert.throws(() => verifySchemaBaseline("main", dir), /full reviewed commit/);
  assert.throws(() => verifySchemaBaseline("f".repeat(40), dir), /unavailable/);
});

test("hook manifest rejects empty, missing and symlinked files; checks all dependencies", async (t) => {
  const { hookManifest, requiredHooks } = await loaded;
  const dir = temp(t);
  assert.throws(() => hookManifest(dir), /missing required hook/);
  for (const name of requiredHooks) writeFileSync(join(dir, name), name);
  mkdirSync(join(dir, "helpers"));
  writeFileSync(join(dir, "helpers", "support.cjs"), "original");
  const manifest = hookManifest(dir);
  assert.equal(manifest.trim().split("\n").length, requiredHooks.length + 1);
  assert.match(manifest, /  \.\/helpers\/support\.cjs/);
  assert.equal(manifest, hookManifest(dir));
  writeFileSync(join(dir, "helpers", "support.cjs"), "changed");
  assert.notEqual(manifest, hookManifest(dir));
  rmSync(join(dir, requiredHooks[0]));
  assert.throws(() => hookManifest(dir), /missing required hook/);
  writeFileSync(join(dir, requiredHooks[0]), "restored");
  if (process.platform !== "win32") {
    symlinkSync(join(dir, requiredHooks[0]), join(dir, "linked.js"));
    assert.throws(() => hookManifest(dir), /Unsupported hook file type/);
  }
});

const response = (status, body = { status, message: "response", data: {} }) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("route probe verifies health plus every protected endpoint and retries readiness only", async () => {
  const { verifyRoutes, protectedRoutes } = await loaded;
  const seen = [];
  let first = true;
  await verifyRoutes("https://example.invalid", {
    attempts: 2,
    sleep: async () => {},
    fetchImpl: async (url, options) => {
      assert.equal(options.redirect, "manual");
      seen.push(url.pathname);
      if (first) {
        first = false;
        return response(503);
      }
      return response(url.pathname === "/api/health" ? 200 : 401);
    },
  });
  assert.deepEqual(seen, ["/api/health", "/api/health", ...protectedRoutes]);
});

test("missing, unexpectedly public, redirected, HTML and fake auth responses fail closed", async () => {
  const { verifyRoutes } = await loaded;
  for (const bad of [
    () => response(404),
    () => response(200),
    () => response(302),
    () =>
      new Response("<html>Access denied</html>", {
        status: 403,
        headers: { "content-type": "text/html" },
      }),
    () => response(403, { message: "proxy denied" }),
  ]) {
    await assert.rejects(
      verifyRoutes("https://example.invalid", {
        sleep: async () => {},
        fetchImpl: async (url) => (url.pathname === "/api/health" ? response(200) : bad()),
      }),
    );
  }
});

test("persistent readiness failure does not pass", async () => {
  const { verifyRoutes } = await loaded;
  await assert.rejects(
    verifyRoutes("https://example.invalid", {
      attempts: 2,
      sleep: async () => {},
      fetchImpl: async () => response(504),
    }),
    /did not become ready/,
  );
});

test("live schema gate uses read-only schema requests and rejects drift", async () => {
  const { requiredLiveCollections, verifyLiveCollections, verifyLiveSchema } = await loaded;
  const ownerRule = '@request.auth.id != "" && owner = @request.auth.id';
  const collections = Object.entries(requiredLiveCollections).map(([name, fields]) => ({
    name,
    fields: fields.map((field) => ({
      name: field,
      values: field === "kind" ? ["publish_revision"] : undefined,
    })),
    listRule: ["paideuo_v2_revisions", "paideuo_v2_published_executions"].includes(name)
      ? ownerRule
      : null,
    viewRule: ["paideuo_v2_revisions", "paideuo_v2_published_executions"].includes(name)
      ? ownerRule
      : null,
    createRule: null,
    updateRule: null,
    deleteRule: null,
  }));
  const seen = [];
  await verifyLiveSchema({
    baseUrl: "https://example.invalid",
    email: "test@example.invalid",
    password: "test-only",
    fetchImpl: async (url, options) => {
      seen.push([url.pathname, options.method || "GET"]);
      assert.equal(options.redirect, "manual");
      if (options.method === "POST") return response(200, { token: "test" });
      assert.equal(options.headers.Authorization, "test");
      return response(200, { items: collections, totalPages: 1 });
    },
  });
  assert.deepEqual(seen, [
    ["/api/collections/_superusers/auth-with-password", "POST"],
    ["/api/collections", "GET"],
  ]);
  assert.throws(() => verifyLiveCollections(collections.slice(0, -1)), /missing required/);
  assert.throws(
    () => verifyLiveCollections([...collections, { name: "paideuo_v2_device_credentials" }]),
    /Retired/,
  );
  const broken = structuredClone(collections);
  broken[0].createRule = "";
  assert.throws(() => verifyLiveCollections(broken), /access rule/);
});
