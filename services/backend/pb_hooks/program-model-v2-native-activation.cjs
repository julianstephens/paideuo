/* oxlint-disable import/no-commonjs */
const { serialize } = require("./program-model-v2-domain.cjs");
const { inspectInitial, inspectSelected } = require("./program-model-v2-native-authority.cjs");
const { triggerStatements } = require("./program-model-v2-v1-guard.cjs");
const table = "paideuo_v2_native_authority",
  receiptsTable = "paideuo_v2_activation_receipts";
const selectionsTable = "paideuo_v2_publication_selections";
const read = (db, name, filter, params) => db.findRecordsByFilter(name, filter, "id", 0, 0, params);
const rows = (db, name, programId) => read(db, name, "program = {:programId}", { programId });
const sha = (value) => $security.sha256(serialize(value));
const fail = (message) => {
  throw new ApiError(409, message || "Native V2 authority requires reconciliation.");
};
const shaPattern = /^[a-f0-9]{64}$/;
const operationPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const fields = (x, keys) =>
  x &&
  typeof x === "object" &&
  !Array.isArray(x) &&
  Object.keys(x).length === keys.length &&
  keys.every((k) => Object.prototype.hasOwnProperty.call(x, k));
const owned = (db, programId, owner) => {
  if (
    !owner ||
    !programId ||
    read(db, "paideuo_programs", "id = {:programId} && owner = {:owner}", { programId, owner })
      .length !== 1
  )
    throw new NotFoundError("Program not found.");
};
const statements = () => [
  ...triggerStatements().map((s) =>
    s
      .replace("pmv2_fence_", "pmv2_native_fence_")
      .replaceAll("paideuo_v2_cutover_authority", table)
      .replace(
        "V1 workout writes are disabled for this V2 program",
        "V1 workout writes are disabled for this native V2 program",
      ),
  ),
  ...[receiptsTable, table].flatMap((name) =>
    ["UPDATE", "DELETE"].map(
      (action) =>
        "CREATE TRIGGER pmv2_initial_" +
        name +
        "_" +
        action.toLowerCase() +
        " BEFORE " +
        action +
        " ON " +
        name +
        " BEGIN SELECT RAISE(ABORT, 'Native V2 initial authority is immutable'); END",
    ),
  ),
];
const selectionStatements = () =>
  ["UPDATE", "DELETE"].map(
    (action) =>
      "CREATE TRIGGER pmv2_selection_" +
      action.toLowerCase() +
      " BEFORE " +
      action +
      " ON " +
      selectionsTable +
      " BEGIN SELECT RAISE(ABORT, 'Native V2 publication selection is immutable'); END",
  );
const requireFences = (db) => {
  // Read the schema once, but still require every exact immutable fence.
  // Do not cache across transactions: a missing or altered trigger must fail shut.
  const actual = arrayOf(new DynamicModel({ name: "", sql: "" }));
  try {
    db.db().newQuery("SELECT name, sql FROM sqlite_schema WHERE type='trigger'").all(actual);
  } catch {
    fail("Native V2 authority write fences are unavailable.");
  }
  const byName = new Map(Array.from(actual, (row) => [row.name, row.sql]));
  for (const sql of [...statements(), ...selectionStatements()]) {
    if (byName.get(sql.split(" ")[2]) !== sql)
      fail("Native V2 authority write fences require reconciliation.");
  }
};
const checkStorage = (db, programId, owner) => {
  const authority = rows(db, table, programId),
    receipts = rows(db, receiptsTable, programId),
    selections = rows(db, selectionsTable, programId);
  if (
    authority.length !== receipts.length ||
    authority.length > 1 ||
    (authority.length === 0 && selections.length !== 0) ||
    (authority.length === 1 && selections.length === 0) ||
    [...authority, ...receipts, ...selections].some(
      (r) => r.getString("owner") !== owner || r.getString("program") !== programId,
    )
  )
    fail();
  const genesis = selections.filter((row) => row.getInt("version") === 1);
  if (authority.length && genesis.length !== 1) fail();
  return {
    authority: authority[0],
    receipt: receipts[0],
    selection: genesis[0],
    selections,
  };
};
const noRehearsal = (programId, owner) => {
  if (
    typeof $os !== "undefined" &&
    $os.getenv("PAIDEUO_PMV2_RUNTIME_PROGRAM") === programId &&
    $os.getenv("PAIDEUO_PMV2_RUNTIME_OWNER") === owner
  )
    fail("Disable disposable runtime opt-in before initial native selection.");
};
const publicResult = (basis, receipt, authority, authorityVersion = 1) => ({
  kind: "v2_native_authority",
  programId: basis.programId,
  publicationReceiptId: basis.receiptId,
  publicationFingerprint: basis.publicationFingerprint,
  publishedCount: basis.publishedCount,
  basisHash: basis.basisHash,
  authorityVersion,
  activationReceiptId: receipt.id,
  authorityId: authority.id,
  status: "selected",
  executionEnabled: false,
  completionEnabled: false,
  offlineSyncAuthority: "unverified",
});
const selectionFields = (authority, receipt) => ({
  owner: authority.getString("owner"),
  program: authority.getString("program"),
  authority: authority.id,
  publication_receipt: authority.getString("publication_receipt"),
  version: 1,
  previous_selection: "",
  operation_id: receipt.getString("operation_id"),
  request_hash: receipt.getString("request_hash"),
  basis_hash: authority.getString("basis_hash"),
});
const validateStored = (basis, authority, receipt, selection) => {
  // Only the genesis version is eligible until an atomic revision transaction
  // and offline reconciliation contract are implemented. Never select the latest
  // row simply because it has a greater version.
  const expected = selectionFields(authority, receipt);
  if (
    !selection?.id ||
    selection.getInt("version") !== 1 ||
    Object.entries(expected).some(
      ([key, value]) => key !== "version" && selection.getString(key) !== value,
    )
  )
    fail();
  let saved;
  try {
    saved = JSON.parse(receipt.getString("basis"));
  } catch {
    fail();
  }
  const operationId = receipt.getString("operation_id");
  if (
    !operationPattern.test(operationId) ||
    receipt.getString("request_hash") !==
      sha({
        operationId,
        expectedBasisHash: basis.basisHash,
        expectedAuthorityVersion: 0,
      }) ||
    serialize(saved) !== serialize(basis) ||
    receipt.getString("basis_hash") !== basis.basisHash ||
    receipt.getString("publication_fingerprint") !== basis.publicationFingerprint ||
    receipt.getString("publication_receipt") !== basis.receiptId ||
    receipt.getInt("authority_version") !== 1 ||
    authority.getInt("version") !== 1 ||
    authority.getString("basis_hash") !== basis.basisHash ||
    authority.getString("publication_receipt") !== basis.receiptId ||
    authority.getString("activation_receipt") !== receipt.id
  )
    fail();
};
// Runtime activation is stricter than the historical selection primitive.
const compatible = (plan) =>
  !!require("./program-model-v2-native-read.cjs").ready({ plan, completed: new Map() }, null);
const blocker = () => "execution_contract";
const activeResult = (db, basis, plan, receipt, authority, owner, authorityVersion = 1) => {
  const access = require("./program-model-v2-runtime.cjs").access(db, basis.programId, owner);
  const enabled = access.enabled === true && access.native === true;
  return {
    ...publicResult(basis, receipt, authority, authorityVersion),
    status: enabled ? "active" : "selected",
    runtimeCompatible: enabled,
    blocker: enabled ? null : blocker(),
    executionEnabled: enabled,
    completionEnabled: enabled,
  };
};
const preview = (event, runtime = false) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  let result;
  event.app.runInTransaction((tx) => {
    owned(tx, programId, owner);
    noRehearsal(programId, owner);
    requireFences(tx);
    const storage = checkStorage(tx, programId, owner);
    const { authority, receipt } = storage;
    if (authority) {
      const selected = verifiedSelection(tx, programId, owner, storage);
      result = runtime
        ? activeResult(
            tx,
            selected.basis,
            selected.plan,
            receipt,
            authority,
            owner,
            selected.authorityVersion,
          )
        : publicResult(selected.basis, receipt, authority, selected.authorityVersion);
    } else {
      const { basis, plan } = inspectInitial(tx, programId, owner);
      const runtimeCompatible = compatible(plan);
      result = {
        kind: "v2_native_activation_preview",
        programId,
        publicationReceiptId: basis.receiptId,
        publicationFingerprint: basis.publicationFingerprint,
        publishedCount: basis.publishedCount,
        basisHash: basis.basisHash,
        authorityVersion: 0,
        status: runtime && !runtimeCompatible ? "blocked" : "ready",
        executionEnabled: false,
        completionEnabled: false,
        offlineSyncAuthority: "unverified",
        // Compatibility is an advisory read of the exact verified candidate, not
        // a grant of execution or completion authority.
        runtimeCompatible,
        ...(runtime ? { blocker: runtimeCompatible ? null : blocker() } : {}),
      };
    }
  });
  return event.json(200, result);
};
const confirm = (event, runtime = false) => {
  const programId = event.request.pathValue("programId"),
    owner = event.auth.id;
  const input = event.requestInfo().body;
  if (
    !fields(input, ["operationId", "expectedBasisHash", "expectedAuthorityVersion"]) ||
    typeof input.operationId !== "string" ||
    !operationPattern.test(input.operationId) ||
    typeof input.expectedBasisHash !== "string" ||
    !shaPattern.test(input.expectedBasisHash) ||
    input.expectedAuthorityVersion !== 0
  )
    throw new BadRequestError("Invalid initial native activation request.");
  let result,
    replayed = false;
  event.app.runInTransaction((tx) => {
    owned(tx, programId, owner);
    noRehearsal(programId, owner);
    requireFences(tx);
    const storage = checkStorage(tx, programId, owner);
    const { authority, receipt, selection } = storage;
    const { basis, plan } = authority
      ? inspectSelected(tx, programId, owner)
      : inspectInitial(tx, programId, owner);
    if (basis.basisHash !== input.expectedBasisHash) fail("Native V2 activation preview is stale.");
    if (
      rows(tx, "paideuo_v2_revisions", programId).some(
        (r) => r.getString("operation_id") === input.operationId,
      )
    )
      fail("Operation ID already belongs to a program revision.");
    if (authority) {
      validateStored(basis, authority, receipt, selection);
      verifiedSelection(tx, programId, owner, storage);
      if (
        receipt.getString("operation_id") !== input.operationId ||
        receipt.getString("request_hash") !== sha(input)
      )
        fail("Native V2 authority already selected with different content.");
      result = runtime
        ? activeResult(tx, basis, plan, receipt, authority, owner)
        : publicResult(basis, receipt, authority);
      replayed = true;
      return;
    }
    if (runtime && !compatible(plan))
      fail("This publication is incompatible with the current execution contract.");
    const savedReceipt = new Record(tx.findCollectionByNameOrId(receiptsTable), {
      owner,
      program: programId,
      publication_receipt: basis.receiptId,
      operation_id: input.operationId,
      request_hash: sha(input),
      basis_hash: basis.basisHash,
      publication_fingerprint: basis.publicationFingerprint,
      authority_version: 1,
      basis,
    });
    tx.save(savedReceipt);
    const savedAuthority = new Record(tx.findCollectionByNameOrId(table), {
      owner,
      program: programId,
      publication_receipt: basis.receiptId,
      activation_receipt: savedReceipt.id,
      version: 1,
      basis_hash: basis.basisHash,
    });
    tx.save(savedAuthority);
    const savedSelection = new Record(
      tx.findCollectionByNameOrId(selectionsTable),
      selectionFields(savedAuthority, savedReceipt),
    );
    tx.save(savedSelection);
    const persisted = checkStorage(tx, programId, owner);
    if (
      !persisted.authority ||
      persisted.authority.id !== savedAuthority.id ||
      persisted.receipt.id !== savedReceipt.id ||
      persisted.selection.id !== savedSelection.id
    )
      fail();
    validateStored(basis, persisted.authority, persisted.receipt, persisted.selection);
    result = runtime
      ? activeResult(tx, basis, plan, persisted.receipt, persisted.authority, owner)
      : publicResult(basis, persisted.receipt, persisted.authority);
    if (runtime && !result.executionEnabled) fail("Runtime activation could not be verified.");
  });
  return event.json(replayed ? 200 : 201, { ...result, replayed });
};
const verifiedSelection = (db, programId, owner, storage) => {
  const { authority, receipt, selection, selections } = storage;
  if (!authority) return null;
  requireFences(db);
  const { basis: initialBasis, plan: initialPlan } = inspectSelected(db, programId, owner);
  validateStored(initialBasis, authority, receipt, selection);
  const chain = require("./program-model-v2-selected-publication.cjs").selectedChain(
    db,
    programId,
    owner,
  );
  if (chain.length !== selections.length || chain[0]?.id !== selection.id)
    fail("Native V2 publication selection chain requires reconciliation.");
  const latest = chain.at(-1);
  if (latest.id === selection.id)
    return {
      basis: initialBasis,
      plan: initialPlan,
      initialPlan,
      authorityId: authority.id,
      activationReceiptId: receipt.id,
      authorityVersion: 1,
      selectionId: selection.id,
    };
  const selected = require("./program-model-v2-selected-publication.cjs").loadSuccessor(
    db,
    programId,
    owner,
    latest,
  );
  const publicationByExecution = new Map(
    selected.publicationRows.map((row) => [row.getString("reservation"), row.id]),
  );
  const sealByExecution = new Map(
    selected.plan.seals.map((seal) => [seal.executionId, seal.snapshotHash]),
  );
  const basis = {
    ...initialBasis,
    receiptId: latest.getString("publication_receipt"),
    publicationFingerprint: selected.result.publicationFingerprint,
    publishedCount: selected.plan.items.length,
    basisHash: selected.result.basisHash,
    executions: selected.plan.items.map((item) => ({
      publicationId: publicationByExecution.get(item.executionId),
      executionId: item.executionId,
      logicalKey: item.logicalKey,
      snapshotHash: sealByExecution.get(item.executionId),
    })),
  };
  return {
    basis,
    plan: selected.plan,
    initialPlan,
    authorityId: authority.id,
    activationReceiptId: receipt.id,
    authorityVersion: latest.getInt("version"),
    selectionId: latest.id,
  };
};

// Verify an already selected publication inside the caller's read/write transaction.
// Does not return execution permission or treat initial-activation eligibility as
// a prerequisite for reading persisted results.
const readSelection = (db, programId, owner) => {
  owned(db, programId, owner);
  const storage = checkStorage(db, programId, owner);
  if (!storage.authority) return null;
  return verifiedSelection(db, programId, owner, storage);
};
module.exports = {
  preview,
  confirm,
  statements,
  selectionStatements,
  readSelection,
  previewRuntime: (event) => preview(event, true),
  confirmRuntime: (event) => confirm(event, true),
};
