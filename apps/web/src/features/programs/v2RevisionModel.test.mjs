import assert from "node:assert/strict";
import test from "node:test";
import {
    reduceRevisionCommands,
    revisionCanCommit,
    revisionCounts,
    revisionHardConflicts,
} from "./v2RevisionModel.ts";

const move = {
  commandId: "revision:move",
  scope: "contribution",
  kind: "move",
  contributionIdentity: "track:source:1",
  toLocalDate: "2027-01-05",
};
const skip = {
  commandId: "revision:skip",
  scope: "contribution",
  kind: "skip",
  contributionIdentity: "track:source:2",
};
const preview = {
  previewId: "successor-preview:1",
  previewHash: "a".repeat(64),
  publicationVersion: 1,
  proposedPublicationVersion: 2,
  commands: [move, skip],
  changes: [
    {
      commandId: move.commandId,
      identity: move.contributionIdentity,
      trackKey: "track",
      occurrenceId: "execution-1",
      kind: "move",
      before: { plannedLocalDate: "2027-01-04", state: "published" },
      after: { plannedLocalDate: "2027-01-05", state: "published" },
    },
  ],
  conflicts: [],
  selectedPublicationIds: ["publication-1"],
  commitEnabled: true,
  requiresExplicitConfirmation: true,
};

test("a preview commits only its exact command set", () => {
  assert.equal(revisionCanCommit(preview, [move, skip]), true);
  assert.equal(revisionCanCommit(preview, [skip, move]), false);
  assert.equal(revisionCanCommit(preview, [move]), false);
  assert.equal(revisionCanCommit(preview, [{ ...move, toLocalDate: "2027-01-06" }, skip]), false);
});

test("hard conflicts disable commit and explicit reduction creates a new set", () => {
  const blocked = {
    ...preview,
    commitEnabled: false,
    conflicts: [
      {
        code: "downloaded_unreconciled",
        severity: "hard",
        commandId: skip.commandId,
        contributionIdentity: skip.contributionIdentity,
      },
    ],
  };
  assert.equal(revisionCanCommit(blocked, [move, skip]), false);
  assert.equal(revisionHardConflicts(blocked).length, 1);
  assert.deepEqual(reduceRevisionCommands([move, skip], new Set([skip.commandId])), [move]);
});

test("review counts include moved, skipped and prescription changes", () => {
  assert.deepEqual(revisionCounts(preview), { moved: 1, skipped: 0, changed: 0, conflicts: 0 });
});
