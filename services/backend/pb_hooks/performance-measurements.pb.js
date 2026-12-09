const pm = () => require(__hooks + "/performance-measurements.js");

const base = "/api/paideuo/v1/performance-measurements";
const auth = $apis.requireAuth("paideuo_users");

// ── definitions ───────────────────────────────────────────────────────────────

routerAdd("GET", base + "/definitions", (event) => pm().listDefinitions(event), auth);
routerAdd("GET", base + "/definitions/{id}", (event) => pm().getDefinition(event), auth);
routerAdd(
  "GET",
  base + "/definitions/{id}/versions",
  (event) => pm().listDefinitionVersions(event),
  auth,
);

routerAdd("POST", base + "/definitions", (event) => pm().createDefinition(event), auth);
routerAdd("PATCH", base + "/definitions/{id}", (event) => pm().patchDefinition(event), auth);

routerAdd(
  "POST",
  base + "/definitions/{id}/publish",
  (event) => pm().publishDefinition(event),
  auth,
);
routerAdd(
  "POST",
  base + "/definitions/{id}/archive",
  (event) => pm().archiveDefinition(event),
  auth,
);
routerAdd(
  "POST",
  base + "/definitions/{id}/new-version",
  (event) => pm().newVersionDefinition(event),
  auth,
);
routerAdd(
  "POST",
  base + "/definitions/{id}/clone",
  (event) => pm().cloneDefinition(event),
  auth,
);

// ── records ───────────────────────────────────────────────────────────────────

routerAdd("GET", base + "/records", (event) => pm().listRecords(event), auth);
routerAdd("GET", base + "/records/latest", (event) => pm().getLatestRecord(event), auth);
routerAdd("POST", base + "/records", (event) => pm().createRecord(event), auth);
routerAdd("PATCH", base + "/records/{id}", (event) => pm().patchRecord(event), auth);
routerAdd("DELETE", base + "/records/{id}", (event) => pm().deleteRecord(event), auth);
