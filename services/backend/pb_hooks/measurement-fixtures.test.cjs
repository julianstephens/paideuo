/* oxlint-disable import/no-commonjs */
const assert = require("node:assert/strict");
const test = require("node:test");
const { reachedCueRequirements } = require("./required-cues.cjs");
const {
  version,
  fixtures,
} = require("../../../packages/contracts/fixtures/measurement-completeness-v1.json");
assert.equal(version, 1);
const key = (value) => JSON.stringify([value.scope, value.componentKey, value.cueKey, value.field]);
for (const fixture of fixtures)
  test("shared cue opportunities: " + fixture.id, () => {
    const { session, expected } = fixture;
    const actual =
      session.status !== "completed" ||
      session.prescription.optional ||
      session.prescription.sessionType === "rest"
        ? []
        : session.prescription.components
            .filter((c) => !c.optional)
            .flatMap((component) =>
              reachedCueRequirements(
                component,
                session.completion,
                session.componentResults.find((r) => r.componentKey === component.key),
              ).map((cue) => ({
                scope: "cue",
                componentKey: component.key,
                cueKey: cue.cueKey,
                field: cue.field,
              })),
            );
    assert.deepEqual(actual.map(key).sort(), expected.opportunities.map(key).sort());
  });

const { evaluateCompleteness, measurementKey } = require("./measurement-completeness.cjs");
for (const fixture of fixtures)
  test("canonical completeness: " + fixture.id, () => {
    const { session, expected } = fixture;
    const result = evaluateCompleteness(session);
    assert.equal(result.state, expected.state);
    assert.deepEqual(
      result.outcomes
        .filter((o) => o.state === "missing")
        .map((o) => measurementKey(o.measurement))
        .sort(),
      expected.missing.map(measurementKey).sort(),
    );
    assert.deepEqual(
      result.indeterminate.map((o) => o.componentKey).sort(),
      expected.indeterminate.slice().sort(),
    );
    assert.equal(
      result.counts.eligible,
      result.counts.recorded + result.counts.missing + result.counts.unavailable,
    );
    assert.equal(result.counts.indeterminate, expected.indeterminate.length);
  });
