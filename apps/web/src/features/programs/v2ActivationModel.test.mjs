import test from "node:test";
import assert from "node:assert/strict";
import {
  inspectActivationPreview,
  activationRequest,
  programEditorMode,
} from "./v2ActivationModel.ts";

const preview = {
  programId: "program1",
  kind: "v2_native_activation_preview",
  status: "ready",
  authorityVersion: 0,
  runtimeCompatible: true,
  publishedCount: 9,
  publicationReceiptId: "receipt1",
  publicationFingerprint: "a".repeat(64),
  basisHash: "b".repeat(64),
  executionEnabled: false,
  completionEnabled: false,
  offlineSyncAuthority: "unverified",
};
test("only compatible owner-scoped initial preview can produce an activation request", () => {
  const p = inspectActivationPreview(preview, "program1");
  assert.deepEqual(
    activationRequest(p, undefined, () => "op1"),
    {
      operationId: "op1",
      expectedBasisHash: preview.basisHash,
      expectedAuthorityVersion: 0,
    },
  );
  for (const changed of [
    { programId: "other" },
    { authorityVersion: 1 },
    { basisHash: "" },
    { executionEnabled: true },
    { completionEnabled: true },
    { runtimeCompatible: undefined },
    { publishedCount: 0 },
  ])
    assert.throws(() => inspectActivationPreview({ ...preview, ...changed }, "program1"));
  const blocked = inspectActivationPreview(
    { ...preview, status: "blocked", runtimeCompatible: false },
    "program1",
  );
  assert.throws(() => activationRequest(blocked, undefined, () => "op2"));
  const selected = inspectActivationPreview(
    {
      ...preview,
      kind: "v2_native_authority",
      status: "selected",
      authorityVersion: 1,
      runtimeCompatible: false,
    },
    "program1",
  );
  assert.throws(() => activationRequest(selected, undefined, () => "op2"));
});
test("ambiguous retry reuses operation identity but changed preview requires a new operation", () => {
  const p = inspectActivationPreview(preview, "program1");
  const initial = activationRequest(p, undefined, () => "op1");
  assert.equal(
    activationRequest(p, initial, () => "op2"),
    initial,
  );
  const changed = inspectActivationPreview({ ...preview, basisHash: "c".repeat(64) }, "program1");
  assert.equal(activationRequest(changed, initial, () => "op2").operationId, "op2");
});
test("legacy editor is available only after confirmed absence of publication and runtime authority", () => {
  const inactive = { status: "success", enabled: false };
  const empty = { status: "success", count: 0 };
  const sealed = { status: "success", count: 1 };
  assert.equal(programEditorMode(inactive, empty), "legacy");
  assert.equal(programEditorMode(inactive, sealed), "sealed");
  assert.equal(programEditorMode({ status: "success", enabled: true }, sealed), "active");
  assert.equal(programEditorMode({ status: "success", enabled: true }, empty), "unavailable");
  assert.equal(programEditorMode({ status: "success", enabled: true }, empty, true), "active");
  assert.equal(programEditorMode({ status: "pending" }, empty), "loading");
  assert.equal(programEditorMode(inactive, { status: "pending", count: 0 }), "loading");
  assert.equal(programEditorMode({ status: "error" }, empty), "unavailable");
  assert.equal(programEditorMode(inactive, { status: "error", count: 0 }), "unavailable");
});

test("activation readback only presents active when runtime and completion agree", () => {
  const active = {
    ...preview,
    kind: "v2_native_authority",
    status: "active",
    authorityVersion: 1,
    executionEnabled: true,
    completionEnabled: true,
  };
  assert.equal(inspectActivationPreview(active, "program1").status, "active");
  assert.throws(() =>
    inspectActivationPreview({ ...active, completionEnabled: false }, "program1"),
  );
  assert.throws(() =>
    activationRequest(inspectActivationPreview(active, "program1"), undefined, () => "op"),
  );
  const blocked = inspectActivationPreview(
    { ...preview, status: "blocked", runtimeCompatible: false },
    "program1",
  );
  assert.throws(() => activationRequest(blocked, undefined, () => "op"));
  assert.equal(
    inspectActivationPreview(
      { ...preview, status: "blocked", runtimeCompatible: false, blocker: "routine_targets" },
      "program1",
    ).blocker,
    "routine_targets",
  );
  assert.throws(() => inspectActivationPreview({ ...preview, status: "blocked" }, "program1"));
});
