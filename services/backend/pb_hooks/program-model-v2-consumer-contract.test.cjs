/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { schemas } = require("./program-model-v2-consumer-contract.cjs");
test("native runtime wire validation mirrors the canonical calendar schemas", async () => {
  const { schemas: source } = await import("../../../packages/contracts/schemas/calendar.mjs");
  const subset = {};
  const walk = (value) => {
    if (!value || typeof value !== "object") return;
    if (value.$ref) include(value.$ref.split("/").pop());
    for (const child of Object.values(value)) walk(child);
  };
  const include = (name) => {
    if (subset[name]) return;
    assert.ok(source[name], name);
    subset[name] = source[name];
    walk(source[name]);
  };
  for (const name of ["PrescriptionSnapshot", "SessionCompletion", "ComponentResult"])
    include(name);
  assert.deepEqual(schemas, subset);
});
