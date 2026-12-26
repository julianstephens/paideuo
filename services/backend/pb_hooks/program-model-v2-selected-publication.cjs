/* oxlint-disable import/no-commonjs */
const { serialize } = require("./program-model-v2-domain.cjs");
const {
  validatePublishedExecution,
} = require("./program-model-v2-published-execution-contract.cjs");
const read = (db, table, filter, params) =>
  db.findRecordsByFilter(table, filter, "id", 0, 0, params);
const hash = (value) => $security.sha256(serialize(value));
const fail = (message) => {
  throw new ApiError(409, message || "Selected V2 publication requires reconciliation.");
};
const parse = (row, field) => {
  try {
    return JSON.parse(row.getString(field) || "null");
  } catch {
    fail("Selected V2 publication receipt is malformed.");
  }
};
const selectedChain = (db, programId, owner) => {
  const selections = read(db, "paideuo_v2_publication_selections", "program = {:programId}", {
    programId,
  });
  if (!selections.length) return [];
  selections.sort((left, right) => left.getInt("version") - right.getInt("version"));
  if (
    selections.some(
      (selection, index) =>
        selection.getString("owner") !== owner ||
        selection.getString("program") !== programId ||
        selection.getInt("version") !== index + 1 ||
        selection.getString("previous_selection") !== (index ? selections[index - 1].id : ""),
    )
  )
    fail(
      "V2 publication selection chain requires reconciliation because it is incomplete or foreign.",
    );
  return selections;
};
const initialReceiptState = (receipt) => {
  const state = parse(receipt, "after_state");
  if (receipt.getString("kind") !== "publish" || !state?.publicationResult)
    fail("Initial V2 publication selection receipt is invalid.");
  return state.publicationResult;
};
const successorReceiptState = (receipt) => {
  const state = parse(receipt, "after_state");
  if (
    receipt.getString("kind") !== "publish_revision" ||
    !state?.revisionPublicationResult ||
    state.revisionPublicationResult.kind !== "v2_successor_publication" ||
    state.revisionPublicationResult.status !== "published"
  )
    fail("Successor V2 publication selection receipt is invalid.");
  return state.revisionPublicationResult;
};
const publicationRows = (db, programId, owner, ids) => {
  const all = read(db, "paideuo_v2_published_executions", "program = {:programId}", { programId });
  if (all.some((row) => row.getString("owner") !== owner))
    fail("V2 publication history contains foreign ownership.");
  const byId = new Map(all.map((row) => [row.id, row]));
  const selected = ids.map((id) => byId.get(id));
  if (selected.some((row) => !row) || new Set(ids).size !== ids.length)
    fail("Selected V2 publication membership is incomplete.");
  return selected;
};
const validateSnapshot = (db, row, programId, owner) => {
  const reservations = read(db, "paideuo_v2_execution_reservations", "id = {:id}", {
    id: row.getString("reservation"),
  });
  const reservation = reservations[0];
  const stages = reservation
    ? read(db, "paideuo_v2_execution_staging", "id = {:id}", {
        id: reservation.getString("staging"),
      })
    : [];
  const stage = stages[0];
  let snapshot;
  try {
    snapshot = validatePublishedExecution(JSON.parse(row.getString("snapshot") || "null"));
  } catch {
    fail("Selected V2 publication snapshot is invalid.");
  }
  if (
    !reservation ||
    !stage ||
    reservation.getString("owner") !== owner ||
    reservation.getString("program") !== programId ||
    stage.getString("owner") !== owner ||
    stage.getString("program") !== programId ||
    snapshot.executionId !== reservation.id ||
    snapshot.stagingId !== stage.id ||
    snapshot.programId !== programId ||
    snapshot.logicalKey !== row.getString("logical_key") ||
    snapshot.logicalKey !== reservation.getString("logical_key") ||
    snapshot.logicalKey !== stage.getString("logical_key") ||
    row.getString("execution_key") !== reservation.getString("execution_key") ||
    snapshot.revision !== row.getInt("revision") ||
    hash(snapshot) !== row.getString("snapshot_hash")
  )
    fail("Selected V2 publication identity or seal mismatch.");
  return snapshot;
};
const validateRowReceipt = (db, row, programId, owner) => {
  const [receipt] = read(
    db,
    "paideuo_v2_revisions",
    "program = {:programId} && operation_id = {:operationId}",
    { programId, operationId: row.getString("operation_id") },
  );
  if (!receipt || receipt.getString("owner") !== owner)
    fail("V2 snapshot publication receipt is missing.");
  if (row.getInt("revision") === 1) {
    const result = initialReceiptState(receipt);
    if (!result.published?.some((item) => item.publicationId === row.id))
      fail("Initial V2 snapshot lacks publication authority.");
    return;
  }
  const result = successorReceiptState(receipt);
  if (
    result.version !== row.getInt("revision") ||
    !result.published?.some(
      (item) => item.publicationId === row.id && item.executionId === row.getString("reservation"),
    )
  )
    fail("Successor V2 snapshot lacks publication authority.");
};
const loadSuccessor = (db, programId, owner, selection) => {
  const [receipt] = read(db, "paideuo_v2_revisions", "id = {:id}", {
    id: selection.getString("publication_receipt"),
  });
  if (
    !receipt ||
    receipt.getString("owner") !== owner ||
    receipt.getString("program") !== programId
  )
    fail("Selected successor receipt is missing or foreign.");
  const result = successorReceiptState(receipt);
  const structure = parse(receipt, "after_state").structure;
  if ((structure !== undefined) !== (result.structureHash !== undefined) ||
      (structure && hash(structure) !== result.structureHash)) fail("Structural revision seal mismatch.");
  const version = selection.getInt("version");
  const selectedIds = result.selectedPublicationIds;
  if (
    result.programId !== programId ||
    result.version !== version ||
    result.previousSelectionId !== selection.getString("previous_selection") ||
    selection.getString("operation_id") !== receipt.getString("operation_id") ||
    selection.getString("request_hash") !== receipt.getString("request_hash") ||
    selection.getString("basis_hash") !== result.basisHash ||
    !Array.isArray(selectedIds) ||
    (!selectedIds.length &&
      !require("./program-model-v2-lifecycle.cjs").hasCompletionProof(
        db, programId, owner, version, result.basisHash,
      ))
  )
    fail("Successor selection does not match its publication receipt.");
  const rows = publicationRows(db, programId, owner, selectedIds);
  const items = rows.map((row) => {
    validateRowReceipt(db, row, programId, owner);
    return validateSnapshot(db, row, programId, owner);
  });
  const seals = rows.map((row) => ({
    executionId: row.getString("reservation"),
    snapshotHash: row.getString("snapshot_hash"),
  }));
  const plan = {
    schemaVersion: 2,
    kind: "v2_published_execution_collection",
    programId,
    executionEnabled: false,
    completionEnabled: false,
    offlineSyncAuthority: "unverified",
    items,
    seals,
  };
  const executions = new Set(),
    logical = new Set(),
    contributions = new Set();
  for (const item of items) {
    if (executions.has(item.executionId) || logical.has(item.logicalKey))
      fail("Selected V2 publication contains duplicate execution identity.");
    executions.add(item.executionId);
    logical.add(item.logicalKey);
    for (const member of item.members) {
      if (contributions.has(member.contributionIdentity))
        fail("Selected V2 publication contains duplicate contribution identity.");
      contributions.add(member.contributionIdentity);
    }
  }
  const publicationFingerprint = hash(
    items.map((item) => ({
      executionId: item.executionId,
      snapshotHash: seals.find((seal) => seal.executionId === item.executionId).snapshotHash,
    })),
  );
  if (
    result.publicationFingerprint !== publicationFingerprint ||
    result.basisHash !==
      hash({
        kind: "v2_successor_authority_basis",
        programId,
        previousSelectionId: result.previousSelectionId,
        version,
        publicationFingerprint,
        selectedPublicationIds: selectedIds,
        ...(result.structureHash ? { structureHash: result.structureHash } : {}),
      })
  )
    fail("Successor publication fingerprint or basis hash is invalid.");
  return { plan, result, publicationRows: rows, structure };
};
const selectedStructure = (db, programId, owner, selectionId) => {
  const chain = selectedChain(db, programId, owner);
  const index = chain.findIndex((row) => row.id === selectionId);
  if (index < 0) fail();
  for (let i = index; i > 0; i--) {
    const [receipt] = read(db, "paideuo_v2_revisions", "id = {:id}", {
      id: chain[i].getString("publication_receipt"),
    });
    if (!receipt || receipt.getString("owner") !== owner || receipt.getString("program") !== programId) fail();
    const state = parse(receipt, "after_state");
    const result = state?.revisionPublicationResult;
    if (!result || result.basisHash !== chain[i].getString("basis_hash") ||
        result.basisHash !== hash({
          kind: "v2_successor_authority_basis", programId,
          previousSelectionId: result.previousSelectionId, version: result.version,
          publicationFingerprint: result.publicationFingerprint,
          selectedPublicationIds: result.selectedPublicationIds,
          ...(result.structureHash ? { structureHash: result.structureHash } : {}),
        })) fail("Historical structural selection basis mismatch.");
    if (state?.structure || result.structureHash) {
      const structure = loadSuccessor(db, programId, owner, chain[i]).structure;
      require("./program-model-v2-athlete-planning.cjs").assertReferences(db, owner, structure.model);
      return structure;
    }
  }
  // The initial canonical draft is the selected genesis if no structural
  // successor has superseded it, including after occurrence-only revisions.
  const revisions = read(db, "paideuo_v2_revisions", "program = {:programId}", { programId });
  const proof = revisions.find((r) => r.getString("kind") === "stage" && parse(r, "after_state")?.phasePublication?.canonicalDraft);
  if (proof) {
    if (proof.getString("owner") !== owner) fail();
    const anchors = read(db, "paideuo_v2_schedule_anchors", "program = {:programId}", { programId });
    if (anchors.length !== 1 || anchors[0].getString("owner") !== owner) fail();
    return require("./program-model-v2-draft-authoring.cjs").published(db, programId, owner,
      parse(proof, "after_state").phasePublication, require("./program-model-v2-anchor.cjs").publicAnchor(anchors[0]));
  }
  return null;
};
module.exports = { selectedChain, loadSuccessor, validateSnapshot, selectedStructure };

