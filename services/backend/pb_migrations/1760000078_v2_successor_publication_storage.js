// Allow immutable execution snapshots from successive selected publications.
// Identity is unique within a publication revision, not across publication history.
migrate(
  (app) => {
    const table = "paideuo_v2_published_executions";
    for (const name of [
      "idx_v2_published_reservation",
      "idx_v2_published_logical",
      "idx_v2_published_execution",
    ])
      app
        .db()
        .newQuery("DROP INDEX " + name)
        .execute();
    for (const sql of [
      "CREATE UNIQUE INDEX idx_v2_published_reservation_revision ON " +
        table +
        " (reservation,revision)",
      "CREATE UNIQUE INDEX idx_v2_published_logical_revision ON " +
        table +
        " (program,logical_key,revision)",
      "CREATE UNIQUE INDEX idx_v2_published_execution_revision ON " +
        table +
        " (execution_key,revision)",
    ])
      app.db().newQuery(sql).execute();
  },
  (app) => {
    const table = "paideuo_v2_published_executions";
    const successors = app.findRecordsByFilter(table, "revision > 1", "id", 1, 0);
    if (successors.length)
      throw Error(
        "Successor publications exist; restore a verified stopped backup instead of reversing this migration.",
      );
    for (const name of [
      "idx_v2_published_reservation_revision",
      "idx_v2_published_logical_revision",
      "idx_v2_published_execution_revision",
    ])
      app
        .db()
        .newQuery("DROP INDEX " + name)
        .execute();
    for (const sql of [
      "CREATE UNIQUE INDEX idx_v2_published_reservation ON " + table + " (reservation)",
      "CREATE UNIQUE INDEX idx_v2_published_logical ON " + table + " (program,logical_key)",
      "CREATE UNIQUE INDEX idx_v2_published_execution ON " + table + " (execution_key)",
    ])
      app.db().newQuery(sql).execute();
  },
);
