/* oxlint-disable import/no-commonjs */
const { serialize } = require("./program-model-v2-domain.cjs");
const { preview: previewTemplate } = require("./program-model-v2-session-reuse.cjs");
const {
  sessionPrescriptionDetails,
  toPrescription,
} = require("./program-model-v2-phase-components.cjs");
const { validProjection } = require("./program-model-v2-consumer-contract.cjs");
const hash = (value) => $security.sha256(serialize(value));
const json = (record, field, fallback) => JSON.parse(record.getString(field) || fallback);
const templateFor = (db, owner, templateId) => {
  const [record] = db.findRecordsByFilter(
    "paideuo_session_templates",
    "owner = {:owner} && id = {:id}",
    "id",
    0,
    0,
    { owner, id: templateId },
  );
  if (!record) throw new NotFoundError("Prescription source template not found.");
  return {
    id: record.id,
    externalId: record.getString("external_id") || null,
    name: record.getString("name"),
    description: record.getString("description"),
    sessionType: record.getString("session_type"),
    optional: record.getBool("optional"),
    requiredMeasurements: json(record, "required_measurements", "null") ?? [],
    plannedDurationMin: json(record, "planned_duration_min", "null"),
    plannedDurationMax: json(record, "planned_duration_max", "null"),
    plannedRpeMin: json(record, "planned_rpe_min", "null"),
    plannedRpeMax: json(record, "planned_rpe_max", "null"),
    plannedIntensity: record.getString("planned_intensity") || null,
    components: json(record, "components", "[]"),
    updated: record.getString("updated"),
  };
};
const prescriptionFor = (db, owner, sourceId) => {
  const template = templateFor(db, owner, sourceId);
  const { session } = previewTemplate(db, owner, template);
  const sourceHash = hash({ sourceId, updated: template.updated });
  const components = (session.components ?? []).map((component, index) => ({
    ...toPrescription(component),
    key: "revision-component:" + sourceHash.slice(0, 16) + ":" + (index + 1),
  }));
  const prescription = {
    title: session.title,
    sessionType: session.sessionType ?? "other",
    description: "",
    notes: session.notes,
    ...sessionPrescriptionDetails(session),
    optional: session.priority === "optional",
    components,
  };
  if (!validProjection({ prescription, completion: null, componentResults: [] }))
    throw new ApiError(409, "Prescription source does not satisfy the execution contract.");
  return { prescription, sourceId, sourceHash };
};
const syntheticIdentity = (kind, command, version) =>
  kind + ":" + hash({ kind, command, version }).slice(0, 32);
const syntheticExecution = ({
  selection,
  command,
  sourceMember,
  sourceExecution,
  prescription,
  plannedLocalDate,
}) => {
  const identityHash = hash({
    selectionId: selection.selectionId,
    command,
    sourceMember: sourceMember.contributionIdentity,
  });
  const executionId = syntheticIdentity(
    "revision-execution",
    command,
    selection.authorityVersion + 1,
  );
  const stagingId = "revision-stage:" + identityHash.slice(0, 32);
  const contributionIdentity = "revision-contribution:" + identityHash.slice(0, 32);
  const logicalKey = "revision-logical:" + identityHash.slice(0, 32);
  const member = {
    contributionIdentity,
    componentKey: "v2-member:" + contributionIdentity,
    trackKey: sourceMember.trackKey,
    sourceRuleKey: sourceMember.sourceRuleKey,
    recurrenceOrdinal: sourceMember.recurrenceOrdinal,
    prescriptionVersion: sourceMember.prescriptionVersion + 1,
    prescriptionSnapshot: prescription,
    order: sourceMember.order,
    required: !prescription.optional,
  };
  const members =
    command.kind === "replace-prescription"
      ? sourceExecution.members.map((existing) =>
          existing.contributionIdentity === sourceMember.contributionIdentity
            ? member
            : JSON.parse(JSON.stringify(existing)),
        )
      : [member];
  return {
    execution: {
      schemaVersion: 2,
      kind: "v2_published_execution",
      state: "published",
      programId: selection.basis.programId,
      executionId,
      stagingId,
      logicalKey,
      hostIdentity: logicalKey,
      plannedLocalDate,
      timezone: sourceExecution.timezone,
      revision: selection.authorityVersion + 1,
      offlineSyncAuthority: "unverified",
      executionEnabled: false,
      completionEnabled: false,
      members,
    },
    sourceMember,
    commandId: command.commandId,
  };
};
module.exports = { prescriptionFor, syntheticExecution };
