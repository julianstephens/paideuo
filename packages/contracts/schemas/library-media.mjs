import {
  array,
  choice,
  integer,
  nullable,
  object,
  operation,
  parameter,
  ref,
  text,
} from "./shared.mjs";

const tag = "Library media";
const kind = choice("exercise", "routine", "template", "session");
const revision = { ...text, pattern: "^[a-z0-9]{15}$" };
const target = [parameter("kind", kind), parameter("id", { ...text, maxLength: 120 })];
const expected = parameter(
  "expectedRevision",
  { ...text, pattern: "^(none|[a-z0-9]{15})$" },
  "query",
);
const imageMime = choice("image/jpeg", "image/png", "image/webp");
export const schemas = {
  LibraryImageVariant: object({
    width: integer,
    height: integer,
    byteSize: integer,
    contentType: imageMime,
    url: text,
  }),
  LibraryImage: object({
    revision,
    display: ref("LibraryImageVariant"),
    thumbnail: ref("LibraryImageVariant"),
  }),
  LibraryImageMetadata: object({
    itemKind: kind,
    itemId: text,
    image: nullable(ref("LibraryImage")),
  }),
  LibraryImageList: object({ items: array(ref("LibraryImageMetadata")) }),
};
const root = "/api/paideuo/library-images";
const binary = { schema: { type: "string", format: "binary" } };
const imageContent = Object.fromEntries(
  ["image/jpeg", "image/png", "image/webp"].map((mime) => [mime, binary]),
);
const put = operation(
  "setLibraryImage",
  tag,
  "Set or replace a cover image",
  ref("LibraryImageMetadata"),
  {
    parameters: [...target, expected],
    errors: [400, 404, 409, 413, 503],
    description:
      "Raw JPEG, PNG or WebP up to 5 MiB. Session id is the stable session key. Compare and swap the image revision.",
  },
);
put.requestBody = {
  required: true,
  content: { ...imageContent, "application/octet-stream": binary },
};
const content = operation(
  "getLibraryImageContent",
  tag,
  "Read an owned active image variant",
  null,
  {
    parameters: [
      ...target,
      parameter("revision", revision),
      parameter("variant", choice("display", "thumbnail")),
    ],
    errors: [400, 404, 503],
  },
);
delete content.responses[204];
content.responses[200] = { description: "Authenticated image bytes.", content: imageContent };
export const paths = {
  [root]: {
    get: operation(
      "listLibraryImages",
      tag,
      "List active library cover metadata",
      ref("LibraryImageList"),
    ),
  },
  [root + "/{kind}/{id}"]: {
    get: operation(
      "getLibraryImage",
      tag,
      "Get optional cover metadata",
      ref("LibraryImageMetadata"),
      { parameters: target, errors: [400, 404] },
    ),
    put,
    delete: operation(
      "removeLibraryImage",
      tag,
      "Remove a cover without altering the library item",
      ref("LibraryImageMetadata"),
      { parameters: [...target, expected], errors: [400, 404, 409] },
    ),
  },
  [root + "/{kind}/{id}/{revision}/{variant}"]: { get: content },
};
