routerAdd(
  "GET",
  "/api/paideuo/v1/health-connect/workouts/{id}/window",
  (event) => require(__hooks + "/health-connect-recordings.js").windowStatus(event),
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/v1/health-connect/workouts/{id}/recording",
  (event) => require(__hooks + "/health-connect-recordings.js").upload(event),
  $apis.requireAuth("paideuo_users"),
);
