const test = require("node:test");
const assert = require("node:assert/strict");
const { parseTiming, timingData } = require("./workout-timing.js");
global.BadRequestError = class extends Error {};
test("active durations survive timing normalization, including zero and legacy omission", () => {
  const components = [{key:"bike",name:"Bike"}];
  const timing = {startedAt:1000,stoppedAt:901000,activeDurationMs:299000,
    sections:[{target:{kind:"component",key:"bike"},startedAt:1000,stoppedAt:901000,activeDurationMs:299000}]};
  const normalized = timingData(parseTiming(timing, components));
  assert.equal(normalized.activeDurationMs,299000);
  assert.equal(normalized.sections[0].activeDurationMs,299000);
  assert.throws(() => parseTiming({...timing,activeDurationMs:900001},components), /Active timer/);
  assert.throws(() => parseTiming({...timing,activeDurationMs:0},components), /Active section/);
  const legacy = timingData(parseTiming({startedAt:1000,stoppedAt:2000,sections:[]},components));
  assert.equal(Object.hasOwn(legacy,"activeDurationMs"),false);
});
