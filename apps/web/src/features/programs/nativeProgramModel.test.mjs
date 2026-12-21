import test from "node:test";
import assert from "node:assert/strict";
import {
  validateNativeProgramDetails,
  validateNativeProgram,
  nativeProgramRequest,
  inspectNativeCreation,
  inspectAnchor,
} from "./nativeProgramModel.ts";
const fields = {
  name: " Winter Capacity ",
  objective: "Build capacity",
  startLocalDate: "2027-01-01",
  timezone: "America/New_York",
  microcycleDays: "9",
  repeatCount: "2",
};
test("native form derives an inclusive non-weekly horizon without local timezone arithmetic", () => {
  const result = validateNativeProgram(fields);
  assert.deepEqual(result.errors, {});
  assert.equal(result.input.name, "Winter Capacity");
  assert.equal(result.endLocalDate, "2027-01-18");
  assert.equal(
    validateNativeProgram({ ...fields, startLocalDate: "2027-03-10" }).endLocalDate,
    "2027-03-27",
  );
});
test("field-specific errors reject invalid date, name, timezone, interval and horizon", () => {
  const result = validateNativeProgram({
    ...fields,
    name: " ",
    startLocalDate: "2027-02-29",
    timezone: "Invalid/Timezone",
    microcycleDays: "1.5",
    repeatCount: "0",
  });
  assert.equal(result.input, undefined);
  assert.deepEqual(Object.keys(result.errors).sort(), [
    "microcycleDays",
    "name",
    "repeatCount",
    "startLocalDate",
    "timezone",
  ]);
  assert.ok(
    validateNativeProgram({ ...fields, repeatCount: "520", microcycleDays: "365" }).errors
      .repeatCount,
  );
});
test("unchanged retries reuse operation identity; edited drafts use new operation", () => {
  const { input } = validateNativeProgram(fields);
  const prior = nativeProgramRequest(input, undefined, () => "op1");
  assert.equal(
    nativeProgramRequest(input, prior, () => "op2"),
    prior,
  );
  assert.equal(
    nativeProgramRequest({ ...input, name: "New" }, prior, () => "op2").operationId,
    "op2",
  );
});
test("creation only accepts its returned draft and exact committed anchor", () => {
  const request = nativeProgramRequest(validateNativeProgram(fields).input, undefined, () => "op");
  const anchor = {
    programId: "p",
    startLocalDate: "2027-01-01",
    endLocalDate: "2027-01-18",
    timezone: fields.timezone,
    revision: 1,
  };
  const response = {
    id: "p",
    modelVersion: 2,
    status: "draft",
    microcycleDays: 9,
    repeatCount: 2,
    anchor,
    replayed: false,
  };
  assert.equal(inspectNativeCreation(response, request).id, "p");
  assert.throws(() =>
    inspectNativeCreation(
      { ...response, anchor: { ...anchor, endLocalDate: "2027-01-19" } },
      request,
    ),
  );
  assert.throws(() => inspectAnchor(anchor, "foreign"));
});

test("details validation is independent of initial structure and full creation still requires a valid horizon", () => {
  const incomplete = { ...fields, microcycleDays: "", repeatCount: "" };
  assert.deepEqual(validateNativeProgramDetails(incomplete).errors, {});
  assert.equal(validateNativeProgram(incomplete).input, undefined);
  const invalid = { ...incomplete, name: "", timezone: "invalid", startLocalDate: "2027-02-29" };
  assert.deepEqual(Object.keys(validateNativeProgramDetails(invalid).errors).sort(), [
    "name",
    "startLocalDate",
    "timezone",
  ]);
});
