import assert from "node:assert/strict";
import test from "node:test";
import { declareOutcome, outcomeSubmission } from "./componentOutcomes.ts";

test("new completion submits only explicitly declared outcomes, with complete snapshot coverage", () => {
  const keys = ["one", "two"];
  assert.deepEqual(outcomeSubmission(keys, [], [], false), { valid: true });
  const modified = declareOutcome([], "two", "modified", 100, " changed load ");
  assert.equal(outcomeSubmission(keys, modified, [], false).valid, false);
  const full = declareOutcome(modified, "one", "unresolved", 200, "ignored");
  assert.deepEqual(outcomeSubmission(keys, full, [], false), {
    valid: true,
    componentExecutions: [
      { componentKey: "one", status: "unresolved", resolvedAt: null },
      { componentKey: "two", status: "modified", resolvedAt: 100, reason: "changed load" },
    ],
  });
  assert.equal(outcomeSubmission(keys, [...full, full[0]], [], false).valid, false);
});

test("unchanged history is omitted and corrections preserve other declarations", () => {
  const original = declareOutcome([], "one", "skipped", 100, "time");
  const keys = ["one", "two"];
  assert.deepEqual(outcomeSubmission(keys, original, original, true), { valid: true });
  const same = declareOutcome(original, "one", "skipped", 300, "time");
  assert.deepEqual(same, original);
  const corrected = declareOutcome(original, "one", "unresolved", 400);
  assert.equal(corrected[0].resolvedAt, null);
  assert.equal("reason" in corrected[0], false);
  assert.deepEqual(outcomeSubmission(keys, [], original, true), {
    valid: true,
    componentExecutions: [],
  });
});
