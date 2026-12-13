const assert = require("node:assert/strict");
const test = require("node:test");
const { analysisEvidence } = require("./analysis-evidence.cjs");
const { fixtures } = require("../../../packages/contracts/fixtures/measurement-completeness-v1.json");
const get = id => structuredClone(fixtures.find(f => f.id === id).session);
test("coverage excludes unknown and unreached cues, includes unavailable", () => {
  const short = get("continuous-exact-first");
  short.prescription.components[0].durationMin = 10;
  const report = analysisEvidence([short, get("unavailable-one-field"), get("unknown-duration"), get("optional-session"), get("rest")]);
  assert.deepEqual(report.counts, { eligible:4, recorded:1, missing:2, unavailable:1, indeterminate:1 });
  assert.equal(report.rows[0].notReached.length, 2);
  assert.equal(report.rows.find(r => r.id === "unknown-duration").notReached.length, 0);
  assert.equal(report.restDays, 1);
});
test("volume uses only explicit valid set evidence, including zero and pounds", () => {
  const session = get("partial-strength-sets");
  session.componentResults[0].strengthSets = [
    {load:{value:100,unit:"lb"},reps:"5"},
    {load:{value:0,unit:"kg"},reps:"4"},
    {load:{value:50,unit:"kg"},reps:"5-8"},
    {load:{value:20,unit:"unknown"},reps:"5"},
  ];
  const report = analysisEvidence([session]);
  assert.equal(report.measuredSets, 2);
  assert.equal(report.strengthVolumeKg, 500 * 0.45359237);
  assert.equal(analysisEvidence([]).strengthVolumeKg, null);
});
