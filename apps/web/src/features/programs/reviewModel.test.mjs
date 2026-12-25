import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decisionIsCurrent,
  displayNumber,
  exactRef,
  nextPeriodKey,
  sameRef,
  scopeFits,
  validReceipt,
} from "../reviews/reviewModel.ts";

const digest = "a".repeat(64);
const review = { key: "period:review", version: 2, contentHash: digest };
const workspace = { publicationVersion: 3, authorityBasis: digest, reviews: [{ latest: review }] };
test("period selection prefers exact cycle and phase identity before current or most recent cycle", () => {
  const periods = [
    {
      key: "program",
      selector: { kind: "program" },
      window: { start: "2026-12-01", end: "2026-12-31" },
    },
    {
      key: "previous",
      selector: { kind: "microcycle", cycleInstanceKey: "one" },
      window: { start: "2026-12-01", end: "2026-12-07" },
    },
    {
      key: "current",
      selector: { kind: "microcycle", cycleInstanceKey: "two" },
      window: { start: "2026-12-08", end: "2026-12-14" },
    },
    {
      key: "phase",
      selector: { kind: "mesocycle", cycleInstanceKey: "build" },
      window: { start: "2026-12-01", end: "2026-12-14" },
    },
  ];
  assert.equal(nextPeriodKey(periods, "one", "build", "2026-12-13"), "previous");
  assert.equal(nextPeriodKey(periods, null, "build", "2026-12-13"), "phase");
  assert.equal(nextPeriodKey(periods, null, null, "2026-12-13"), "current");
  assert.equal(nextPeriodKey(periods, null, null, "2026-12-20"), "current");
  assert.equal(nextPeriodKey(periods, null, null, "2026-11-01"), "program");
});
test("decision recommendations preserve scope and never convert structural edits into occurrence changes", () => {
  const occurrence = { kind: "occurrence", commands: [{ scope: "contribution" }] };
  const source = { kind: "occurrence", commands: [{ scope: "source-prescription" }] };
  const structural = { kind: "structural", draftId: "draft" };
  assert.equal(scopeFits("occurrence", occurrence), true);
  assert.equal(scopeFits("occurrence", source), false);
  assert.equal(scopeFits("source-prescription", source), true);
  assert.equal(scopeFits("cycle", occurrence), false);
  assert.equal(scopeFits("program", structural), true);
  assert.equal(scopeFits("occurrence", structural), false);
});
test("decision application requires exact latest review and selected publication", () => {
  const decision = { review, publicationVersion: 3, authorityBasis: digest, status: "proposed" };
  assert.equal(decisionIsCurrent(decision, workspace), true);
  assert.equal(decisionIsCurrent({ ...decision, status: "applied" }, workspace), false);
  assert.equal(decisionIsCurrent(decision, { ...workspace, publicationVersion: 4 }), false);
  assert.equal(
    decisionIsCurrent(decision, { ...workspace, authorityBasis: "b".repeat(64) }),
    false,
  );
  assert.equal(
    decisionIsCurrent(decision, { ...workspace, reviews: [{ latest: { ...review, version: 3 } }] }),
    false,
  );
});
test("saved receipts require exact operation and successor version; missing measurements are not zero", () => {
  const receipt = { ...review, operationId: "write", payload: { notes: {} } };
  assert.deepEqual(exactRef(receipt), review);
  assert.equal(sameRef(receipt, review), true);
  assert.equal(
    validReceipt(receipt, { expectedVersion: 1, operationId: "write" }, review.key),
    receipt,
  );
  assert.throws(() =>
    validReceipt(receipt, { expectedVersion: 2, operationId: "write" }, review.key),
  );
  assert.throws(() =>
    validReceipt(receipt, { expectedVersion: 1, operationId: "other" }, review.key),
  );
  assert.equal(displayNumber(null, " min"), "Not measured");
  assert.equal(displayNumber(0, " min"), "0 min");
});
