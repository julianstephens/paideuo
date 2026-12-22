/* oxlint-disable import/no-commonjs */
// Offline read model. A history row refers to a claim, not a reservation or
// attempt. Results remain in their original immutable rehearsal evidence.
const { serialize } = require("./program-model-v2-domain.cjs");
const assert = (ok, message) => {
  if (!ok) throw Error(message);
};
const eq = (a, b) => serialize(a) === serialize(b);
const states = {
  preserve_completed: "completed",
  preserve_rest: "planned",
  suppress_skipped: "skipped",
  suppress_deleted: "deleted",
};

const historyRecords = (payload, sealed, hash) => {
  const {
    programId,
    owner,
    ledgerHash,
    historyPublicationHash,
    historyEvidence,
    identityClaims,
    publicationPlan,
    occurrences,
  } = payload;
  assert(
    /^[a-f0-9]{64}$/.test(historyPublicationHash) &&
      historyPublicationHash === sealed.report.migrationPublicationHash,
    "Migration publication hash mismatch.",
  );
  const published = new Set(sealed.publications.map((r) => r.reservation));
  const claims = new Map(identityClaims.map((c) => [c.id, c]));
  const archives = new Map(occurrences.map((o) => [o.mapping.sourceId, o]));
  const evidence = new Map(historyEvidence.map((e) => [e.id, e.links]));
  const records = [];
  for (const row of publicationPlan.rows) {
    const id = row.identity;
    if (row.disposition === "matched_planned_workout") {
      assert(published.has(id) && !evidence.has(id), "Unexpected history for published workout.");
      continue;
    }
    const c = claims.get(id),
      o = archives.get(id),
      links = evidence.get(id);
    assert(
      !published.has(id) &&
        c &&
        o &&
        states[row.disposition] === c.disposition &&
        Array.isArray(links) &&
        eq(
          links.map(({ table, field, recordId }) => ({ table, field, recordId })),
          c.links,
        ) &&
        links.every((l) => /^[a-f0-9]{64}$/.test(l.rowHash)),
      "Historical claim or evidence mismatch.",
    );
    const snapshot = JSON.parse(o.source.row.prescription_snapshot);
    assert(
      row.archivedSnapshotHash === hash(snapshot) &&
        eq(
          row.legacyComponentKeys,
          snapshot.components.map((x) => x.key),
        ),
      "Historical prescription identity mismatch.",
    );
    const body = {
      schemaVersion: 1,
      kind: "pmv2_legacy_history",
      executionId: id,
      disposition: row.disposition,
      legacyState: c.disposition,
      sourceHash: c.sourceHash,
      originalLocalDate: row.originalLocalDate,
      plannedLocalDate: row.plannedLocalDate,
      archivedSnapshotHash: row.archivedSnapshotHash,
      componentKeys: row.legacyComponentKeys,
      evidenceLinks: links,
      evidenceScope: "declared_direct_session_relations",
      executionEnabled: false,
      completionEnabled: false,
      offlineSyncAuthority: "unverified",
    };
    records.push({
      id,
      owner,
      program: programId,
      claim: id,
      ledger_hash: ledgerHash,
      publication_hash: historyPublicationHash,
      payload_hash: hash(body),
      payload: body,
    });
  }
  assert(
    records.length === evidence.size &&
      historyEvidence.length === evidence.size &&
      records.length + published.size === claims.size &&
      new Set(records.map((r) => r.id)).size === records.length,
    "Incomplete historical identity partition.",
  );
  records.sort((a, b) => a.id.localeCompare(b.id));
  const dispositions = {};
  for (const r of records)
    dispositions[r.payload.disposition] = (dispositions[r.payload.disposition] ?? 0) + 1;
  return {
    records,
    report: {
      legacyHistoryCount: records.length,
      legacyHistoryDispositions: dispositions,
      legacyHistoryEvidenceLinkCount: records.reduce(
        (n, r) => n + r.payload.evidenceLinks.length,
        0,
      ),
      legacyHistoryHash: hash({ publicationHash: historyPublicationHash, records }),
    },
  };
};
module.exports = { historyRecords };
