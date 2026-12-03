migrate(
  (app) => {
    const users = app.findCollectionByNameOrId("paideuo_users");
    const workouts = app.findCollectionByNameOrId("paideuo_scheduled_sessions");
    const exercises = app.findCollectionByNameOrId("paideuo_google_health_exercises");
    app.save(
      new Collection({
        name: "paideuo_google_health_exercise_links",
        type: "base",
        fields: [
          {
            type: "relation",
            name: "owner",
            collectionId: users.id,
            required: true,
            maxSelect: 1,
            cascadeDelete: true,
          },
          {
            type: "relation",
            name: "session",
            collectionId: workouts.id,
            required: true,
            maxSelect: 1,
            cascadeDelete: true,
          },
          {
            type: "relation",
            name: "exercise",
            collectionId: exercises.id,
            required: true,
            maxSelect: 1,
            cascadeDelete: true,
          },
          {
            type: "select",
            name: "state",
            required: true,
            maxSelect: 1,
            values: ["automatic", "confirmed", "rejected", "unlinked"],
          },
          { type: "text", name: "revision", required: true, max: 32 },
        ],
        indexes: [
          "CREATE UNIQUE INDEX idx_gh_link_pair ON paideuo_google_health_exercise_links (owner, session, exercise)",
          "CREATE UNIQUE INDEX idx_gh_link_session ON paideuo_google_health_exercise_links (owner, session) WHERE state = 'automatic' OR state = 'confirmed'",
          "CREATE UNIQUE INDEX idx_gh_link_exercise ON paideuo_google_health_exercise_links (owner, exercise) WHERE state = 'automatic' OR state = 'confirmed'",
        ],
      }),
    );
    const recordings = app.findCollectionByNameOrId("paideuo_google_health_recordings");
    recordings.fields.getByName("session").required = false;
    recordings.fields.add(
      new RelationField({
        name: "exercise",
        collectionId: exercises.id,
        maxSelect: 1,
        cascadeDelete: true,
      }),
    );
    recordings.removeIndex("idx_google_health_recording");
    recordings.addIndex("idx_google_health_recording", true, "owner, session", "exercise = ''");
    recordings.addIndex("idx_gh_exercise_recording", true, "owner, exercise", "exercise != ''");
    app.save(recordings);
    const checks = app.findCollectionByNameOrId("paideuo_google_health_workout_checks");
    checks.fields.add(new TextField({ name: "auto_link_revision", max: 32, hidden: true }));
    app.save(checks);
  },
  (app) => {
    const recordings = app.findCollectionByNameOrId("paideuo_google_health_recordings");
    // The earlier schema only supports recordings tied directly to a workout.
    app
      .db()
      .newQuery("DELETE FROM paideuo_google_health_recordings WHERE exercise != ''")
      .execute();
    recordings.removeIndex("idx_gh_exercise_recording");
    recordings.removeIndex("idx_google_health_recording");
    recordings.fields.removeByName("exercise");
    recordings.fields.getByName("session").required = true;
    recordings.addIndex("idx_google_health_recording", true, "owner, session", "");
    app.save(recordings);
    const checks = app.findCollectionByNameOrId("paideuo_google_health_workout_checks");
    checks.fields.removeByName("auto_link_revision");
    app.save(checks);
    app.delete(app.findCollectionByNameOrId("paideuo_google_health_exercise_links"));
  },
);
