/**
 * PocketBase file fields are stored in collection rows; the files live under
 * storage/<collection-id>/<record-id>/<stored-filename>.
 * This enumerates ONLY schema-declared file fields, never guesses JSON paths.
 */
const quote = (x) => '"' + x.replaceAll('"', '""') + '"';
const segment = (x) =>
  typeof x === "string" && x.length > 0 && x !== "." && x !== ".." && !/[\\/\0]/.test(x);

const fieldFiles = (raw) => {
  if (raw == null || raw === "") return [];
  let value = raw;
  if (typeof raw === "string" && raw.startsWith("[")) {
    try {
      value = JSON.parse(raw);
    } catch {
      throw Error("Malformed file-field JSON in snapshot.");
    }
  }
  if (typeof value === "string") value = [value];
  if (!Array.isArray(value) || value.some((item) => !segment(item))) {
    throw Error("Malformed or unsafe PocketBase file-field value.");
  }
  return value;
};

export const expectedAttachmentReferences = (db, tables, fieldsOf) => {
  const metadata = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='_collections'")
    .get();
  if (!metadata) {
    return {
      available: false,
      paths: new Set(),
      references: 0,
      unresolvedSchemas: ["_collections_absent"],
    };
  }
  // PocketBase system collections may own files, too; inspect the full namespace.
  const availableTables = new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((row) => row.name),
  );
  const paths = new Set();
  const unresolvedSchemas = [];
  let references = 0;
  for (const collection of db
    .prepare("SELECT id,name,fields FROM _collections ORDER BY id")
    .iterate()) {
    if (!segment(collection.id) || !segment(collection.name)) {
      throw Error("Invalid PocketBase collection storage identity.");
    }
    let fields;
    try {
      fields = JSON.parse(collection.fields || "[]");
    } catch {
      throw Error("Malformed PocketBase collection schema.");
    }
    if (!Array.isArray(fields)) throw Error("Invalid PocketBase field schema.");
    const fileFields = fields.filter((f) => f && f.type === "file");
    if (!fileFields.length) continue;
    if (!availableTables.has(collection.name)) {
      unresolvedSchemas.push("missing_collection_table");
      continue;
    }
    const columns = fieldsOf(db, collection.name);
    if (
      !columns.includes("id") ||
      fileFields.some((f) => !segment(f.name) || !columns.includes(f.name))
    ) {
      unresolvedSchemas.push("missing_file_column");
      continue;
    }
    // File reference scanning only needs the identity and file fields.
    // Avoid reading unrelated 64-bit integers or binary evidence.
    const projection = ["id", ...fileFields.map((f) => f.name)].map(quote).join(",");
    for (const row of db
      .prepare(`SELECT ${projection} FROM ${quote(collection.name)} ORDER BY id`)
      .iterate()) {
      if (!segment(row.id)) throw Error("Unsafe file-owning record ID.");
      for (const field of fileFields) {
        for (const filename of fieldFiles(row[field.name])) {
          references++;
          const path = [collection.id, row.id, filename].join("/");
          if (paths.has(path)) {
            throw Error("Duplicate attachment storage reference.");
          }
          paths.add(path);
        }
      }
    }
  }
  return { available: true, paths, references, unresolvedSchemas };
};
