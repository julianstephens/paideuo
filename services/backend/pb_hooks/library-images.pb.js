const libraryImages = (event) => {
  const media = require(__hooks + "/library-images.cjs");
  const owner = event.auth.id;
  const kind = event.request.pathValue("kind");
  const id = event.request.pathValue("id");
  const revision = event.request.url.query().get("expectedRevision");
  event.response.header().set("Cache-Control", "private, no-store");
  if (event.request.method === "GET" && !kind) return event.json(200, media.list(event.app, owner));
  if (event.request.method === "GET" && !event.request.pathValue("revision"))
    return event.json(200, media.get(event.app, owner, kind, id));
  if (event.request.method === "GET") {
    const image = media.content(
      event.app,
      owner,
      kind,
      id,
      event.request.pathValue("revision"),
      event.request.pathValue("variant"),
    );
    event.response.header().set("X-Content-Type-Options", "nosniff");
    return event.blob(200, image.contentType, image.bytes);
  }
  if (event.request.method === "DELETE")
    return event.json(200, media.remove(event.app, owner, kind, id, revision));
  if (event.request.method === "PUT") {
    const format = require(__hooks + "/library-image-format.cjs");
    let bytes;
    try {
      bytes = toBytes(event.request.body, format.MAX_UPLOAD + 1);
    } catch {
      throw new BadRequestError("Image upload exceeds the size limit or could not be read.");
    }
    if (bytes.length > format.MAX_UPLOAD) throw new ApiError(413, "Image upload exceeds 5 MiB.");
    return event.json(200, media.set(event.app, owner, kind, id, revision, bytes));
  }
  throw new NotFoundError();
};
routerAdd("GET", "/api/paideuo/library-images", libraryImages, $apis.requireAuth("paideuo_users"));
for (const method of ["GET", "DELETE"])
  routerAdd(
    method,
    "/api/paideuo/library-images/{kind}/{id}",
    libraryImages,
    $apis.requireAuth("paideuo_users"),
  );
routerAdd(
  "PUT",
  "/api/paideuo/library-images/{kind}/{id}",
  libraryImages,
  $apis.requireAuth("paideuo_users"),
  $apis.bodyLimit(5 * 1024 * 1024 + 1),
);
routerAdd(
  "GET",
  "/api/paideuo/library-images/{kind}/{id}/{revision}/{variant}",
  libraryImages,
  $apis.requireAuth("paideuo_users"),
);
cronAdd("library-image-cleanup", "13 * * * *", () => {
  require(__hooks + "/library-images.cjs").cleanup($app);
});
