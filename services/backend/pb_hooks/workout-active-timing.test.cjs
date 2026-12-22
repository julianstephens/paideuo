/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
// Execute the actual PocketBase CommonJS hook in its module context, rather
// than asking Node to interpret a .js file in the root ESM package.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const filename = path.join(__dirname, "workout-timing.cjs");
const hook = { exports: {} };
vm.runInNewContext(
  fs.readFileSync(filename, "utf8"),
  {
    module: hook,
    BadRequestError: class extends Error {},
  },
  { filename },
);
const { parseTiming, timingData } = hook.exports;
test("active durations survive timing normalization, including zero and legacy omission", () => {
  const components = [{ key: "bike", name: "Bike" }];
  const timing = {
    startedAt: 1000,
    stoppedAt: 901000,
    activeDurationMs: 299000,
    sections: [
      {
        target: { kind: "component", key: "bike" },
        startedAt: 1000,
        stoppedAt: 901000,
        activeDurationMs: 299000,
      },
    ],
  };
  const normalized = timingData(parseTiming(timing, components));
  assert.equal(normalized.activeDurationMs, 299000);
  assert.equal(normalized.sections[0].activeDurationMs, 299000);
  assert.throws(
    () => parseTiming({ ...timing, activeDurationMs: 900001 }, components),
    /Active timer/,
  );
  assert.throws(
    () => parseTiming({ ...timing, activeDurationMs: 0 }, components),
    /Active section/,
  );
  const legacy = timingData(
    parseTiming({ startedAt: 1000, stoppedAt: 2000, sections: [] }, components),
  );
  assert.equal(Object.hasOwn(legacy, "activeDurationMs"), false);
});
