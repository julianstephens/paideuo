routerAdd(
  "GET",
  "/api/paideuo/measurement-definitions",
  (event) => require(__hooks + "/performance-measurements.js").catalog(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "GET",
  "/api/paideuo/measurements",
  (event) => require(__hooks + "/performance-measurements.js").history(event),
  $apis.requireAuth("paideuo_users"),
);

routerAdd(
  "POST",
  "/api/paideuo/measurements",
  (event) => require(__hooks + "/performance-measurements.js").submit(event),
  $apis.requireAuth("paideuo_users"),
);

onRecordCreate((event) => {
  require(__hooks + "/performance-measurements.js").validateDefinition(event.record);
  event.next();
}, "paideuo_measurement_definitions");

onRecordUpdate(() => {
  throw new BadRequestError("Create a new measurement definition version instead.");
}, "paideuo_measurement_definitions");

onRecordDelete(() => {
  throw new BadRequestError("Measurement definition versions are retained for history.");
}, "paideuo_measurement_definitions");
