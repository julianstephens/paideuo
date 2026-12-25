import type { components } from "../../../../../packages/contracts/generated/api";
import { accountCollection, pocketbase } from "../../lib/api/pocketbase";
import { useQuery } from "@tanstack/react-query";

export type LibraryImageMetadata = components["schemas"]["LibraryImageMetadata"];
export type LibraryImage = NonNullable<LibraryImageMetadata["image"]>;
export type LibraryImageKind = LibraryImageMetadata["itemKind"];
export type LibraryImageList = components["schemas"]["LibraryImageList"];
export type LibraryImageVariant = "display" | "thumbnail";

export const imageTypes = ["image/jpeg", "image/png", "image/webp"];
export const maxImageBytes = 5 * 1024 * 1024;
const endpoint = "/api/paideuo/library-images";
export const libraryImagesKey = (ownerId: string) => ["library-images", ownerId] as const;
const itemPath = (kind: LibraryImageKind, id: string) => {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(id))
    throw new LibraryImageError(0, "Invalid library item identity.");
  return endpoint + "/" + kind + "/" + encodeURIComponent(id);
};
export const isImageOwner = (ownerId: string) =>
  !!ownerId &&
  pocketbase.authStore.isValid &&
  pocketbase.authStore.record?.id === ownerId &&
  pocketbase.authStore.record?.collectionName === accountCollection;

export class LibraryImageError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// Use raw fetch for image bytes and file uploads. The PocketBase SDK's send()
// is JSON-oriented. Construct paths locally; never forward auth to a URL from
// metadata, and do not allow redirects or cross-origin requests.
const request = async (ownerId: string, path: string, init: RequestInit = {}) => {
  if (!isImageOwner(ownerId))
    throw new LibraryImageError(401, "Your session changed. Sign in again.");
  const token = pocketbase.authStore.token;
  const response = await fetch(path, {
    ...init,
    headers: { ...init.headers, Authorization: token },
    cache: "no-store",
    credentials: "same-origin",
    mode: "same-origin",
    redirect: "error",
  });
  if (response.status === 401 && token === pocketbase.authStore.token && isImageOwner(ownerId))
    pocketbase.authStore.clear();
  if (!isImageOwner(ownerId))
    throw new LibraryImageError(401, "Your session changed. Sign in again.");
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const message = typeof body?.message === "string" ? body.message : "";
    throw new LibraryImageError(response.status, message || "Unable to access the library image.");
  }
  return response;
};
const revisionPattern = /^[a-z0-9]{15}$/;
const kinds: LibraryImageKind[] = ["exercise", "routine", "template", "session"];
const validImage = (image: LibraryImage | null) =>
  image === null ||
  (!!image &&
    revisionPattern.test(image.revision) &&
    [image.display, image.thumbnail].every(
      (variant) =>
        !!variant &&
        imageTypes.includes(variant.contentType) &&
        Number.isSafeInteger(variant.byteSize) &&
        variant.byteSize > 0 &&
        variant.byteSize <= 8 * 1024 * 1024 &&
        Number.isSafeInteger(variant.width) &&
        variant.width > 0 &&
        variant.width <= 1024 &&
        Number.isSafeInteger(variant.height) &&
        variant.height > 0 &&
        variant.height <= 1024,
    ));
const validMetadata = (value: LibraryImageMetadata) =>
  !!value &&
  kinds.includes(value.itemKind) &&
  typeof value.itemId === "string" &&
  value.itemId.length > 0 &&
  validImage(value.image);
const readMetadata = async (
  response: Response,
  kind: LibraryImageKind,
  id: string,
  expectedRevision: string,
  removing: boolean,
) => {
  const data: LibraryImageMetadata = await response.json();
  if (
    !validMetadata(data) ||
    data.itemId !== id ||
    data.itemKind !== kind ||
    (removing ? data.image !== null : !data.image || data.image.revision === expectedRevision)
  )
    throw new LibraryImageError(0, "The image receipt could not be verified. Refresh the library.");
  return data;
};

export const libraryImagesApi = {
  list: async (ownerId: string, signal?: AbortSignal): Promise<LibraryImageList> => {
    const response = await request(ownerId, endpoint, { signal });
    const result: LibraryImageList = await response.json();
    if (!Array.isArray(result?.items) || !result.items.every(validMetadata)) {
      throw new LibraryImageError(0, "Unable to read library image metadata.");
    }
    return result;
  },
  set: async (
    ownerId: string,
    kind: LibraryImageKind,
    id: string,
    expectedRevision: string,
    file: File,
  ) =>
    readMetadata(
      await request(ownerId, itemPath(kind, id) + "?" + new URLSearchParams({ expectedRevision }), {
        method: "PUT",
        headers: {
          "Content-Type": imageTypes.includes(file.type) ? file.type : "application/octet-stream",
        },
        body: file,
      }),
      kind,
      id,
      expectedRevision,
      false,
    ),
  remove: async (ownerId: string, kind: LibraryImageKind, id: string, expectedRevision: string) =>
    readMetadata(
      await request(ownerId, itemPath(kind, id) + "?" + new URLSearchParams({ expectedRevision }), {
        method: "DELETE",
      }),
      kind,
      id,
      expectedRevision,
      true,
    ),
  content: async (
    ownerId: string,
    kind: LibraryImageKind,
    id: string,
    image: LibraryImage,
    variant: LibraryImageVariant,
    signal?: AbortSignal,
  ) => {
    if (!revisionPattern.test(image.revision))
      throw new LibraryImageError(0, "Invalid image revision.");
    const response = await request(
      ownerId,
      itemPath(kind, id) + "/" + image.revision + "/" + variant,
      { signal },
    );
    const blob = await response.blob();
    const expected = image[variant];
    if (!isImageOwner(ownerId))
      throw new LibraryImageError(401, "Your session changed. Sign in again.");
    if (blob.type !== expected.contentType || blob.size !== expected.byteSize)
      throw new LibraryImageError(0, "The image could not be verified.");
    return blob;
  },
};

export const useLibraryImages = (ownerId: string) =>
  useQuery({
    queryKey: libraryImagesKey(ownerId),
    queryFn: ({ signal }) => libraryImagesApi.list(ownerId, signal),
    enabled: !!ownerId,
    retry: false,
    staleTime: 15_000,
  });

export const useLibraryImageContent = (
  ownerId: string,
  kind: LibraryImageKind,
  id: string,
  image: LibraryImage,
  variant: LibraryImageVariant,
  enabled = true,
) =>
  useQuery({
    queryKey: [...libraryImagesKey(ownerId), "content", kind, id, image.revision, variant],
    queryFn: ({ signal }) => libraryImagesApi.content(ownerId, kind, id, image, variant, signal),
    enabled: enabled && !!ownerId,
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });

export const imageErrorMessage = (error: unknown, fallback: string) => {
  if (!(error instanceof LibraryImageError)) return fallback;
  if (error.status === 503) return "Image storage is unavailable. Try again later.";
  if (error.status === 409)
    return "This cover changed elsewhere. Refresh and review the current image before trying again.";
  if (error.status === 413) return "Choose an image no larger than 5 MiB.";
  return error.status < 500 ? error.message : fallback;
};

export const validateImageFile = (file: File) => {
  if (file.size === 0) return "Choose a non-empty image.";
  if (file.size > maxImageBytes) return "Choose an image no larger than 5 MiB.";
  if (
    !imageTypes.includes(file.type) &&
    !(
      (!file.type || file.type === "application/octet-stream") &&
      /\.(jpe?g|png|webp)$/i.test(file.name)
    )
  )
    return "Choose a JPEG, PNG or WebP image.";
  return "";
};
