import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import domain from "../services/backend/pb_hooks/program-model-v2-domain.cjs";
import { buildLegacyIdentityClaims } from "./pmv2-legacy-identity-claims.mjs";
import { encodeEvidenceRow } from "./pmv2-evidence-parity.mjs";

const hash = (value) => createHash("sha256").update(domain.serialize(value)).digest("hex");
const assert = (ok, message) => {
  if (!ok) throw Error(message);
};
const quote = (name) => '"' + name.replaceAll('"', '""') + '"';

// Resolve only schema-declared links to this program's original sessions.
// Original rows remain authoritative; never convert them to attempt results.
// The optional values are for local, private inspection, never CLI stdout.
export const readHistoryEvidence = (path, payload, { includeRows = false } = {}) => {
  const actual = buildLegacyIdentityClaims(path, payload);
  assert(
    domain.serialize(actual) === domain.serialize(payload.identityClaims),
    "Historical evidence links changed.",
  );
  const claims = new Map(actual.map((c) => [c.id, c]));
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const statements = new Map();
    return payload.publicationPlan.rows
      .filter((r) => r.disposition !== "matched_planned_workout")
      .map((r) => {
        const claim = claims.get(r.identity);
        assert(claim, "Missing historical claim.");
        return {
          id: r.identity,
          links: claim.links.map((link) => {
            let stmt = statements.get(link.table);
            if (!stmt) {
              stmt = db.prepare("SELECT * FROM " + quote(link.table) + " WHERE id=?");
              stmt.setReadBigInts(true);
              statements.set(link.table, stmt);
            }
            const row = stmt.get(link.recordId);
            assert(row && row.id === link.recordId, "Missing historical evidence row.");
            const values = encodeEvidenceRow(row);
            return { ...link, rowHash: hash(values), ...(includeRows ? { values } : {}) };
          }),
        };
      })
      .sort((a, b) => a.id.localeCompare(b.id));
  } finally {
    db.close();
  }
};
