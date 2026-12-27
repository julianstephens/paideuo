/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { validProjection } = require("./component-execution.cjs");

test("calendar lifecycle projection distinguishes missing keys and validates explicit identities", () => {
  const prescription = {
    components: [{ key: "r1" }, { key: "r2" }, { key: "optional", optional: true }],
  };
  const skipped = { componentKey: "r1", status: "skipped", resolvedAt: 1000, reason: "Rest" };
  const unresolved = { componentKey: "r2", status: "unresolved", resolvedAt: null };
  assert.equal(validProjection(undefined, prescription), true);
  assert.equal(validProjection([skipped, unresolved], prescription), true);
  assert.equal(
    validProjection([skipped, { ...skipped, componentKey: "optional" }], prescription),
    true,
  );
  for (const values of [
    null,
    [skipped, skipped],
    [{ ...skipped, componentKey: "foreign" }],
    [{ ...skipped, resolvedAt: null }],
    [{ ...unresolved, reason: "unclear" }],
  ])
    assert.equal(validProjection(values, prescription), false);
});
