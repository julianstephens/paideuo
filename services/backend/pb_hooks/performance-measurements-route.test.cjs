/* oxlint-disable import/no-commonjs */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

const hooksDir = __dirname;
const rootDir = path.resolve(hooksDir, "../../..");
const workflow = fs.readFileSync(
  path.join(rootDir, ".github/workflows/release.yml"), "utf8",
);

test("Measurements API registers the definitions route behind account authentication", () => {
  const routes = [];
  const authentication = { kind: "paideuo-users-auth" };
  const context = {
    $apis: {
      requireAuth(collection) {
        assert.equal(collection, "paideuo_users");
        return authentication;
      },
    },
    routerAdd(method, route, handler, middleware) {
      routes.push({ method, route, handler, middleware });
    },
  };
  const source = fs.readFileSync(
    path.join(hooksDir, "performance-measurements-v1.pb.js"), "utf8",
  );
  vm.runInNewContext(source, context, { filename: "performance-measurements-v1.pb.js" });

  const definition = routes.find((route) =>
    route.method === "GET" &&
    route.route === "/api/paideuo/v1/performance-measurements/definitions",
  );
  assert.ok(definition, "The web and Android definitions route must be registered");
  assert.equal(definition.middleware, authentication);
  assert.equal(typeof definition.handler, "function");
  assert.ok(routes.some((route) => route.route.endsWith("/records")));
});

test("release deployment includes new hook files and migrations, with route smoke check", () => {
  assert.match(workflow, /services\/backend\/pb_hooks\/\*\*/);
  assert.match(workflow, /services\/backend\/pb_migrations\/\*\*/);
  assert.match(workflow, /steps\.detect\.outputs\.any_changed/);
  assert.doesNotMatch(workflow, /steps\.detect\.outputs\.any_modified/);
  assert.match(workflow, /tar -cf - -C services\/backend\/pb_migrations/);
  assert.match(workflow, /performance-measurements-v1\.pb\.js/);
  assert.match(workflow, /performance-measurements-v1\.js/);
  assert.match(workflow, /1760000051_performance_measurements_v1\.js/);
  assert.match(workflow, /Measurements endpoint is registered/);
  assert.match(workflow, /status.*404/);
});
