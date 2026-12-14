import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { evaluateMeasurementCompleteness, measurementKey } from "./measurementCompleteness.ts";
const { version, fixtures } = JSON.parse(
  readFileSync(
    new URL(
      "../../../../../packages/contracts/fixtures/measurement-completeness-v1.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
assert.equal(version, 1);
for (const { id, session, expected } of fixtures)
  test("shared completeness: " + id, () => {
    const result = evaluateMeasurementCompleteness(session);
    assert.deepEqual(
      result.missing.map((item) => measurementKey(item.measurement)).sort(),
      expected.missing.map(measurementKey).sort(),
    );
    assert.deepEqual(
      result.indeterminate.map((item) => item.componentKey).sort(),
      expected.indeterminate.slice().sort(),
    );
    assert.equal(result.state, expected.state);
  });
