import {
  array,
  boolean,
  choice,
  integer,
  object,
  operation,
  parameter,
  ref,
  text,
} from "./shared.mjs";

const hash = { ...text, pattern: "^[a-f0-9]{64}$" };
const operationId = { ...text, pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$" };
const contributionIdentity = {
  ...text,
  pattern: "^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$",
};
const scope = choice("contribution", "occurrence", "track", "source-prescription", "cycle");
const commandBase = {
  commandId: operationId,
  reason: { ...text, minLength: 1, maxLength: 1000 },
  scope,
};
const draftMoveCommand = object(
  {
    ...commandBase,
    kind: choice("move"),
    contributionIdentity,
    toLocalDate: { ...text, format: "date" },
  },
  ["kind", "contributionIdentity", "toLocalDate"],
);
const draftPostponeCommand = object(
  {
    ...commandBase,
    kind: choice("postpone"),
    contributionIdentity,
    postponeDays: { ...integer, minimum: 1, maximum: 365 },
  },
  ["kind", "contributionIdentity", "postponeDays"],
);
const draftSkipCommand = object(
  {
    ...commandBase,
    kind: choice("skip"),
    contributionIdentity,
  },
  ["kind", "contributionIdentity"],
);
const draftCommand = { oneOf: [draftMoveCommand, draftPostponeCommand, draftSkipCommand] };
const successorCommand = (command, required) => ({
  ...command,
  required: [...new Set([...(command.required ?? []), "commandId", "scope", ...required])],
});

export const schemas = {
  V2RevisionCommand: {
    oneOf: [
      ref("V2MoveCommand"),
      ref("V2PostponeCommand"),
      ref("V2SkipCommand"),
      ref("V2InsertCommand"),
      ref("V2ReplacePrescriptionCommand"),
      ref("V2EditSourceCommand"),
      ref("V2ResizeCycleCommand"),
      ref("V2CompensateCommand"),
    ],
  },
  V2MoveCommand: successorCommand(draftMoveCommand, []),
  V2PostponeCommand: successorCommand(draftPostponeCommand, []),
  V2SkipCommand: successorCommand(draftSkipCommand, []),
  V2InsertCommand: object(
    {
      ...commandBase,
      kind: choice("insert"),
      targetIdentity: text,
      localDate: { ...text, format: "date" },
      prescriptionSourceId: text,
    },
    ["commandId", "kind", "scope", "targetIdentity", "localDate", "prescriptionSourceId"],
  ),
  V2ReplacePrescriptionCommand: object(
    {
      ...commandBase,
      kind: choice("replace-prescription"),
      targetIdentity: text,
      prescriptionSourceId: text,
    },
    ["commandId", "kind", "scope", "targetIdentity", "prescriptionSourceId"],
  ),
  V2EditSourceCommand: object(
    {
      ...commandBase,
      kind: choice("edit-source"),
      sourcePrescriptionId: text,
      futureOccurrenceIds: array(text),
    },
    ["commandId", "kind", "scope", "sourcePrescriptionId", "futureOccurrenceIds"],
  ),
  V2ResizeCycleCommand: object(
    {
      ...commandBase,
      kind: choice("resize-cycle"),
      cycleId: text,
      newDayCount: { ...integer, minimum: 1 },
    },
    ["commandId", "kind", "scope", "cycleId", "newDayCount"],
  ),
  V2CompensateCommand: object(
    {
      ...commandBase,
      kind: choice("compensate"),
      revisionReceiptId: text,
    },
    ["commandId", "kind", "scope", "revisionReceiptId"],
  ),
  V2RevisionChange: object({
    identity: contributionIdentity,
    trackKey: text,
    occurrenceId: text,
    kind: choice("move", "postpone", "skip", "insert", "replace-prescription"),
    before: object({ plannedLocalDate: { ...text, format: "date" }, state: text }),
    after: object(
      {
        plannedLocalDate: { ...text, format: "date" },
        state: text,
        prescriptionSourceId: text,
        successorContributionIdentity: text,
      },
      ["plannedLocalDate", "state"],
    ),
  }),
  V2RevisionConflict: object(
    {
      code: text,
      severity: choice("hard", "warning"),
      commandId: text,
      contributionIdentity,
      message: text,
    },
    ["code", "severity"],
  ),
  V2RevisionPreviewRequest: object({ command: draftCommand, expectedRevision: hash }),
  V2RevisionPreview: object(
    {
      ready: boolean,
      baseRevision: hash,
      previewHash: hash,
      commitEnabled: boolean,
      evidenceStatus: choice("verified", "incomplete"),
      offlineSyncStatus: choice("verified", "unverified", "protected"),
      changes: array(ref("V2RevisionChange")),
      conflicts: array(ref("V2RevisionConflict")),
      affectedContributionIds: array(contributionIdentity),
      actorId: text,
      requiresExplicitConfirmation: boolean,
    },
    [
      "ready",
      "baseRevision",
      "previewHash",
      "commitEnabled",
      "changes",
      "conflicts",
      "affectedContributionIds",
    ],
  ),
  V2RevisionConfirmRequest: object({
    operationId,
    command: draftCommand,
    expectedRevision: hash,
    previewHash: hash,
  }),
  V2RevisionReceipt: object({
    status: choice("committed"),
    operationId,
    contributionIdentity,
    plannedLocalDate: { ...text, format: "date" },
    originalLocalDate: { ...text, format: "date" },
    kind: choice("move", "postpone"),
    previewHash: hash,
    replayed: boolean,
  }),
  V2ScheduleDraftSaveRequest: object({
    operationId,
    commands: array(ref("V2RevisionCommand")),
    expectedPublicationVersion: { ...integer, minimum: 1 },
    expectedAuthorityBasis: hash,
  }),
  V2ScheduleDraft: object({
    draftId: text,
    operationId,
    created: text,
    state: choice("current", "stale"),
    commands: array(ref("V2RevisionCommand")),
    expectedPublicationVersion: { ...integer, minimum: 1 },
    expectedAuthorityBasis: hash,
  }),
  V2SuccessorRevisionPreviewRequest: object({
    commands: array(ref("V2RevisionCommand")),
    expectedPublicationVersion: { ...integer, minimum: 1 },
    expectedAuthorityBasis: hash,
  }),
  V2SuccessorRevisionPreview: object({
    previewId: text,
    previewHash: hash,
    publicationVersion: { ...integer, minimum: 1 },
    proposedPublicationVersion: { ...integer, minimum: 2 },
    commands: array(ref("V2RevisionCommand")),
    changes: array(ref("V2RevisionChange")),
    conflicts: array(ref("V2RevisionConflict")),
    selectedPublicationIds: array(text),
    commitEnabled: boolean,
    requiresExplicitConfirmation: boolean,
  }),
  V2SuccessorRevisionCommitRequest: object({
    operationId,
    previewId: text,
    previewHash: hash,
    expectedPublicationVersion: { ...integer, minimum: 1 },
    expectedAuthorityBasis: hash,
    commands: array(ref("V2RevisionCommand")),
  }),
  V2SuccessorRevisionReceipt: object({
    status: choice("committed"),
    operationId,
    previewId: text,
    previewHash: hash,
    previousPublicationVersion: { ...integer, minimum: 1 },
    publicationVersion: { ...integer, minimum: 2 },
    revisionReceiptId: text,
    replayed: boolean,
  }),
  V2RevisionHistoryItem: object({
    revisionReceiptId: text,
    operationId,
    publicationVersion: { ...integer, minimum: 2 },
    previousPublicationVersion: { ...integer, minimum: 1 },
    previewHash: hash,
    changeCount: { ...integer, minimum: 1 },
    kinds: array(text),
    created: text,
  }),
  V2DownloadRequest: object({
    operationId,
    deviceKey: text,
    executionId: text,
    publicationVersion: { ...integer, minimum: 1 },
    snapshotHash: hash,
  }),
  V2DownloadReceipt: object({
    status: choice("downloaded"),
    operationId,
    deviceKey: text,
    executionId: text,
    publicationVersion: { ...integer, minimum: 1 },
    snapshotHash: hash,
    sequence: { ...integer, minimum: 1 },
    receiptId: text,
    replayed: boolean,
  }),
  V2DownloadReleaseRequest: object({
    operationId,
    deviceKey: text,
    executionId: text,
    publicationVersion: { ...integer, minimum: 1 },
    snapshotHash: hash,
    downloadSequence: { ...integer, minimum: 1 },
  }),
  V2DownloadReleaseReceipt: object({
    status: choice("released"),
    operationId,
    deviceKey: text,
    executionId: text,
    publicationVersion: { ...integer, minimum: 1 },
    snapshotHash: hash,
    sequence: { ...integer, minimum: 2 },
    receiptId: text,
    replayed: boolean,
  }),
};

const tag = "Program revisions";
const programRevisionPath = "/api/paideuo/programs/{programId}/v2/revisions";
const programId = parameter("programId", text);

export const paths = {
  [programRevisionPath]: {
    get: operation(
      "listV2ProgramRevisions",
      tag,
      "List authoritative successor publication revisions",
      array(ref("V2RevisionHistoryItem")),
      { parameters: [programId], errors: [400, 404, 409] },
    ),
  },
  [programRevisionPath + "/preview"]: {
    post: operation(
      "previewV2DraftRevision",
      tag,
      "Preview a draft program revision",
      ref("V2RevisionPreview"),
      {
        parameters: [programId],
        body: ref("V2RevisionPreviewRequest"),
        errors: [400, 404, 409],
      },
    ),
  },
  [programRevisionPath + "/confirm-draft"]: {
    post: {
      ...operation(
        "confirmV2DraftRevision",
        tag,
        "Confirm an eligible draft revision",
        ref("V2RevisionReceipt"),
        {
          parameters: [programId],
          body: ref("V2RevisionConfirmRequest"),
          errors: [400, 404, 409],
        },
      ),
      responses: {
        200: {
          description: "An identical operation was replayed.",
          content: { "application/json": { schema: ref("V2RevisionReceipt") } },
        },
        201: {
          description: "The draft revision was committed.",
          content: { "application/json": { schema: ref("V2RevisionReceipt") } },
        },
        401: { $ref: "#/components/responses/Unauthorized" },
        400: { $ref: "#/components/responses/400" },
        404: { $ref: "#/components/responses/404" },
        409: { $ref: "#/components/responses/409" },
      },
    },
  },
  [programRevisionPath + "/drafts"]: {
    get: operation(
      "listV2ScheduleDrafts",
      tag,
      "List saved schedule revision drafts",
      array(ref("V2ScheduleDraft")),
      { parameters: [programId], errors: [400, 404, 409] },
    ),
    post: operation(
      "saveV2ScheduleDraft",
      tag,
      "Save an unpublished schedule revision draft",
      ref("V2ScheduleDraft"),
      { parameters: [programId], body: ref("V2ScheduleDraftSaveRequest"), errors: [400, 404, 409] },
    ),
  },
  [programRevisionPath + "/preview-successor"]: {
    post: operation(
      "previewV2SuccessorRevision",
      tag,
      "Preview an authoritative successor publication",
      ref("V2SuccessorRevisionPreview"),
      {
        parameters: [programId],
        body: ref("V2SuccessorRevisionPreviewRequest"),
        errors: [400, 404, 409],
      },
    ),
  },
  [programRevisionPath + "/commit-successor"]: {
    post: {
      ...operation(
        "commitV2SuccessorRevision",
        tag,
        "Commit the complete previewed command set",
        ref("V2SuccessorRevisionReceipt"),
        {
          parameters: [programId],
          body: ref("V2SuccessorRevisionCommitRequest"),
          errors: [400, 404, 409],
          description:
            "The transaction commits the exact previewed command set. A blocked command must be removed explicitly and re-previewed.",
        },
      ),
      responses: {
        200: {
          description: "An identical successor operation was replayed.",
          content: { "application/json": { schema: ref("V2SuccessorRevisionReceipt") } },
        },
        201: {
          description: "The successor publication was committed and selected.",
          content: { "application/json": { schema: ref("V2SuccessorRevisionReceipt") } },
        },
        401: { $ref: "#/components/responses/Unauthorized" },
        400: { $ref: "#/components/responses/400" },
        404: { $ref: "#/components/responses/404" },
        409: { $ref: "#/components/responses/409" },
      },
    },
  },
  "/api/paideuo/programs/{programId}/v2/download-authority/download": {
    post: operation(
      "recordV2DownloadedAuthority",
      tag,
      "Record a device's exact sealed execution download",
      ref("V2DownloadReceipt"),
      {
        parameters: [programId],
        body: ref("V2DownloadRequest"),
        errors: [400, 404, 409],
        description:
          "The idempotent receipt establishes conservative downloaded authority for this device and exact publication seal.",
      },
    ),
  },
  "/api/paideuo/programs/{programId}/v2/download-authority/release": {
    post: operation(
      "releaseV2DownloadedAuthority",
      tag,
      "Release an unused downloaded execution for revision",
      ref("V2DownloadReleaseReceipt"),
      {
        parameters: [programId],
        body: ref("V2DownloadReleaseRequest"),
        errors: [400, 404, 409],
        description:
          "The device durably proves that no active, paused, finished, or pending local attempt exists for the exact sealed binding and names its download sequence.",
      },
    ),
  },
};
