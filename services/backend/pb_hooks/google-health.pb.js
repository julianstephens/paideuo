routerAdd(
  "GET",
  "/api/paideuo/v1/google-health",
  (event) => require(__hooks + "/google-health.js").status(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/v1/google-health/start",
  (event) => require(__hooks + "/google-health.js").start(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/v1/google-health/complete",
  (event) => require(__hooks + "/google-health.js").complete(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/v1/google-health/workouts/{id}/check",
  (event) => require(__hooks + "/google-health-workout-check.js").status(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/v1/google-health/workouts/{id}/check",
  (event) => require(__hooks + "/google-health-workout-check.js").check(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/v1/google-health/workouts/{id}/recording",
  (event) => require(__hooks + "/google-health-workout-check.js").getRecording(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "DELETE",
  "/api/paideuo/v1/google-health/workouts/{id}/recording",
  (event) => require(__hooks + "/google-health-workout-check.js").deleteRecording(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "PATCH",
  "/api/paideuo/v1/google-health/auto-sync",
  (event) => require(__hooks + "/google-health-auto-sync.js").updatePreferences(event),
  $apis.requireAuth("paideuo_users"),
);

cronAdd("paideuo-google-health-auto-sync", "* * * * *", () => {
  require(__hooks + "/google-health-auto-sync.js").runDue($app);
});

routerAdd(
  "POST",
  "/api/paideuo/v1/google-health/exercises/sync",
  (event) => require(__hooks + "/google-health-exercises.js").sync(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/v1/google-health/workouts/{id}/exercise-link",
  (event) => require(__hooks + "/google-health-matching.js").review(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/v1/google-health/workouts/{id}/exercise-link",
  (event) => require(__hooks + "/google-health-matching.js").change(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/v1/google-health/workouts/{id}/component-ranges",
  (event) => require(__hooks + "/heart-rate-component-ranges.js").get(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "PATCH",
  "/api/paideuo/v1/google-health/workouts/{id}/component-ranges",
  (event) => require(__hooks + "/heart-rate-component-ranges.js").change(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/v1/google-health/disconnect",
  (event) => require(__hooks + "/google-health.js").disconnect(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "PATCH",
  "/api/paideuo/v1/google-health/recovery/settings",
  (event) => require(__hooks + "/google-health-recovery-settings.js").update(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/v1/google-health/recovery/sync",
  (event) => require(__hooks + "/google-health-recovery.js").syncNow(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/v1/google-health/recovery",
  (event) => require(__hooks + "/google-health-recovery.js").list(event),
  $apis.requireAuth("paideuo_users"),
);

cronAdd("paideuo-google-health-recovery", "* * * * *", () => {
  require(__hooks + "/google-health-recovery.js").runDue($app);
});

cronAdd("paideuo-google-health-weight-export", "* * * * *", () => {
  require(__hooks + "/google-health-weight-export.js").runDue($app);
});
