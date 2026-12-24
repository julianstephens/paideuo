import assert from "node:assert/strict";
import test from "node:test";
import {
  draftIsCurrent,
  futureBoundaries,
  inspectStructuralPreview,
  inspectStructuralWorkspace,
  microcycles,
  sourceDays,
  sourceAnchor,
  workspacePath,
} from "./structuralWorkspaceModel.ts";

const digest = "a".repeat(64);
const other = "b".repeat(64);
const model = {
  modelVersion: 2,
  programKey: "owned",
  timezone: "America/New_York",
  cycles: [
    { key: "phase", kind: "meso", durationDays: 18, objectives: ["Foundation"] },
    { key: "micro", kind: "micro", durationDays: 9 },
  ],
  instances: [
    {
      key: "phase-instance",
      cycleKey: "phase",
      ordinal: 1,
      startRelativeDay: 1,
      endRelativeDayExclusive: 19,
    },
    {
      key: "cycle-2",
      cycleKey: "micro",
      parentKey: "phase-instance",
      ordinal: 2,
      startRelativeDay: 10,
      endRelativeDayExclusive: 19,
    },
    {
      key: "cycle-1",
      cycleKey: "micro",
      parentKey: "phase-instance",
      ordinal: 1,
      startRelativeDay: 1,
      endRelativeDayExclusive: 10,
    },
  ],
  relativeDays: [
    {
      cycleKey: "micro",
      dayIndex: 1,
      kind: "training",
      prescriptions: [
        {
          key: "session",
          type: "workout",
          binding: {
            trackKey: "track",
            ruleKey: "original",
            variants: [{ ruleKey: "variant", ordinals: [2] }],
          },
        },
        {
          key: "once",
          type: "workout",
          binding: { trackKey: "track", ruleKey: "original", activeOrdinals: [1] },
        },
      ],
    },
    { cycleKey: "micro", dayIndex: 2, kind: "rest", protectedRest: true, prescriptions: [] },
  ],
  tracks: [
    {
      key: "track",
      scopeCycleKey: "micro",
      name: "Climbing",
      prescriptionRules: [
        { key: "original", snapshot: { title: "Volume" } },
        { key: "variant", snapshot: { title: "Limit" } },
      ],
    },
  ],
  contributions: [],
  planning: { placements: [{ opaque: "retained" }] },
};
const workspace = {
  model,
  anchor: {
    startLocalDate: "2027-01-01",
    endLocalDate: "2027-01-18",
    timezone: model.timezone,
    revision: 1,
  },
  authorityBasis: digest,
  publicationVersion: 1,
  drafts: [],
};
const draft = {
  draftId: "saved",
  draftHash: other,
  operationId: "save",
  expectedPublicationVersion: 1,
  expectedAuthorityBasis: digest,
  effectiveLocalDate: "2027-01-10",
  model,
};
test("canonical graph remains intact with stable instance keys, arbitrary length, variants and protected rest", () => {
  assert.equal(inspectStructuralWorkspace(workspace, "owned"), workspace);
  const [first, second] = microcycles(model);
  assert.equal(first.key, "cycle-1");
  assert.equal(second.key, "cycle-2");
  assert.equal(sourceDays(model, first).length, 9);
  assert.deepEqual(
    sourceDays(model, first)[0].sessions.map((s) => s.prescription.title),
    ["Volume", "Volume"],
  );
  assert.deepEqual(
    sourceDays(model, second)[0].sessions.map((s) => s.prescription.title),
    ["Limit"],
  );
  assert.equal(sourceDays(model, second)[1].protectedRest, true);
  assert.equal(sourceDays(model, second)[2].kind, "unplanned");
  assert.deepEqual(workspace.model.planning, { placements: [{ opaque: "retained" }] });
});
test("wrong owner identity and missing or contaminated authoring graph are rejected", () => {
  assert.throws(() => inspectStructuralWorkspace(workspace, "other"));
  assert.throws(() =>
    inspectStructuralWorkspace({ ...workspace, model: { ...model, contributions: [{}] } }, "owned"),
  );
  assert.throws(() => inspectStructuralWorkspace({ ...workspace, publicationVersion: 0 }, "owned"));
  assert.equal(
    inspectStructuralWorkspace(
      {
        ...workspace,
        model: { ...model, cycles: [], instances: [], relativeDays: [], tracks: [] },
        anchor: { ...workspace.anchor, endLocalDate: null },
        publicationVersion: 0,
        draftRevision: 0,
      },
      "owned",
    ).draftRevision,
    0,
  );
});
test("saved draft is only writable against exact authority and future boundary", () => {
  assert.equal(draftIsCurrent(workspace, draft), true);
  assert.equal(draftIsCurrent({ ...workspace, authorityBasis: other }, draft), false);
  assert.equal(draftIsCurrent({ ...workspace, publicationVersion: 2 }, draft), false);
  assert.deepEqual(futureBoundaries(workspace, "2027-01-01"), ["2027-01-10", "2027-01-19"]);
  assert.deepEqual(futureBoundaries(workspace, "2027-01-19"), []);
  assert.equal(
    sourceAnchor(workspace, {
      ...draft,
      expectedPublicationVersion: 0,
      effectiveLocalDate: "2027-02-01",
    }).startLocalDate,
    "2027-02-01",
  );
});
const preview = {
  draftId: "saved",
  ready: true,
  commitEnabled: true,
  requiresExplicitConfirmation: true,
  publicationVersion: 1,
  proposedPublicationVersion: 2,
  previewId: "structure-preview:" + other,
  previewHash: other,
  changes: [{ kind: "structure", identity: "owned", before: {}, after: {} }],
  conflicts: [],
  anchor: workspace.anchor,
};
test("confirmation is bound to exact reviewed draft, basis and publication version", () => {
  assert.equal(inspectStructuralPreview(preview, workspace, draft), preview);
  assert.throws(() =>
    inspectStructuralPreview({ ...preview, previewId: "different" }, workspace, draft),
  );
  assert.throws(() =>
    inspectStructuralPreview({ ...preview, proposedPublicationVersion: 3 }, workspace, draft),
  );
  assert.throws(() =>
    inspectStructuralPreview(preview, { ...workspace, authorityBasis: other }, draft),
  );
  assert.throws(() =>
    inspectStructuralPreview(
      { ...preview, conflicts: [{ code: "rest", message: "Blocked" }] },
      workspace,
      draft,
    ),
  );
});
test("incomplete unpublished graph can be committed without publication", () => {
  const base = { ...workspace, publicationVersion: 0, draftRevision: 4 };
  const proposal = { ...draft, expectedPublicationVersion: 0 };
  const reviewed = {
    ...preview,
    publicationVersion: 0,
    proposedPublicationVersion: 0,
    draftRevision: 4,
    proposedDraftRevision: 5,
    publicationBlockers: [{ code: "no_assignments", message: "Add a session" }],
  };
  assert.equal(inspectStructuralPreview(reviewed, base, proposal).commitEnabled, true);
  assert.throws(() =>
    inspectStructuralPreview({ ...reviewed, proposedDraftRevision: 6 }, base, proposal),
  );
});
test("workspace deep links preserve draft and stable instance identity", () => {
  assert.equal(
    workspacePath("a/b", { draft: "saved", cycle: "cycle:2", day: "1" }),
    "/programs/a%2Fb?draft=saved&cycle=cycle%3A2&day=1",
  );
});
