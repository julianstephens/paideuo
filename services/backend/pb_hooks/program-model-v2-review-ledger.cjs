/* oxlint-disable import/no-commonjs */
// Immutable, owner-private review/evidence events. Request fingerprints make
// retries exact even after the current publication or measurement changes.
const { serialize } = require("./program-model-v2-domain.cjs");
const { key, integer, ref } = require("./program-model-v2-planning-library.cjs");
const hash = (v) => $security.sha256(serialize(v));
const conflict = (message = "Review history requires reconciliation.") => {
  throw new ApiError(409, message);
};
const bad = (message = "Invalid review request.") => {
  throw new BadRequestError(message);
};
const tables = {
  review: "paideuo_v2_training_period_reviews",
  decision: "paideuo_v2_review_decisions",
  goalAssessment: "paideuo_v2_goal_assessments",
};
const read = (db, owner, kind) => {
  const chains = new Map(),
    operations = new Map();
  for (const row of db.findRecordsByFilter(tables[kind], "owner = {:owner}", "id", 0, 0, {
    owner,
  })) {
    let request, payload;
    try {
      request = JSON.parse(row.getString("request"));
      payload = JSON.parse(row.getString("payload"));
    } catch {
      conflict();
    }
    const record = {
      key: row.getString("entity_key"),
      version: row.getInt("version"),
      operationId: row.getString("operation_id"),
      contentHash: row.getString("content_hash"),
      payload,
    };
    if (
      row.getString("owner") !== owner ||
      !key(record.key) ||
      !integer(record.version, 1, 2147483647) ||
      !key(record.operationId) ||
      operations.has(record.operationId) ||
      request?.operationId !== record.operationId ||
      request?.expectedVersion !== record.version - 1 ||
      request?.key !== record.key ||
      row.getString("request_hash") !== hash(request) ||
      !payload ||
      payload.kind !== kind ||
      record.contentHash !== hash(payload)
    )
      conflict();
    if (!chains.has(record.key)) chains.set(record.key, []);
    chains.get(record.key).push(record);
    operations.set(record.operationId, { record, requestHash: hash(request) });
  }
  for (const chain of chains.values()) {
    chain.sort((a, b) => a.version - b.version);
    if (chain.some((v, i) => v.version !== i + 1)) conflict();
  }
  return { chains, operations };
};
const replay = (ledger, request) => {
  const prior = ledger.operations.get(request.operationId);
  if (!prior) return null;
  if (prior.requestHash !== hash(request)) conflict("Operation identity was reused.");
  return { ...prior.record, replayed: true };
};
const resolve = (ledger, reference) => {
  if (!ref(reference)) bad("An exact reviewed version reference is required.");
  const found = ledger.chains.get(reference.key)?.[reference.version - 1];
  if (!found || found.contentHash !== reference.contentHash)
    bad("An owned reviewed version is required.");
  return found;
};
const head = (ledger, request) => {
  const current = ledger.chains.get(request.key)?.at(-1);
  if ((current?.version ?? 0) !== request.expectedVersion)
    conflict("Review version changed; refresh before editing.");
  return current;
};
const append = (db, owner, kind, ledger, request, data) => {
  head(ledger, request);
  const payload = { kind, ...data };
  if (serialize(payload).length > 1000000 || serialize(request).length > 250000)
    throw new ApiError(413, "Review evidence is too large; review a smaller period.");
  const record = {
    key: request.key,
    version: request.expectedVersion + 1,
    operationId: request.operationId,
    contentHash: hash(payload),
    payload,
  };
  db.save(
    new Record(db.findCollectionByNameOrId(tables[kind]), {
      owner,
      entity_key: record.key,
      version: record.version,
      operation_id: record.operationId,
      content_hash: record.contentHash,
      request_hash: hash(request),
      request,
      payload,
    }),
  );
  return { ...record, replayed: false };
};
const reference = ({ key, version, contentHash }) => ({ key, version, contentHash });
const groups = (ledger, predicate = () => true) =>
  [...ledger.chains.values()]
    .filter((chain) => predicate(chain.at(-1).payload))
    .map((versions) => ({ key: versions[0].key, latest: versions.at(-1), versions }))
    .sort((a, b) => a.key.localeCompare(b.key));
module.exports = { hash, read, replay, resolve, head, append, reference, groups, bad, conflict };
