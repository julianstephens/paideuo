import test from "node:test";
import assert from "node:assert/strict";
import {
  selectedProgramId,
  blockWeekSpans,
  displayProgramStatus,
  showProgramBrowser,
  programWorkspaceStatus,
} from "./workspace.ts";

test("explicit program route wins over list filtering and default selection", () => {
  const programs = [
    { id: "draft", status: "draft" },
    { id: "active", status: "active" },
  ];
  assert.equal(selectedProgramId(programs), "active");
  assert.equal(selectedProgramId(programs, "draft"), "draft");
  assert.equal(selectedProgramId([], "active"), "active");
  assert.equal(selectedProgramId([]), undefined);
  assert.equal(selectedProgramId([programs[0]]), "draft");
});

test("week spans include single-week recovery blocks and follow current order", () => {
  const blocks = [
    { id: "a", durationWeeks: 3 },
    { id: "r", durationWeeks: 1 },
    { id: "b", durationWeeks: 2 },
  ];
  assert.deepEqual(
    blockWeekSpans(blocks).map(({ block, start, end }) => [block.id, start, end]),
    [
      ["a", 1, 3],
      ["r", 4, 4],
      ["b", 5, 6],
    ],
  );
  assert.deepEqual(
    blockWeekSpans([blocks[2], blocks[0]]).map(({ start, end }) => [start, end]),
    [
      [1, 2],
      [3, 5],
    ],
  );
  assert.deepEqual(blockWeekSpans([]), []);
});

test("native runtime discovery overrides a legacy draft label, not explicit lifecycle history", () => {
  const native = { id: "native", status: "draft", nativeRuntime: true };
  const legacy = { id: "legacy", status: "draft", nativeRuntime: false };
  assert.equal(displayProgramStatus(native), "active");
  assert.equal(displayProgramStatus(legacy), "draft");
  assert.equal(displayProgramStatus({ ...native, status: "completed" }), "completed");
  assert.equal(displayProgramStatus({ ...native, status: "archived" }), "archived");
  assert.equal(selectedProgramId([legacy, native]), "native");
});

test("direct program navigation focuses the editor while browse and creation remain available", () => {
  assert.equal(showProgramBrowser(undefined, false, false), true);
  assert.equal(showProgramBrowser("draft", false, false), false);
  assert.equal(showProgramBrowser("draft", true, false), true);
  assert.equal(showProgramBrowser("draft", false, true), true);
});

test("verified lifecycle distinguishes draft, publication and runtime without overwriting history", () => {
  assert.equal(programWorkspaceStatus("draft", "legacy"), "Draft");
  assert.equal(programWorkspaceStatus("draft", "sealed"), "Published");
  assert.equal(programWorkspaceStatus("draft", "active"), "Active");
  assert.equal(programWorkspaceStatus("completed", "active"), "Completed");
  assert.equal(programWorkspaceStatus("archived", "sealed"), "Archived");
  assert.equal(programWorkspaceStatus("draft", "unavailable"), "Status unavailable");
});
