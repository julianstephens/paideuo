import {
  array,
  boolean,
  choice,
  date,
  integer,
  json,
  nullable,
  object,
  operation,
  parameter,
  ref,
  text,
} from "./shared.mjs";

const strict = (properties, required) => ({
  ...object(properties, required),
  additionalProperties: false,
});
const hash = { ...text, pattern: "^[a-f0-9]{64}$" };
const operationId = { ...text, pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$" };
const nonnegative = { ...integer, minimum: 0 };
const graph = { type: "object", additionalProperties: true };
const recordId = { ...text, pattern: "^[a-z0-9]{15}$" };
const canonicalGroups = {
  exercises: recordId,
  sessionPrescriptions: ref("V2CanonicalPlanningReference"),
  trainingGoals: ref("V2CanonicalPlanningReference"),
  recoveryProtocols: ref("V2CanonicalPlanningReference"),
};
const referenceMap = (mapping) =>
  strict(
    Object.fromEntries(
      Object.entries(canonicalGroups).map(([key, value]) => [
        key,
        array(mapping ? strict({ source: value, target: value }) : value),
      ]),
    ),
  );
export const schemas = {
  V2CanonicalPlanningReference: strict({
    key: operationId,
    version: { ...integer, minimum: 1, maximum: 2147483647 },
    contentHash: hash,
  }),
  V2CanonicalDraftGraph: strict(
    {
      modelVersion: choice(2),
      programKey: recordId,
      timezone: text,
      cycles: array(graph),
      instances: array(graph),
      relativeDays: array(graph),
      tracks: array(graph),
      contributions: { ...array(graph), maxItems: 0 },
      planning: strict(
        Object.fromEntries(
          [
            "trainingTracks",
            "trackPhaseBindings",
            "goalBindings",
            "dayPolicies",
            "placements",
            "prescriptionLinks",
          ].map((key) => [key, array(graph)]),
        ),
        [],
      ),
    },
    [
      "modelVersion",
      "programKey",
      "timezone",
      "cycles",
      "instances",
      "relativeDays",
      "tracks",
      "contributions",
    ],
  ),
  V2CanonicalDraftTransferDocument: strict({
    schemaVersion: choice(1),
    kind: choice("v2_canonical_draft_transfer"),
    metadata: strict({
      name: { ...text, minLength: 1, maxLength: 200 },
      objective: { ...text, maxLength: 10000 },
      description: { ...text, maxLength: 10000 },
    }),
    anchor: strict({ startLocalDate: date, endLocalDate: nullable(date), timezone: text }),
    model: ref("V2CanonicalDraftGraph"),
    references: referenceMap(false),
    transferHash: hash,
  }),
  V2CanonicalDraftImportRequest: strict({
    name: { ...text, minLength: 1, maxLength: 100 },
    operationId: { ...text, pattern: "^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$" },
    document: ref("V2CanonicalDraftTransferDocument"),
    mappings: referenceMap(true),
  }),
  V2CanonicalDraftImportReceipt: strict({
    programId: recordId,
    transferHash: hash,
    publicationVersion: choice(0),
    replayed: boolean,
  }),
  V2TransferAnchor: strict({ startLocalDate: date, endLocalDate: date, timezone: text }),
  V2TransferMove: strict(
    {
      operationId,
      requestHash: hash,
      kind: choice("reschedule"),
      contributionIdentity: text,
      beforeLocalDate: date,
      afterLocalDate: date,
      undoOf: nullable(operationId),
    },
    [
      "operationId",
      "requestHash",
      "kind",
      "contributionIdentity",
      "beforeLocalDate",
      "afterLocalDate",
    ],
  ),
  V2TransferPlacement: strict({ contributionIdentity: text, plannedLocalDate: nullable(date) }),
  V2AvailabilityWindow: strict(
    {
      key: text,
      start: text,
      end: text,
      capacityMinutes: nullable(nonnegative),
      equipment: array(text),
      location: text,
      hardness: choice("hard", "soft"),
    },
    ["key", "start", "end"],
  ),
  V2AvailabilityWeekday: strict({
    weekday: { ...integer, minimum: 1, maximum: 7 },
    windows: array(ref("V2AvailabilityWindow")),
  }),
  V2AvailabilityException: strict(
    { date, kind: choice("closed", "replace"), windows: array(ref("V2AvailabilityWindow")) },
    ["date", "kind"],
  ),
  V2TransferAvailability: strict(
    {
      timezone: text,
      weekly: array(ref("V2AvailabilityWeekday")),
      exceptions: array(ref("V2AvailabilityException")),
      effectiveStart: nullable(date),
      effectiveEnd: nullable(date),
    },
    ["timezone", "weekly", "exceptions"],
  ),
  V2TransferCompositionBinding: strict(
    {
      contributionIdentity: text,
      mode: choice("standalone", "host", "attach"),
      hostIdentity: text,
      windowKey: text,
      required: boolean,
      order: nonnegative,
      durationMinutes: nullable(nonnegative),
      equipment: nullable(array(text)),
    },
    ["contributionIdentity", "mode"],
  ),
  V2TransferConfiguration: strict({
    availability: nullable(ref("V2TransferAvailability")),
    compositionBindings: nullable(array(ref("V2TransferCompositionBinding"))),
  }),
  V2TransferPhaseDetails: strict({
    name: text,
    objective: text,
    startLocalDate: date,
    timezone: text,
    operationId,
  }),
  V2TransferPhaseEdit: strict({
    kind: choice("native_phase_append", "native_phase_pattern"),
    operationId,
    requestHash: hash,
    command: graph,
  }),
  V2TransferPhasePlan: strict({
    details: ref("V2TransferPhaseDetails"),
    edits: array(ref("V2TransferPhaseEdit")),
  }),
  V2RevisionTransferDocument: strict(
    {
      schemaVersion: choice(2),
      kind: choice("v2_program_revision_transfer"),
      sourceProgramKey: operationId,
      initialModel: graph,
      anchor: nullable(ref("V2TransferAnchor")),
      receipts: array(ref("V2TransferMove")),
      finalPlacements: array(ref("V2TransferPlacement")),
      configuration: ref("V2TransferConfiguration"),
      phasePlan: ref("V2TransferPhasePlan"),
      transferHash: hash,
    },
    [
      "schemaVersion",
      "kind",
      "sourceProgramKey",
      "initialModel",
      "anchor",
      "receipts",
      "finalPlacements",
      "transferHash",
    ],
  ),
  V2RevisionTransferImportRequest: strict({
    operationId,
    document: ref("V2RevisionTransferDocument"),
  }),
  V2RevisionTransferImportReceipt: strict(
    {
      programId: text,
      revisionCount: integer,
      importedContributionCount: nonnegative,
      transferHash: hash,
      executionEnabled: { ...boolean, const: false },
      completionEnabled: { ...boolean, const: false },
      offlineSyncAuthority: choice("unverified"),
      replayed: boolean,
      configurationImported: { ...boolean, const: true },
    },
    [
      "programId",
      "revisionCount",
      "importedContributionCount",
      "transferHash",
      "executionEnabled",
      "completionEnabled",
      "offlineSyncAuthority",
      "replayed",
    ],
  ),
};
const parameters = [parameter("programId", text)];
const tag = "Program revisions";
const receipt = ref("V2RevisionTransferImportReceipt");
const importOperation = operation(
  "importV2RevisionTransfer",
  tag,
  "Import a portable draft into an empty owned program",
  receipt,
  {
    parameters,
    body: ref("V2RevisionTransferImportRequest"),
    errors: [400, 404, 409],
  },
);
const canonicalReceipt = ref("V2CanonicalDraftImportReceipt");
const canonicalImport = operation(
  "importV2CanonicalDraft",
  tag,
  "Import a canonical authored plan as a new independent draft",
  canonicalReceipt,
  { body: ref("V2CanonicalDraftImportRequest"), errors: [400, 409] },
);
export const paths = {
  "/api/paideuo/programs/{programId}/v2/interchange/canonical-draft": {
    get: operation(
      "exportV2CanonicalDraft",
      tag,
      "Export a verified unpublished canonical authored plan",
      ref("V2CanonicalDraftTransferDocument"),
      { parameters, errors: [400, 404, 409] },
    ),
  },
  "/api/paideuo/v2/programs/import-canonical-draft": {
    post: {
      ...canonicalImport,
      responses: {
        ...canonicalImport.responses,
        201: {
          description: "Independent canonical draft created.",
          content: json(canonicalReceipt),
        },
        413: { description: "Transfer document exceeds size limit." },
      },
    },
  },
  "/api/paideuo/programs/{programId}/v2/interchange/revision-transfer": {
    get: operation(
      "exportV2RevisionTransfer",
      tag,
      "Export an audited portable V2 draft",
      ref("V2RevisionTransferDocument"),
      { parameters, errors: [400, 404, 409] },
    ),
    post: {
      ...importOperation,
      responses: {
        ...importOperation.responses,
        201: { description: "New target draft created.", content: json(receipt) },
        413: { description: "Transfer document exceeds size limit." },
      },
    },
  },
};
