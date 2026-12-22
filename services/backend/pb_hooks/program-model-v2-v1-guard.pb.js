// Model-level fence covers custom APIs, direct collection writes and backend jobs.
onRecordCreate(
  (event) => {
    require(__hooks + "/program-model-v2-v1-guard.cjs").guard(
      event.app,
      event.record.collection().name,
      event.record,
    );
    event.next();
  },
  "paideuo_programs",
  "paideuo_blocks",
  "paideuo_program_weeks",
  "paideuo_session_slots",
  "paideuo_session_prescriptions",
  "paideuo_training_components",
  "paideuo_program_schedules",
  "paideuo_schedule_revision_receipts",
  "paideuo_scheduled_sessions",
  "paideuo_session_completions",
  "paideuo_workout_component_results",
  "paideuo_heart_rate_recordings",
  "paideuo_heart_rate_component_ranges",
  "paideuo_google_health_workout_checks",
  "paideuo_google_health_recordings",
  "paideuo_google_health_exercise_links",
  "paideuo_health_connect_recordings",
  "paideuo_program_duplications",
);
onRecordUpdate(
  (event) => {
    require(__hooks + "/program-model-v2-v1-guard.cjs").guard(
      event.app,
      event.record.collection().name,
      event.record,
      event.app.findRecordById(event.record.collection().name, event.record.id),
    );
    event.next();
  },
  "paideuo_programs",
  "paideuo_blocks",
  "paideuo_program_weeks",
  "paideuo_session_slots",
  "paideuo_session_prescriptions",
  "paideuo_training_components",
  "paideuo_program_schedules",
  "paideuo_schedule_revision_receipts",
  "paideuo_scheduled_sessions",
  "paideuo_session_completions",
  "paideuo_workout_component_results",
  "paideuo_heart_rate_recordings",
  "paideuo_heart_rate_component_ranges",
  "paideuo_google_health_workout_checks",
  "paideuo_google_health_recordings",
  "paideuo_google_health_exercise_links",
  "paideuo_health_connect_recordings",
  "paideuo_program_duplications",
);
onRecordDelete(
  (event) => {
    require(__hooks + "/program-model-v2-v1-guard.cjs").guard(
      event.app,
      event.record.collection().name,
      event.record,
    );
    event.next();
  },
  "paideuo_programs",
  "paideuo_blocks",
  "paideuo_program_weeks",
  "paideuo_session_slots",
  "paideuo_session_prescriptions",
  "paideuo_training_components",
  "paideuo_program_schedules",
  "paideuo_schedule_revision_receipts",
  "paideuo_scheduled_sessions",
  "paideuo_session_completions",
  "paideuo_workout_component_results",
  "paideuo_heart_rate_recordings",
  "paideuo_heart_rate_component_ranges",
  "paideuo_google_health_workout_checks",
  "paideuo_google_health_recordings",
  "paideuo_google_health_exercise_links",
  "paideuo_health_connect_recordings",
  "paideuo_program_duplications",
);

// Only the offline cutover command may insert authority. Restore the backup to undo it.
onRecordCreate(() => {
  throw new ApiError(403, "Cutover authority is offline-only.");
}, "paideuo_v2_cutover_authority");
onRecordUpdate(() => {
  throw new ApiError(403, "Cutover authority is offline-only.");
}, "paideuo_v2_cutover_authority");
onRecordDelete(() => {
  throw new ApiError(403, "Cutover authority is offline-only.");
}, "paideuo_v2_cutover_authority");
