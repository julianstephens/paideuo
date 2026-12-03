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
