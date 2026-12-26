/* oxlint-disable import/no-commonjs */
const storage = require("./library-image-storage.cjs");
const table = "paideuo_library_images";
const targets = Object.freeze({
  exercise: "paideuo_exercises",
  routine: "paideuo_routines",
  template: "paideuo_session_templates",
  session: "paideuo_v2_session_prescriptions",
});
const kinds = Object.keys(targets);
const validKey = (v) => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(v);
const validRevision = (v) => typeof v === "string" && /^[a-z0-9]{15}$/.test(v);
const bad = (message) => {
  throw new BadRequestError(message);
};
const validate = (kind, id) => {
  if (!kinds.includes(kind) || !validKey(id) || (kind !== "session" && !validRevision(id)))
    bad("Invalid library item identity.");
};
const expected = (value) => {
  if (value !== "none" && !validRevision(value))
    bad("Supply expectedRevision (none or current image revision).");
};
const owns = (db, owner, kind, id) =>
  db.findRecordsByFilter(
    targets[kind],
    (kind === "session" ? "entity_key" : "id") + " = {:id} && owner = {:owner}",
    "id",
    1,
    0,
    { id, owner },
  ).length > 0;
const requireOwned = (db, owner, kind, id) => {
  validate(kind, id);
  if (!owns(db, owner, kind, id)) throw new NotFoundError("Library item not found.");
};
const active = (db, owner, kind, id) =>
  db.findRecordsByFilter(
    table,
    "owner = {:owner} && item_kind = {:kind} && item_id = {:id} && state = 'active'",
    "id",
    1,
    0,
    { owner, kind, id },
  )[0] || null;
const assertExpected = (current, revision) => {
  expected(revision);
  if ((current?.id || "none") !== revision)
    throw new ApiError(409, "Library image changed. Refresh before replacing or removing it.");
};
const present = (kind, id, current) => {
  if (!current) return { itemKind: kind, itemId: id, image: null };
  const variants = JSON.parse(current.getString("variants"));
  const base =
    "/api/paideuo/library-images/" + kind + "/" + encodeURIComponent(id) + "/" + current.id + "/";
  const image = { revision: current.id };
  for (const variant of ["display", "thumbnail"])
    image[variant] = { ...variants[variant], url: base + variant };
  return { itemKind: kind, itemId: id, image };
};
const get = (db, owner, kind, id) => {
  requireOwned(db, owner, kind, id);
  return present(kind, id, active(db, owner, kind, id));
};
// Only active metadata; never fetch object content for a list or a training operation.
const list = (db, owner) => {
  const items = db.findRecordsByFilter(
    table,
    "owner = {:owner} && state = 'active'",
    "item_kind,item_id",
    0,
    0,
    { owner },
  );
  return {
    items: items
      .filter((r) => owns(db, owner, r.getString("item_kind"), r.getString("item_id")))
      .map((r) => present(r.getString("item_kind"), r.getString("item_id"), r)),
  };
};
const changeState = (db, row, state) => {
  row.set("state", state);
  db.save(row);
};
const set = (db, owner, kind, id, revision, bytes, objects = storage) => {
  requireOwned(db, owner, kind, id);
  assertExpected(active(db, owner, kind, id), revision);
  const images = objects.render(bytes);
  // Fail deterministic configuration errors before reserving a cleanup receipt.
  objects.checkConfiguration();
  const variants = { display: images.display.metadata, thumbnail: images.thumbnail.metadata };
  let pendingId;
  // Reserve a durable cleanup receipt before starting any object writes.
  db.runInTransaction((tx) => {
    requireOwned(tx, owner, kind, id);
    assertExpected(active(tx, owner, kind, id), revision);
    const pending = new Record(tx.findCollectionByNameOrId(table));
    for (const [k, v] of Object.entries({
      owner,
      item_kind: kind,
      item_id: id,
      state: "pending",
      variants,
    }))
      pending.set(k, v);
    tx.save(pending);
    pendingId = pending.id;
  });
  try {
    objects.put(owner, pendingId, images);
    let result;
    db.runInTransaction((tx) => {
      requireOwned(tx, owner, kind, id);
      const current = active(tx, owner, kind, id);
      assertExpected(current, revision);
      const pending = tx.findRecordById(table, pendingId);
      if (pending.getString("state") !== "pending")
        throw new ApiError(409, "Image upload expired; retry.");
      if (current) changeState(tx, current, "retired");
      changeState(tx, pending, "active");
      result = present(kind, id, pending);
    });
    return result;
  } catch (error) {
    // A failed write, concurrent replacement, or crash leaves the previous image intact.
    // Cleanup can reclaim the pending entry even if this transaction also fails.
    try {
      db.runInTransaction((tx) => {
        const pending = tx.findRecordById(table, pendingId);
        if (pending.getString("state") === "pending") changeState(tx, pending, "retired");
      });
    } catch {}
    throw error;
  }
};
const remove = (db, owner, kind, id, revision) => {
  db.runInTransaction((tx) => {
    requireOwned(tx, owner, kind, id);
    const current = active(tx, owner, kind, id);
    assertExpected(current, revision);
    if (current) changeState(tx, current, "retired");
  });
  return present(kind, id, null);
};
const content = (db, owner, kind, id, revision, variant, objects = storage) => {
  requireOwned(db, owner, kind, id);
  const current = active(db, owner, kind, id);
  if (!current || current.id !== revision || !["display", "thumbnail"].includes(variant))
    throw new NotFoundError("Library image not found.");
  const metadata = present(kind, id, current).image[variant];
  const bytes = objects.get(owner, revision, variant, metadata.byteSize);
  return { bytes, contentType: metadata.contentType };
};
// Grace period for in-flight writes and reads. Active rows are never removed from
// storage. Failed deletes are retried; stable session identities outlive versions.
const cleanup = (db, objects = storage, now = Date.now()) => {
  const cutoff = new Date(now - 24 * 60 * 60 * 1000).toISOString().replace("T", " ");
  const stale = (state) =>
    db.findRecordsByFilter(table, "state = {:state} && updated < {:cutoff}", "updated,id", 100, 0, {
      state,
      cutoff,
    });
  for (const row of stale("pending")) {
    db.runInTransaction((tx) => {
      const fresh = tx.findRecordById(table, row.id);
      if (fresh.getString("state") === "pending" && fresh.getString("updated") < cutoff)
        changeState(tx, fresh, "retired");
    });
  }
  // Scan in pages by stable id so old active rows cannot starve orphan detection.
  let cursor = "";
  for (;;) {
    const page = db.findRecordsByFilter(table, "state = 'active' && id > {:cursor}", "id", 100, 0, {
      cursor,
    });
    if (!page.length) break;
    for (const row of page) {
      db.runInTransaction((tx) => {
        const fresh = tx.findRecordById(table, row.id);
        if (
          fresh.getString("state") === "active" &&
          (!tx.findRecordsByFilter("paideuo_users", "id = {:id}", "id", 1, 0, {
            id: fresh.getString("owner"),
          }).length ||
            !owns(
              tx,
              fresh.getString("owner"),
              fresh.getString("item_kind"),
              fresh.getString("item_id"),
            ))
        )
          changeState(tx, fresh, "retired");
      });
    }
    cursor = page[page.length - 1].id;
  }
  for (const row of stale("retired")) {
    try {
      objects.remove(row.getString("owner"), row.id);
      db.delete(row);
    } catch {
      // Advance retry order to avoid permanently blocking newer receipts.
      try {
        db.save(row);
      } catch {}
    }
  }
};
module.exports = { kinds, get, list, set, remove, content, cleanup };
