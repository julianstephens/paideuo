const base = "/api/paideuo/v1/performance-measurements";
const auth = $apis.requireAuth("paideuo_users");

// ── definitions ───────────────────────────────────────────────────────────────

routerAdd(
  "GET",
  base + "/definitions",
  (event) => require(__hooks + "/performance-measurements.js").listDefinitions(event),
  auth,
);
routerAdd(
  "GET",
  base + "/definitions/{id}",
  (event) => require(__hooks + "/performance-measurements.js").getDefinition(event),
  auth,
);
routerAdd(
  "GET",
  base + "/definitions/{id}/versions",
  (event) => require(__hooks + "/performance-measurements.js").listDefinitionVersions(event),
  auth,
);

routerAdd(
  "POST",
  base + "/definitions",
  (event) => require(__hooks + "/performance-measurements.js").createDefinition(event),
  auth,
);
routerAdd(
  "PATCH",
  base + "/definitions/{id}",
  (event) => require(__hooks + "/performance-measurements.js").patchDefinition(event),
  auth,
);

routerAdd(
  "POST",
  base + "/definitions/{id}/publish",
  (event) => require(__hooks + "/performance-measurements.js").publishDefinition(event),
  auth,
);
routerAdd(
  "POST",
  base + "/definitions/{id}/archive",
  (event) => require(__hooks + "/performance-measurements.js").archiveDefinition(event),
  auth,
);
routerAdd(
  "POST",
  base + "/definitions/{id}/new-version",
  (event) => require(__hooks + "/performance-measurements.js").newVersionDefinition(event),
  auth,
);
routerAdd(
  "POST",
  base + "/definitions/{id}/clone",
  (event) => require(__hooks + "/performance-measurements.js").cloneDefinition(event),
  auth,
);

// ── records ───────────────────────────────────────────────────────────────────

routerAdd(
  "GET",
  base + "/records",
  (event) => require(__hooks + "/performance-measurements.js").listRecords(event),
  auth,
);
routerAdd(
  "GET",
  base + "/records/latest",
  (event) => require(__hooks + "/performance-measurements.js").getLatestRecord(event),
  auth,
);
routerAdd(
  "POST",
  base + "/records",
  (event) => require(__hooks + "/performance-measurements.js").createRecord(event),
  auth,
);
routerAdd(
  "PATCH",
  base + "/records/{id}",
  (event) => require(__hooks + "/performance-measurements.js").patchRecord(event),
  auth,
);
routerAdd(
  "DELETE",
  base + "/records/{id}",
  (event) => require(__hooks + "/performance-measurements.js").deleteRecord(event),
  auth,
);
