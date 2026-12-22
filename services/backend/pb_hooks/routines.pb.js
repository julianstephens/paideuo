const handleRoutines = (event) => require(__hooks + "/routines.js")(event);

for (const method of ["GET", "POST"]) {
  routerAdd(method, "/api/paideuo/routines", handleRoutines, $apis.requireAuth("paideuo_users"));
}

for (const method of ["GET", "PATCH", "DELETE"]) {
  routerAdd(
    method,
    "/api/paideuo/routines/{id}",
    handleRoutines,
    $apis.requireAuth("paideuo_users"),
  );
}

routerAdd(
  "GET",
  "/api/paideuo/routines/{id}/native-components",
  (event) => require(__hooks + "/routines.js")(event, true),
  $apis.requireAuth("paideuo_users"),
);
