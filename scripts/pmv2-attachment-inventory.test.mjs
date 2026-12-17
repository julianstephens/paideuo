import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, linkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectAttachmentCopy } from "./pmv2-attachment-inventory.mjs";

const fixture = (callback) => {
  const dir = mkdtempSync(join(tmpdir(), "pmv2-attachment-test-"));
  try {
    callback(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("attachment inventory hashes bytes and path identities without exposing filenames", () => {
  fixture((dir) => {
    mkdirSync(join(dir, "collection", "record"), { recursive: true });
    const file = join(dir, "collection", "record", "private-hr.csv");
    writeFileSync(file, "heart-rate-one");
    const first = inspectAttachmentCopy(dir);
    const second = inspectAttachmentCopy(dir);
    assert.deepEqual(first, second);
    assert.equal(first.fileCount, 1);
    assert.equal(first.totalBytes, Buffer.byteLength("heart-rate-one"));
    assert.equal(first.attachmentFileFieldsReconciled, false);
    assert.equal(first.parityVerified, false);
    assert.equal(first.productionCutoverAllowed, false);
    assert.match(first.contentHash, /^[a-f0-9]{64}$/);
    assert.ok(!JSON.stringify(first).includes("private-hr.csv"));
    assert.ok(!JSON.stringify(first).includes("heart-rate-one"));
    writeFileSync(file, "heart-rate-two");
    const changed = inspectAttachmentCopy(dir);
    assert.notEqual(changed.contentHash, first.contentHash);
    assert.equal(changed.pathIdentityHash, first.pathIdentityHash);
    writeFileSync(join(dir, "collection", "record", "other.pdf"), "data");
    assert.notEqual(inspectAttachmentCopy(dir).pathIdentityHash, changed.pathIdentityHash);
  });
});

test("attachment inventory rejects symlinks and hardlinks rather than following outside files", () => {
  fixture((dir) => {
    writeFileSync(join(dir, "original"), "data");
    symlinkSync(join(dir, "original"), join(dir, "link"));
    assert.throws(() => inspectAttachmentCopy(dir), /link/);
  });
  fixture((dir) => {
    writeFileSync(join(dir, "original"), "data");
    linkSync(join(dir, "original"), join(dir, "hardlink"));
    assert.throws(() => inspectAttachmentCopy(dir), /Hard-linked/);
  });
});

test("empty attachment backup is explicit and a missing backup fails", () => {
  fixture((dir) => {
    const empty = inspectAttachmentCopy(dir);
    assert.equal(empty.fileCount, 0);
    assert.equal(empty.totalBytes, 0);
    assert.equal(empty.attachmentFileFieldsReconciled, false);
    assert.throws(() => inspectAttachmentCopy(join(dir, "absent")));
  });
});
