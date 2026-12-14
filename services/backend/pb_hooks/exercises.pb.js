const handleExercises = (event) => {
  const library = require(__hooks + "/exercise-library.js");
  const owner = event.auth.id;
  const method = event.request.method;
  const id = event.request.pathValue("id");
  event.response.header().set("Cache-Control", "no-store");
  if (method === "GET" && !id) return event.json(200, library.list(event.app, owner));
  if (method === "GET" && id)
    return event.json(200, library.present(library.ownedExercise(event.app, owner, id)));
  if (method === "POST" && !id)
    return event.json(201, library.save(event.app, owner, event.requestInfo().body));
  if (method === "PATCH" && id) {
    const current = library.present(library.ownedExercise(event.app, owner, id));
    return event.json(
      200,
      library.save(event.app, owner, { ...current, ...event.requestInfo().body }, id),
    );
  }
  if (method === "DELETE" && id) {
    // Preserve referential history by refusing destructive deletion of an exercise definition.
    throw new BadRequestError(
      "Exercise identities cannot be deleted while history may reference them.",
    );
  }
  throw new NotFoundError();
};

for (const method of ["GET", "POST"]) {
  routerAdd(method, "/api/paideuo/exercises", handleExercises, $apis.requireAuth("paideuo_users"));
}
for (const method of ["GET", "PATCH"]) {
  routerAdd(
    method,
    "/api/paideuo/exercises/{id}",
    handleExercises,
    $apis.requireAuth("paideuo_users"),
  );
}
routerAdd(
  "GET",
  "/api/paideuo/exercises/{id}/history",
  (event) => {
    event.response.header().set("Cache-Control", "no-store");
    const library = require(__hooks + "/exercise-library.js");
    const before = event.request.url.query().get("before") || "9999-12-31";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(before)) throw new BadRequestError("Invalid date.");
    const limitText = event.request.url.query().get("limit");
    const limit = !limitText ? null : Number(limitText);
    if (limit !== null && (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000)) {
      throw new BadRequestError("Choose a history page limit from 1 to 1000.");
    }
    return event.json(
      200,
      library.exerciseHistory(
        event.app,
        event.auth.id,
        event.request.pathValue("id"),
        before,
        limit,
        {
          start: event.request.url.query().get("start") || undefined,
          program: event.request.url.query().get("program") || undefined,
          block: event.request.url.query().get("block") || undefined,
        },
      ),
    );
  },
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "GET",
  "/api/paideuo/exercises/conversion/preview",
  (event) => {
    event.response.header().set("Cache-Control", "no-store");
    return event.json(
      200,
      require(__hooks + "/exercise-library.js").preview(event.app, event.auth.id),
    );
  },
  $apis.requireAuth("paideuo_users"),
);
routerAdd(
  "POST",
  "/api/paideuo/exercises/conversion",
  (event) => {
    event.response.header().set("Cache-Control", "no-store");
    return event.json(
      200,
      require(__hooks + "/exercise-library.js").convert(
        event.app,
        event.auth.id,
        event.requestInfo().body,
      ),
    );
  },
  $apis.requireAuth("paideuo_users"),
);
