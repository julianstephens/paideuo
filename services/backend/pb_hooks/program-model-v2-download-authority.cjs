/* oxlint-disable import/no-commonjs */
const { serialize } = require("./program-model-v2-domain.cjs");
const table = "paideuo_v2_download_authority";
const key = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(value);
const operationKey = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(value);
const hash = (value) => $security.sha256(serialize(value));
const hashPattern = /^[a-f0-9]{64}$/;
const rows = (db, name, filter, params) => db.findRecordsByFilter(name, filter, "id", 0, 0, params);
const fields = (input, names) =>
  input &&
  typeof input === "object" &&
  !Array.isArray(input) &&
  Object.keys(input).length === names.length &&
  names.every((name) => Object.prototype.hasOwnProperty.call(input, name));
const validate = (input, release) => {
  const names = [
    "operationId",
    "deviceKey",
    "executionId",
    "publicationVersion",
    "snapshotHash",
    ...(release ? ["downloadSequence"] : []),
  ];
  if (
    !fields(input, names) ||
    !operationKey(input.operationId) ||
    !key(input.deviceKey) ||
    !key(input.executionId) ||
    !Number.isSafeInteger(input.publicationVersion) ||
    input.publicationVersion < 1 ||
    !hashPattern.test(input.snapshotHash) ||
    (release && (!Number.isSafeInteger(input.downloadSequence) || input.downloadSequence < 1))
  )
    throw new BadRequestError("Invalid V2 download authority request.");
  return input;
};
const hydrate = (record) => ({
  recordId: record.id,
  deviceKey: record.getString("device_key"),
  executionId: record.getString("execution_id"),
  publicationVersion: record.getInt("publication_version"),
  snapshotHash: record.getString("snapshot_hash"),
  operationId: record.getString("operation_id"),
  requestHash: record.getString("request_hash"),
  event: record.getString("event"),
  sequence: record.getInt("sequence"),
  publicationId: record.getString("publication"),
});
const current = (events) =>
  [...events]
    .sort(
      (left, right) =>
        left.sequence - right.sequence || left.recordId.localeCompare(right.recordId),
    )
    .at(-1);
const state = (events, deviceKey, executionId) => {
  const matching = events.filter(
    (event) => event.deviceKey === deviceKey && event.executionId === executionId,
  );
  const ordered = [...matching].sort(
    (left, right) => left.sequence - right.sequence || left.recordId.localeCompare(right.recordId),
  );
  if (
    ordered.some((event, index) => {
      if (
        event.sequence !== index + 1 ||
        event.event !== (index % 2 === 0 ? "downloaded" : "released")
      )
        return true;
      if (index % 2 === 1) {
        const previous = ordered[index - 1];
        return (
          event.publicationId !== previous.publicationId ||
          event.snapshotHash !== previous.snapshotHash ||
          event.publicationVersion !== previous.publicationVersion
        );
      }
      return false;
    })
  )
    throw new ApiError(409, "V2 download authority sequence requires reconciliation.");
  const latest = current(ordered);
  return latest
    ? {
        state: latest.event === "downloaded" ? "downloaded-unreleased" : "released",
        event: latest,
      }
    : { state: "never-downloaded", event: null };
};
const inspectExecution = (events, executionId) => {
  const deviceKeys = [
    ...new Set(
      events.filter((event) => event.executionId === executionId).map((event) => event.deviceKey),
    ),
  ].sort();
  const devices = deviceKeys.map((deviceKey) => state(events, deviceKey, executionId));
  const protectedDevices = devices
    .filter((device) => device.state === "downloaded-unreleased")
    .map((device) => ({
      deviceKey: device.event.deviceKey,
      receiptId: device.event.recordId,
      sequence: device.event.sequence,
      publicationVersion: device.event.publicationVersion,
      snapshotHash: device.event.snapshotHash,
    }));
  return {
    state: protectedDevices.length
      ? "downloaded-unreleased"
      : devices.length
        ? "released"
        : "never-downloaded",
    protected: protectedDevices.length > 0,
    protectedDevices,
  };
};
const ownerContext = (db, programId, owner) => {
  if (
    !rows(db, "paideuo_programs", "id = {:programId} && owner = {:owner}", {
      programId,
      owner,
    }).length
  )
    throw new NotFoundError("Program not found.");
  const eventRows = rows(db, table, "program = {:programId}", { programId });
  if (eventRows.some((row) => row.getString("owner") !== owner))
    throw new ApiError(409, "Stored V2 download authority contains foreign ownership.");
  const events = eventRows.map(hydrate);
  if (
    events.some(
      (event) =>
        !["downloaded", "released"].includes(event.event) ||
        !key(event.deviceKey) ||
        !key(event.executionId) ||
        !hashPattern.test(event.snapshotHash) ||
        !operationKey(event.operationId) ||
        !Number.isSafeInteger(event.publicationVersion) ||
        event.publicationVersion < 1 ||
        !hashPattern.test(event.requestHash) ||
        event.sequence < 1 ||
        event.requestHash !==
          hash({
            operationId: event.operationId,
            deviceKey: event.deviceKey,
            executionId: event.executionId,
            publicationVersion: event.publicationVersion,
            snapshotHash: event.snapshotHash,
            ...(event.event === "released" ? { downloadSequence: event.sequence - 1 } : {}),
          }),
    ) ||
    new Set(events.map((event) => event.operationId)).size !== events.length
  )
    throw new ApiError(409, "Stored V2 download authority requires reconciliation.");
  return events;
};
const currentPlan = (db, programId, owner) => {
  let selection = null;
  try {
    selection = require(__hooks + "/program-model-v2-native-read.cjs").read(db, programId, owner);
  } catch (error) {
    if (error instanceof ApiError || error?.status === 409) throw error;
    throw error;
  }
  return (
    selection?.plan ??
    require(__hooks + "/program-model-v2-published-consumer.cjs").inventory(db, programId, owner)
  );
};
const publicationContext = (db, programId, owner, input) => {
  const plan = currentPlan(db, programId, owner);
  const item = plan.items.find((candidate) => candidate.executionId === input.executionId);
  const seal = plan.seals.find((candidate) => candidate.executionId === input.executionId);
  if (
    !item ||
    !seal ||
    item.revision !== input.publicationVersion ||
    seal.snapshotHash !== input.snapshotHash
  )
    throw new ApiError(409, "Downloaded V2 binding is not selected current authority.");
  const publications = rows(
    db,
    "paideuo_v2_published_executions",
    "program = {:programId} && owner = {:owner} && reservation = {:executionId}",
    { programId, owner, executionId: input.executionId },
  );
  const matching = publications.filter(
    (publication) =>
      publication.getString("snapshot_hash") === input.snapshotHash &&
      publication.getInt("revision") === input.publicationVersion,
  );
  if (matching.length !== 1)
    throw new ApiError(409, "Downloaded V2 publication provenance requires reconciliation.");
  return { item, publication: matching[0] };
};
const receipt = (event, replayed) => ({
  status: event.event === "downloaded" ? "downloaded" : "released",
  operationId: event.operationId,
  deviceKey: event.deviceKey,
  executionId: event.executionId,
  publicationVersion: event.publicationVersion,
  snapshotHash: event.snapshotHash,
  sequence: event.sequence,
  receiptId: event.recordId,
  replayed,
});
const existingReplay = (events, input, requestHash) => {
  const existing = events.filter((event) => event.operationId === input.operationId);
  if (existing.length > 1) throw new ApiError(409, "Ambiguous V2 download operation receipt.");
  if (!existing.length) return null;
  const event = existing[0];
  if (
    event.requestHash !== requestHash ||
    event.deviceKey !== input.deviceKey ||
    event.executionId !== input.executionId ||
    event.publicationVersion !== input.publicationVersion ||
    event.snapshotHash !== input.snapshotHash
  )
    throw new ApiError(409, "Download authority operation ID reused with different content.");
  return receipt(event, true);
};
const nextTransition = (events, input, event, publicationId, completed) => {
  const authority = state(events, input.deviceKey, input.executionId);
  if (completed) {
    throw new ApiError(
      409,
      event === "released"
        ? "Completed V2 evidence permanently protects this execution."
        : "Completed V2 execution cannot be downloaded.",
    );
  }
  if (event === "downloaded") {
    if (authority.state === "downloaded-unreleased")
      throw new ApiError(409, "This exact V2 download is already protected.");
    return authority.event ? authority.event.sequence + 1 : 1;
  }
  if (
    event !== "released" ||
    authority.state !== "downloaded-unreleased" ||
    authority.event?.sequence !== input.downloadSequence ||
    authority.event.publicationId !== publicationId ||
    authority.event.snapshotHash !== input.snapshotHash
  )
    throw new ApiError(409, "Download authority release is stale or ineligible.");
  return input.downloadSequence + 1;
};
const saveEvent = (db, programId, owner, publicationId, input, event, sequence) => {
  const requestHash = hash(input);
  const record = new Record(db.findCollectionByNameOrId(table), {
    owner,
    program: programId,
    publication: publicationId,
    device_key: input.deviceKey,
    execution_id: input.executionId,
    publication_version: input.publicationVersion,
    snapshot_hash: input.snapshotHash,
    operation_id: input.operationId,
    request_hash: requestHash,
    event,
    sequence,
  });
  db.save(record);
  return receipt(hydrate(record), false);
};
const download = (event) => {
  const input = validate(event.requestInfo().body, false);
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  let result,
    replayed = false;
  event.app.runInTransaction((tx) => {
    const events = ownerContext(tx, programId, owner);
    const prior = existingReplay(events, input, hash(input));
    if (prior) {
      result = prior;
      replayed = true;
      return;
    }
    const { publication } = publicationContext(tx, programId, owner, input);
    const completed =
      rows(
        tx,
        "paideuo_v2_execution_results",
        "program = {:programId} && owner = {:owner} && execution = {:executionId}",
        { programId, owner, executionId: input.executionId },
      ).length > 0;
    result = saveEvent(
      tx,
      programId,
      owner,
      publication.id,
      input,
      "downloaded",
      nextTransition(events, input, "downloaded", publication.id, completed),
    );
  });
  return event.json(replayed ? 200 : 201, result);
};
const release = (event) => {
  const input = validate(event.requestInfo().body, true);
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  let result,
    replayed = false;
  event.app.runInTransaction((tx) => {
    const events = ownerContext(tx, programId, owner);
    const prior = existingReplay(events, input, hash(input));
    if (prior) {
      if (prior.status !== "released")
        throw new ApiError(409, "Operation ID belongs to a different download transition.");
      result = prior;
      replayed = true;
      return;
    }
    const { publication } = publicationContext(tx, programId, owner, input);
    const completed =
      rows(
        tx,
        "paideuo_v2_execution_results",
        "program = {:programId} && owner = {:owner} && execution = {:executionId}",
        { programId, owner, executionId: input.executionId },
      ).length > 0;
    result = saveEvent(
      tx,
      programId,
      owner,
      publication.id,
      input,
      "released",
      nextTransition(events, input, "released", publication.id, completed),
    );
  });
  return event.json(replayed ? 200 : 201, result);
};
module.exports = {
  download,
  release,
  state,
  inspectExecution,
  validate,
  hydrate,
  nextTransition,
  ownerContext,
};
