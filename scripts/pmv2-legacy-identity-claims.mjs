import { DatabaseSync } from "node:sqlite";
import { relationIds } from "./pmv2-evidence-relations.mjs";

const assert = (ok, message) => {
  if (!ok) throw Error(message);
};
const quote = (name) => '"' + name.replaceAll('"', '""') + '"';
const sortLinks = (a, b) =>
  a.table.localeCompare(b.table) ||
  a.field.localeCompare(b.field) ||
  a.recordId.localeCompare(b.recordId);

// Only declared V1 relations directly targeting the original scheduled session.
// Results stay in their original collections: this is an identity/reference
// index, not conversion into new execution result or completion records.
export const buildLegacyIdentityClaims = (path, payload) => {
  const { owner, occurrences } = payload;
  const claims = new Map();
  for (const { mapping } of occurrences) {
    const id = mapping.sourceId;
    assert(
      /^[A-Za-z0-9]{15}$/.test(id) && id === mapping.executionId && !claims.has(id),
      "Invalid or duplicate legacy identity.",
    );
    assert(
      ["planned", "completed", "skipped"].includes(mapping.state) &&
        typeof mapping.deleted === "boolean",
      "Invalid legacy identity state.",
    );
    claims.set(id, {
      id,
      sourceHash: mapping.sourceHash,
      disposition: mapping.deleted ? "deleted" : mapping.state,
      plannedLocalDate: mapping.plannedLocalDate,
      links: [],
    });
  }
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const declarations = db.prepare("SELECT id,name,fields FROM _collections ORDER BY name").all();
    const target = declarations.find((r) => r.name === "paideuo_scheduled_sessions");
    assert(target, "Missing legacy scheduled session declaration.");
    for (const declaration of declarations) {
      if (!declaration.name.startsWith("paideuo_") || declaration.name.startsWith("paideuo_v2_"))
        continue;
      const fields = JSON.parse(declaration.fields);
      assert(Array.isArray(fields), "Invalid legacy collection declaration.");
      const refs = fields.filter((f) => f.type === "relation" && f.collectionId === target.id);
      if (!refs.length) continue;
      const columns = db
        .prepare("PRAGMA table_info(" + quote(declaration.name) + ")")
        .all()
        .map((c) => c.name);
      assert(columns.includes("id"), "Missing legacy evidence identity.");
      for (const field of refs) {
        assert(columns.includes(field.name), "Missing declared legacy evidence relation.");
        const ownerExpr = columns.includes("owner") ? ",owner" : "";
        const records = db.prepare(
          "SELECT id," +
            quote(field.name) +
            " AS reference" +
            ownerExpr +
            " FROM " +
            quote(declaration.name) +
            " ORDER BY id",
        );
        for (const row of records.iterate()) {
          for (const id of relationIds(row.reference, field)) {
            if (!claims.has(id)) continue;
            assert(!ownerExpr || row.owner === owner, "Cross-owner legacy evidence reference.");
            claims
              .get(id)
              .links.push({ table: declaration.name, field: field.name, recordId: row.id });
          }
        }
      }
    }
    return [...claims.values()]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((c) => ({ ...c, links: c.links.sort(sortLinks) }));
  } finally {
    db.close();
  }
};
