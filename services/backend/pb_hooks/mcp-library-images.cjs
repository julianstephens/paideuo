/* oxlint-disable import/no-commonjs */
const kind = { type: "string", enum: ["exercise", "routine", "template", "session"] };
const itemId = { type: "string", minLength: 1, maxLength: 120 };
const expectedRevision = { type: "string", pattern: "^(none|[a-z0-9]{15})$" };
const target = { itemKind: kind, itemId };
const tool = (name, description, properties, readOnly, destructiveHint = false) => ({
  name,
  description,
  annotations: { readOnlyHint: readOnly, destructiveHint, openWorldHint: false },
  inputSchema: {
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  },
});
const tools = [
  tool("list_library_images", "List the owner's optional library cover image metadata.", {}, true),
  tool(
    "get_library_image",
    "Get cover metadata for an owned library item. Session ids are stable session keys, not version ids.",
    target,
    true,
  ),
  tool(
    "set_library_image",
    "Set or replace one static cover image. Supply standard base64 JPEG, PNG or WebP (5 MiB maximum) and expectedRevision (none or current revision).",
    {
      ...target,
      expectedRevision,
      imageBase64: { type: "string", maxLength: 6990508 },
    },
    false,
    true,
  ),
  tool(
    "remove_library_image",
    "Remove the optional cover without changing the library item or its history.",
    { ...target, expectedRevision },
    false,
    true,
  ),
];
const names = new Set(tools.map((t) => t.name));
const scope = (name) =>
  tools.find((t) => t.name === name)?.annotations.readOnlyHint ? "programs:read" : "programs:write";
const run = (app, owner, name, args) => {
  const media = require("./library-images.cjs");
  const spec = tools.find((t) => t.name === name);
  if (
    !args ||
    typeof args !== "object" ||
    Array.isArray(args) ||
    Object.keys(args).length !== spec.inputSchema.required.length ||
    !spec.inputSchema.required.every((k) => Object.hasOwn(args, k))
  )
    throw new BadRequestError("Invalid library image arguments.");
  if (name === "list_library_images") return media.list(app, owner);
  if (name === "get_library_image") return media.get(app, owner, args.itemKind, args.itemId);
  if (name === "remove_library_image")
    return media.remove(app, owner, args.itemKind, args.itemId, args.expectedRevision);
  let bytes;
  try {
    bytes = require("./library-image-format.cjs").decodeBase64(args.imageBase64);
  } catch {
    throw new BadRequestError("Provide valid standard base64 image bytes up to 5 MiB.");
  }
  return media.set(app, owner, args.itemKind, args.itemId, args.expectedRevision, bytes);
};
const publicErrorMessage = (error) =>
  require("./library-image-storage.cjs").publicErrorMessage(error);
module.exports = { tools, names, scope, run, publicErrorMessage };
