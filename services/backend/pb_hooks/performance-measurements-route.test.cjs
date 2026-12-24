/* oxlint-disable import/no-commonjs */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

const hooksDir = __dirname;
const rootDir = path.resolve(hooksDir, "../../..");
const workflow = fs.readFileSync(path.join(rootDir, ".github/workflows/release.yml"), "utf8");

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
  const source = fs.readFileSync(path.join(hooksDir, "performance-measurements-v1.pb.js"), "utf8");
  vm.runInNewContext(source, context, { filename: "performance-measurements-v1.pb.js" });

  const definition = routes.find(
    (route) =>
      route.method === "GET" &&
      route.route === "/api/paideuo/v1/performance-measurements/definitions",
  );
  assert.ok(definition, "The web and Android definitions route must be registered");
  assert.equal(definition.middleware, authentication);
  assert.equal(typeof definition.handler, "function");
  assert.ok(routes.some((route) => route.route.endsWith("/records")));
});

test("production collections export defines the Measurements collections", () => {
  const collections = JSON.parse(
    fs.readFileSync(path.join(rootDir, "services/backend/paideuo-collections.json"), "utf8"),
  );
  const byName = (name) => collections.find((collection) => collection.name === name);
  const definitions = byName("paideuo_performance_definitions");
  const records = byName("paideuo_performance_records");
  assert.ok(definitions);
  assert.ok(records);
  assert.equal(byName("paideuo_measurement_definitions"), undefined);
  assert.equal(byName("paideuo_measurement_attempts"), undefined);
  for (const name of [
    "slug",
    "version",
    "name",
    "description",
    "instructions",
    "category",
    "source",
    "owner",
    "status",
    "sort_order",
    "fields",
    "comparison",
  ])
    assert.ok(
      definitions.fields.some((field) => field.name === name),
      name,
    );
  for (const name of [
    "owner",
    "definition_id",
    "definition_version",
    "definition_snapshot",
    "recorded_at",
    "local_date",
    "notes",
    "values",
    "operation_id",
    "request_hash",
    "revision",
  ])
    assert.ok(
      records.fields.some((field) => field.name === name),
      name,
    );
  for (const collection of [definitions, records]) {
    const owner = collection.fields.find((field) => field.name === "owner");
    assert.equal(owner.type, "relation");
    assert.equal(owner.collectionId, byName("paideuo_users").id);
    assert.ok(collection.indexes.some((index) => index.includes("owner")));
    assert.equal(
      new Set(collection.fields.map((field) => field.id)).size,
      collection.fields.length,
      "field IDs should be unique within a collection",
    );
  }
  assert.equal(records.fields.find((field) => field.name === "owner").required, true);
  assert.ok(
    definitions.indexes.some((index) => index.includes("UNIQUE INDEX idx_perf_def_slug_version")),
  );
  assert.ok(records.indexes.some((index) => index.includes("UNIQUE INDEX idx_perf_rec_operation")));
});

test("production schema export retains the exercise library used by the current backend", () => {
  const collections = JSON.parse(
    fs.readFileSync(path.join(rootDir, "services/backend/paideuo-collections.json"), "utf8"),
  );
  const byName = (name) => collections.find((collection) => collection.name === name);
  const exercises = byName("paideuo_exercises");
  assert.ok(exercises, "The current exercise-library API requires this collection");
  for (const name of ["owner", "name", "is_loaded", "equipment", "instructions"]) {
    assert.ok(
      exercises.fields.some((field) => field.name === name),
      name,
    );
  }
  assert.equal(
    exercises.fields.find((field) => field.name === "owner").collectionId,
    byName("paideuo_users").id,
  );
  assert.equal(exercises.fields.find((field) => field.name === "owner").required, true);
  assert.deepEqual(exercises.fields.find((field) => field.name === "equipment").values, [
    "barbell",
    "dumbbell",
    "kettlebell",
    "exercise band",
  ]);
  assert.ok(exercises.indexes.some((index) => index.includes("idx_exercises_owner_name")));
  const components = byName("paideuo_training_components");
  assert.equal(components.fields.find((field) => field.name === "exercise_id")?.max, 15);
});

test("release deploys new hooks and guards schema synchronization", async () => {
  const deploy = workflow.split("  deploy-hooks:")[1]?.split("  build-docs:")[0];
  assert.ok(deploy);
  for (const value of [
    "services/backend/pb_hooks/**",
    "services/backend/paideuo-collections.json",
    "services/backend/pb_migrations/**",
    "steps.detect.outputs.any_changed",
    "scripts/sync-pocketbase-collections.mjs",
    "node scripts/verify-production-deployment.mjs manifest",
    "sha256sum -c -",
    "node scripts/verify-production-deployment.mjs routes",
  ])
    assert.ok(deploy.includes(value), `Missing workflow guard: ${value}`);
  assert.ok(!deploy.includes("steps.detect.outputs.any_modified"));
  assert.ok(!deploy.includes("migrate up"));
  assert.ok(!deploy.includes("node scripts/sync-pocketbase-collections.mjs"));
  const preflight = workflow.split("  schema-preflight:")[1]?.split("  build-and-push:")[0];
  assert.ok(preflight.includes("vars.PB_SKIP_SCHEMA_SYNC != 'true'"));
  assert.ok(preflight.includes("node scripts/verify-production-deployment.mjs live-schema"));
  assert.ok(deploy.includes("steps.target.outputs.container_id"));

  const checksum = deploy.indexOf("sha256sum -c -");
  const restart = deploy.indexOf("docker restart");
  const routes = deploy.indexOf("node scripts/verify-production-deployment.mjs routes");
  assert.ok(
    checksum < restart && restart < routes,
    "Verify hooks before restart and routes afterward",
  );

  const { requiredHooks, protectedRoutes } =
    await import("../../../scripts/verify-production-deployment.mjs");
  for (const hook of ["performance-measurements-v1.pb.js", "performance-measurements-v1.js"]) {
    assert.ok(requiredHooks.includes(hook), `Missing required Measurements hook: ${hook}`);
  }
  assert.ok(protectedRoutes.includes("/api/paideuo/v1/performance-measurements/definitions"));
});
