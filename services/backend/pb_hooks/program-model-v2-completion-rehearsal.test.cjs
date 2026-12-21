/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
const { allowedScope, fixtureValid } = require("./program-model-v2-completion-rehearsal.cjs");
test("completion rehearsal scope requires explicit owner/program and actual loopback peer", () => {
  const env = { program: "p", owner: "u" };
  assert.equal(allowedScope("127.0.0.1:123", "p", "u", env), true);
  assert.equal(allowedScope("[::1]:123", "p", "u", env), true);
  for (const peer of ["", "192.168.0.1:123", "127.0.0.10:123", "127.0.0.1.evil:123"])
    assert.equal(allowedScope(peer, "p", "u", env), false);
  assert.equal(allowedScope("127.0.0.1:123", "p", "u", {}), false);
  assert.equal(allowedScope("127.0.0.1:123", "p", "other", env), false);
  assert.equal(allowedScope("127.0.0.1:123", "other", "u", env), false);
});
test("fixture gate excludes actual result evidence and incomplete component sets", () => {
  const published = { members: [{}, {}] };
  const attempt = {
    attemptId: "rehearsal-1",
    operationId: "complete:rehearsal-1",
    elapsedMs: 0,
    componentResults: [{ result: { rehearsal: true } }, { result: { rehearsal: true } }],
  };
  assert.equal(fixtureValid(attempt, published), true);
  for (const invalid of [
    { ...attempt, elapsedMs: 10 },
    { ...attempt, attemptId: "real" },
    { ...attempt, componentResults: [{ result: { rehearsal: true } }] },
    {
      ...attempt,
      componentResults: [
        { result: { rehearsal: true, sets: [] } },
        { result: { rehearsal: true } },
      ],
    },
  ])
    assert.equal(fixtureValid(invalid, published), false);
});
