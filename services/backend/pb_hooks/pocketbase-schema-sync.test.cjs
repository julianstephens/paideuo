/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const loaded = import(pathToFileURL(path.resolve(__dirname,
  "../../../scripts/sync-pocketbase-collections.mjs")).href);

const definition = (name, id) => ({ name, id, type: "base", fields: [] });
const OLD = definition("paideuo_users", "paideuouser0001");
const NEW = definition("paideuo_performance_definitions", "paideuoperf0001");

test("import selection excludes existing names and does not permit ID conflicts", async () => {
  const { selectNewCollections } = await loaded;
  assert.deepEqual(selectNewCollections([OLD, NEW], [OLD]), [NEW]);
  assert.deepEqual(selectNewCollections([OLD], [OLD]), []);
  assert.throws(() => selectNewCollections([OLD], [
    definition(OLD.name, "anotherowner001"),
  ]), /ID differs/);
  assert.throws(() => selectNewCollections([NEW], [
    definition("another_collection", NEW.id),
  ]), /ID collision/);
});

test("imports only missing collections and always sets deleteMissing false", async () => {
  const { synchronizeNewCollections } = await loaded;
  const live = [OLD];
  const calls = [];
  const fetchImpl = async (url, options) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, options });
    const respond = (body, status = 200) => ({
      ok: true, status, json: async () => body,
    });
    if (u.pathname.endsWith("/auth-with-password")) return respond({ token: "secret" });
    if (u.pathname.endsWith("/api/collections/import")) {
      const payload = JSON.parse(options.body);
      assert.deepEqual(payload, { collections: [NEW], deleteMissing: false });
      assert.equal(options.headers.Authorization, "secret");
      live.push(...payload.collections);
      return respond(null, 204);
    }
    if (u.pathname === "/api/collections") {
      assert.equal(options.headers.Authorization, "secret");
      return respond({ items: [...live], totalPages: 1 });
    }
    throw new Error("Unexpected request " + url);
  };
  const config = {
    exported: [OLD, NEW], baseUrl: "https://example.test",
    email: "admin@example.test", password: "example",
    fetchImpl,
  };
  assert.deepEqual(await synchronizeNewCollections(config), {
    created: [NEW.name], skipped: 1,
  });
  assert.equal(calls.filter(c => c.path.endsWith("/import")).length, 1);
  assert.deepEqual(await synchronizeNewCollections(config), {
    created: [], skipped: 2,
  });
  assert.equal(calls.filter(c => c.path.endsWith("/import")).length, 1);
});

test("refuses auth failure and never sends import request", async () => {
  const { synchronizeNewCollections } = await loaded;
  const paths = [];
  const fetchImpl = async url => {
    paths.push(new URL(url).pathname);
    return { ok: false, status: 403 };
  };
  await assert.rejects(synchronizeNewCollections({
    exported: [NEW], baseUrl: "https://example.test",
    email: "admin@example.test", password: "wrong", fetchImpl,
  }), /HTTP 403/);
  assert.ok(!paths.some(p => p.endsWith("/import")));
});
