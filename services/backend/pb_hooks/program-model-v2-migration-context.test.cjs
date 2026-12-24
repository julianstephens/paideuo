/* oxlint-disable import/no-commonjs */
const test = require("node:test");
const assert = require("node:assert/strict");
global.__hooks = __dirname;
const context = require("./program-model-v2-migration-context.cjs");
const { normalizeDetails } = require("./program-model-v2-native-create.cjs");
const details = {
  name: "GPP",
  objective: "",
  startLocalDate: "2026-11-30",
  timezone: "America/New_York",
  operationId: "00000000-0000-4000-8000-000000000001",
};
test("migration context supplies only missing HTTP errors, pins timezone and restores runtime after failure", () => {
  const previousIntl = globalThis.Intl;
  globalThis.Intl = undefined;
  try {
    assert.throws(
      () =>
        context.run(details.timezone, () => {
          assert.deepEqual(normalizeDetails(details), details);
          assert.throws(
            () => normalizeDetails({ ...details, timezone: "Europe/Paris" }),
            /valid named IANA timezone/,
          );
          assert.throws(() => normalizeDetails({ ...details, name: "" }), /valid program name/);
          throw Error("stop");
        }),
      /stop/,
    );
    assert.equal(context.timezoneDecision(details.timezone), undefined);
    for (const key of ["ApiError", "BadRequestError", "NotFoundError"])
      assert.equal(typeof globalThis[key], "undefined");
  } finally {
    globalThis.Intl = previousIntl;
  }
});
test("ordinary API validation still rejects unknown IANA timezones", () => {
  globalThis.BadRequestError = class extends Error {};
  try {
    assert.throws(
      () => normalizeDetails({ ...details, timezone: "Invalid/Timezone" }),
      /valid named IANA timezone/,
    );
    assert.deepEqual(normalizeDetails(details), details);
  } finally {
    delete globalThis.BadRequestError;
  }
});

test("valid IANA names do not depend on the serving VM returning a matching Go location string", () => {
  const { validTimezone } = require("./program-model-v2-timezones.cjs");
  const previous = globalThis.Timezone;
  globalThis.Timezone = class {
    string() {
      return "UTC";
    }
  };
  globalThis.BadRequestError = class extends Error {};
  try {
    assert.equal(validTimezone("America/New_York"), true);
    assert.equal(validTimezone("US/Eastern"), true);
    assert.equal(validTimezone("Etc/GMT+5"), true);
    assert.equal(validTimezone("Local"), false);
    assert.equal(validTimezone("Invalid/Timezone"), false);
    assert.deepEqual(normalizeDetails(details), details);
    assert.throws(
      () => normalizeDetails({ ...details, timezone: "Invalid/Timezone" }),
      /valid named IANA timezone/,
    );
  } finally {
    if (previous === undefined) delete globalThis.Timezone;
    else globalThis.Timezone = previous;
    delete globalThis.BadRequestError;
  }
});
