// #127: additive authoritative scheduling anchor for a V2 program.
// A historical/unanchored draft is never automatically backfilled from
// request-provided dates. Anchors can only be edited through a later
// audited structural revision, not direct PocketBase collection writes.
migrate(
  (app) => {
    const users = app.findCollectionByNameOrId("paideuo_users");
    const programs = app.findCollectionByNameOrId("paideuo_programs");
    const collection = new Collection({
      type: "base",
      name: "paideuo_v2_schedule_anchors",
      fields: [
        { type: "relation", name: "owner", collectionId: users.id, required: true, maxSelect: 1 },
        {
          type: "relation",
          name: "program",
          collectionId: programs.id,
          required: true,
          maxSelect: 1,
        },
        { type: "text", name: "start_local_date", required: true, max: 10 },
        { type: "text", name: "end_local_date", required: true, max: 10 },
        { type: "text", name: "timezone", required: true, max: 100 },
        { type: "number", name: "revision", min: 1, onlyInt: true, required: true },
        { type: "text", name: "operation_id", required: true, max: 120 },
        { type: "text", name: "request_hash", required: true, max: 64 },
        { type: "autodate", name: "created", onCreate: true },
        { type: "autodate", name: "updated", onCreate: true, onUpdate: true },
      ],
      indexes: [
        "CREATE UNIQUE INDEX idx_v2_schedule_anchors_program ON paideuo_v2_schedule_anchors (program)",
        "CREATE UNIQUE INDEX idx_v2_schedule_anchors_owner_operation ON paideuo_v2_schedule_anchors (owner, operation_id)",
      ],
      listRule: '@request.auth.id != "" && owner = @request.auth.id',
      viewRule: '@request.auth.id != "" && owner = @request.auth.id',
      createRule: null,
      updateRule: null,
      deleteRule: null,
    });
    app.save(collection);
  },
  (app) => {
    app.delete(app.findCollectionByNameOrId("paideuo_v2_schedule_anchors"));
  },
);
