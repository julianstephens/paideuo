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
export const schemas = {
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
export const paths = {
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
