routerAdd(
  "GET",
  "/api/paideuo/v1/health-connect/workouts/{id}/window",
  (event) => {
    event.response.header().set("Cache-Control", "no-store");
    return event.request.pathValue("id").startsWith("v2-runtime:")
      ? require(__hooks + "/program-model-v2-heart-rate.cjs").windowStatus(event)
      : require(__hooks + "/health-connect-recordings.js").windowStatus(event);
  },
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/v1/health-connect/workouts/{id}/recording",
  (event) => {
    event.response.header().set("Cache-Control", "no-store");
    return event.request.pathValue("id").startsWith("v2-runtime:")
      ? require(__hooks + "/program-model-v2-heart-rate.cjs").upload(event)
      : require(__hooks + "/health-connect-recordings.js").upload(event);
  },
  $apis.requireAuth("paideuo_users"),
);
