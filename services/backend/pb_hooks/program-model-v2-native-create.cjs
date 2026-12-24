/* oxlint-disable import/no-commonjs */
// Create a native source graph and immutable initial schedule anchor together.
// No legacy blocks, scheduled sessions, reservations, publication or authority.
const { serialize, validateModelGraph } = require("./program-model-v2-domain.cjs");
const { createDraft } = require("./program-model-v2.cjs");
const { establish, publicAnchor } = require("./program-model-v2-anchor.cjs");

const hash = (value) => $security.sha256(serialize(value));
const prefix = "native-create:";
const anchorOperation = (operationId) => prefix + operationId;
const draftOperation = (operationId) => "native-draft:" + operationId;
const find = (db, table, filter, params) =>
  db.findRecordsByFilter(table, filter, "id", 0, 0, params);
const fail = (message) => {
  throw new BadRequestError(message);
};
const conflict = () => {
  throw new ApiError(409, "Native program creation requires reconciliation or a fresh operation.");
};
const civil = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    fail("Enter a valid start date.");
  const ms = Date.parse(value + "T00:00:00Z");
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== value)
    fail("Enter a valid start date.");
  return ms;
};
const text = (value, label, max, required = false) => {
  if (typeof value !== "string" || value.trim().length > max || (required && !value.trim()))
    fail("Enter a valid " + label + ".");
  return value.trim();
};
const normalizeDetails = (input) => {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some(
      (key) => !["name", "objective", "startLocalDate", "timezone", "operationId"].includes(key),
    )
  )
    fail("Invalid native program creation request.");
  const name = text(input.name, "program name", 100, true);
  const objective = text(input.objective ?? "", "training objective", 10000);
  civil(input.startLocalDate);
  const { timezone, operationId } = input;
  if (
    typeof timezone !== "string" ||
    timezone.length > 100 ||
    !(timezone === "UTC" || /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+$/.test(timezone))
  )
    fail("Choose a valid named IANA timezone.");
  try {
    const decision = require("./program-model-v2-migration-context.cjs").timezoneDecision(timezone);
    if (decision !== undefined) {
      if (!decision) fail("Choose a valid named IANA timezone.");
    } else if (typeof Timezone !== "undefined") {
      if (new Timezone(timezone).string() !== timezone) fail("Choose a valid named IANA timezone.");
    } else new Intl.DateTimeFormat("en", { timeZone: timezone }).format();
  } catch {
    fail("Choose a valid named IANA timezone.");
  }
  if (
    typeof operationId !== "string" ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(operationId)
  )
    fail("A stable operation ID is required.");
  return { name, objective, startLocalDate: input.startLocalDate, timezone, operationId };
};
const normalize = (input) => {
  if (!input || typeof input !== "object" || Array.isArray(input))
    fail("Invalid native program creation request.");
  const { microcycleDays, repeatCount, ...details } = input;
  const normalized = normalizeDetails(details),
    start = civil(normalized.startLocalDate);
  if (
    !Number.isSafeInteger(microcycleDays) ||
    microcycleDays < 1 ||
    microcycleDays > 365 ||
    !Number.isSafeInteger(repeatCount) ||
    repeatCount < 1 ||
    repeatCount > 520 ||
    microcycleDays * repeatCount > 3650
  )
    fail("Choose 1–365 days per microcycle and a total horizon of at most 3650 days.");
  const endLocalDate = new Date(start + (microcycleDays * repeatCount - 1) * 86400000)
    .toISOString()
    .slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(endLocalDate))
    fail("The schedule horizon is outside the supported calendar.");
  return { ...normalized, endLocalDate, microcycleDays, repeatCount };
};

const modelFor = (programId, input) => ({
  modelVersion: 2,
  programKey: programId,
  timezone: input.timezone,
  cycles: [
    { key: "initial-microcycle", kind: "micro", durationDays: input.microcycleDays, position: 1 },
  ],
  instances: Array.from({ length: input.repeatCount }, (_, index) => ({
    key: "initial-microcycle-" + (index + 1),
    cycleKey: "initial-microcycle",
    ordinal: index + 1,
    startRelativeDay: index * input.microcycleDays + 1,
    endRelativeDayExclusive: (index + 1) * input.microcycleDays + 1,
  })),
  relativeDays: [],
  tracks: [],
  contributions: [],
});

const readReceipt = (tx, programId, owner, operationId) => {
  const receipts = find(
    tx,
    "paideuo_v2_revisions",
    "program = {:programId} && owner = {:owner} && operation_id = {:operationId}",
    { programId, owner, operationId: draftOperation(operationId) },
  );
  if (receipts.length !== 1 || receipts[0].getString("kind") !== "structure_edit") conflict();
  return receipts[0];
};

const resultFor = (id, anchor, input) => ({
  id,
  modelVersion: 2,
  status: "draft",
  anchor,
  microcycleDays: input.microcycleDays,
  repeatCount: input.repeatCount,
});

const create = (event) => {
  const owner = event.auth.id;
  const input = normalize(event.requestInfo().body);
  const requestHash = hash(input);
  const anchorInput = {
    startLocalDate: input.startLocalDate,
    endLocalDate: input.endLocalDate,
    timezone: input.timezone,
    operationId: anchorOperation(input.operationId),
  };
  let result,
    replayed = false;
  event.app.runInTransaction((tx) => {
    // The existing owner/operation unique index serializes initial creation retries.
    const anchors = find(
      tx,
      "paideuo_v2_schedule_anchors",
      "owner = {:owner} && operation_id = {:operationId}",
      { owner, operationId: anchorInput.operationId },
    );
    if (anchors.length > 1) conflict();
    if (anchors.length === 1) {
      const row = anchors[0],
        programId = row.getString("program");
      const programs = find(tx, "paideuo_programs", "id = {:programId} && owner = {:owner}", {
        programId,
        owner,
      });
      if (programs.length !== 1) conflict();
      const receipt = readReceipt(tx, programId, owner, input.operationId);
      let after;
      try {
        after = JSON.parse(receipt.getString("after_state"));
      } catch {
        conflict();
      }
      const expected = modelFor(programId, input),
        operationId = draftOperation(input.operationId);
      const anchor = publicAnchor(row);
      if (
        after?.nativeCreationHash !== requestHash ||
        serialize(after.sourceModel) !== serialize(expected) ||
        receipt.getString("request_hash") !== hash({ model: expected, operationId }) ||
        row.getString("request_hash") !== hash(anchorInput) ||
        anchor.startLocalDate !== input.startLocalDate ||
        anchor.endLocalDate !== input.endLocalDate ||
        anchor.timezone !== input.timezone ||
        anchor.revision !== 1
      )
        conflict();
      result = resultFor(programId, anchor, input);
      replayed = true;
      return;
    }
    if (
      find(tx, "paideuo_programs", "owner = {:owner}", { owner }).some(
        (program) =>
          require("./program-model-v2-lifecycle.cjs").metadata(tx, program).name.toLowerCase() ===
          input.name.toLowerCase(),
      )
    )
      fail("A program with that name already exists.");
    const program = new Record(tx.findCollectionByNameOrId("paideuo_programs"), {
      owner,
      name: input.name,
      objective: input.objective,
      description: "",
      status: "draft",
    });
    tx.save(program);
    const model = modelFor(program.id, input),
      operationId = draftOperation(input.operationId);
    validateModelGraph(model);
    const created = createDraft(
      tx,
      program.id,
      owner,
      model,
      operationId,
      hash({ model, operationId }),
    );
    const receipt = readReceipt(tx, program.id, owner, input.operationId);
    receipt.set("after_state", {
      result: created,
      sourceModel: model,
      nativeCreationHash: requestHash,
    });
    tx.save(receipt);
    const anchor = establish(tx, program.id, owner, anchorInput).result;
    result = resultFor(program.id, anchor, input);
  });
  return event.json(replayed ? 200 : 201, { ...result, replayed });
};

// Scoped marker for the new native-only draft path. Do not reinterpret older
// migrated/authoring anchors or modify their existing authority.
const isNativeCreated = (db, programId, owner) => {
  // An exported V1-only schema has neither collection. A partial V2 schema
  // is not evidence that native authority is absent; refuse edits instead.
  const anchorsExist = db.hasTable("paideuo_v2_schedule_anchors");
  const revisionsExist = db.hasTable("paideuo_v2_revisions");
  if (!anchorsExist && !revisionsExist) return false;
  if (!anchorsExist || !revisionsExist)
    throw new ApiError(409, "V2 draft schema is incomplete; apply the required migrations.");
  if (require("./program-model-v2-phase-plan.cjs").hasDetails(db, programId, owner)) return true;
  return find(db, "paideuo_v2_schedule_anchors", "program = {:programId} && owner = {:owner}", {
    programId,
    owner,
  }).some((row) => {
    const operation = row.getString("operation_id");
    if (!operation.startsWith(prefix)) return false;
    const receipts = find(
      db,
      "paideuo_v2_revisions",
      "program = {:programId} && owner = {:owner} && operation_id = {:operationId}",
      { programId, owner, operationId: draftOperation(operation.slice(prefix.length)) },
    );
    // Preserve legacy anchors that happened to use this prefix before reservation.
    return receipts.some((receipt) => {
      if (receipt.getString("kind") !== "structure_edit") return false;
      try {
        return /^[0-9a-f]{64}$/.test(
          JSON.parse(receipt.getString("after_state"))?.nativeCreationHash,
        );
      } catch {
        return false;
      }
    });
  });
};
module.exports = { create, normalize, normalizeDetails, modelFor, isNativeCreated };
