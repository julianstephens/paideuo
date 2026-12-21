import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync, readSync, readdirSync } from "node:fs";
import { join, resolve, sep } from "node:path";

const digest = () => createHash("sha256");
const safeName = (name) =>
  name !== "." &&
  name !== ".." &&
  !name.includes("/") &&
  !name.includes("\\") &&
  !name.includes("\0");
const relativeLabel = (root, name) => {
  const path = resolve(root, name);
  if (!path.startsWith(root + sep)) throw Error("Attachment path escaped snapshot root.");
  return path;
};
const fileDigest = (path) => {
  const fd = openSync(path, "r");
  const hash = digest();
  const buffer = Buffer.allocUnsafe(64 * 1024);
  try {
    while (true) {
      const count = readSync(fd, buffer, 0, buffer.length, null);
      if (count === 0) return hash.digest("hex");
      hash.update(buffer.subarray(0, count));
    }
  } finally {
    closeSync(fd);
  }
};

/**
 * A metadata-only, whole-tree SHA-256 manifest of a copied PocketBase
 * pb_data/storage directory. It never follows symlinks or outputs names,
 * file contents or record identifiers.
 *
 * This inventories bytes; it does not prove that every DB file-field is
 * present or that files can be assigned to a particular GPP session.
 */
export const inspectAttachmentCopy = (directory, references = null) => {
  const root = resolve(directory);
  const rootStat = lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink())
    throw Error("Attachment backup root must be a real directory.");
  const entries = [];
  let totalBytes = 0;
  let matchedReferences = 0;
  let unreferencedFiles = 0;
  const traverse = (relative) => {
    const current = relative ? relativeLabel(root, relative) : root;
    const names = readdirSync(current).sort();
    for (const name of names) {
      if (!safeName(name)) throw Error("Unsafe attachment entry name.");
      const child = relative ? join(relative, name) : name;
      const full = relativeLabel(root, child);
      const stats = lstatSync(full);
      if (stats.isSymbolicLink() || (!stats.isFile() && !stats.isDirectory()))
        throw Error("Attachment backup contains a link or unsupported filesystem entry.");
      if (stats.isDirectory()) {
        traverse(child);
        continue;
      }
      if (stats.nlink !== 1)
        throw Error("Hard-linked attachment requires separate reconciliation.");
      const bytes = stats.size;
      const contentHash = fileDigest(full);
      // Check stat again to detect an in-place edit during the scan.
      const after = lstatSync(full);
      if (
        !after.isFile() ||
        after.isSymbolicLink() ||
        after.size !== bytes ||
        after.mtimeMs !== stats.mtimeMs ||
        after.ino !== stats.ino ||
        after.nlink !== 1
      )
        throw Error("Attachment changed while inventory was running.");
      totalBytes += bytes;
      const relativePath = child.split(sep).join("/");
      entries.push([relativePath, bytes, contentHash]);
      if (references?.available) {
        if (references.paths.has(relativePath)) matchedReferences++;
        else unreferencedFiles++;
      }
    }
  };
  traverse("");
  const contents = digest();
  const identities = digest();
  for (const [name, size, checksum] of entries) {
    contents.update(JSON.stringify([name, size, checksum]) + "\n");
    identities.update(name + "\n");
  }
  return {
    schemaVersion: 1,
    kind: "pmv2_attachment_copy_inventory",
    fileCount: entries.length,
    totalBytes,
    pathIdentityHash: identities.digest("hex"),
    contentHash: contents.digest("hex"),
    attachmentFileFieldsReconciled:
      references?.available === true &&
      references.unresolvedSchemas.length === 0 &&
      matchedReferences === references.references &&
      unreferencedFiles === 0,
    fileReferences: references?.available
      ? {
          declared: references.references,
          matched: matchedReferences,
          missing: references.references - matchedReferences,
          unreferencedFiles,
          unresolvedSchemaCount: references.unresolvedSchemas.length,
        }
      : null,
    androidOfflineQueuesInspected: false,
    parityVerified: false,
    productionCutoverAllowed: false,
  };
};
