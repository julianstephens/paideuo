import { Box, Button, Dialog, Flex, Image, Input, Portal, Stack, Text } from "@chakra-ui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { FormField, Notice } from "../../components/ui";
import {
  imageErrorMessage,
  imageTypes,
  isImageOwner,
  libraryImagesApi,
  libraryImagesKey,
  useLibraryImageContent,
  validateImageFile,
  LibraryImageError,
} from "./libraryImages";
import type {
  LibraryImage,
  LibraryImageKind,
  LibraryImageList,
  LibraryImageMetadata,
} from "./libraryImages";

type Identity = { ownerId: string; kind: LibraryImageKind; id: string };
type NamedIdentity = Identity & { name: string };
type Existing = NamedIdentity & { image: LibraryImage };

// Keep private images in short-lived object URLs, not public URLs, the
// browser's HTTP cache or local storage. Revoke on replacement/unmount.
const useObjectUrl = (blob?: Blob) => {
  const [entry, setEntry] = useState<{ blob: Blob; url: string }>();
  useEffect(() => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    // The object URL is an external browser resource created in this effect.
    // oxlint-disable-next-line react/set-state-in-effect
    setEntry({ blob, url });
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  return entry?.blob === blob ? entry?.url : undefined;
};

export const LibraryCoverPlaceholder = () => (
  <Box flexShrink={0} boxSize="9" bg="teal.subtle" borderRadius="md" aria-hidden="true" />
);

export const LibraryCoverThumbnail = ({
  ownerId,
  kind,
  id,
  image,
}: Identity & { image: LibraryImage }) => {
  const anchor = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [failedSrc, setFailedSrc] = useState<string>();
  useEffect(() => {
    if (visible) return;
    if (!anchor.current || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setVisible(true);
    });
    observer.observe(anchor.current);
    return () => observer.disconnect();
  }, [visible]);
  const content = useLibraryImageContent(ownerId, kind, id, image, "thumbnail", visible);
  const src = useObjectUrl(content.data);
  return (
    <Box
      ref={anchor}
      flexShrink={0}
      boxSize="9"
      bg="teal.subtle"
      borderRadius="md"
      overflow="hidden"
      aria-hidden="true"
    >
      {src && src !== failedSrc && (
        <Image
          data-testid="library-cover-thumbnail"
          src={src}
          alt=""
          boxSize="full"
          objectFit="cover"
          onError={() => setFailedSrc(src)}
        />
      )}
    </Box>
  );
};

const CoverPreview = ({
  ownerId,
  kind,
  id,
  image,
  name,
  large = false,
}: Existing & { large?: boolean }) => {
  const client = useQueryClient();
  const content = useLibraryImageContent(ownerId, kind, id, image, "display");
  const src = useObjectUrl(content.data);
  const [failedSrc, setFailedSrc] = useState<string>();
  return (
    <Stack gap="1" minW="0" w={large ? "full" : { base: "104px", md: "144px" }} flexShrink={0}>
      <Flex
        align="center"
        justify="center"
        bg="bg.inset"
        borderWidth="1px"
        borderRadius="md"
        overflow="hidden"
        minH={large ? "48" : "24"}
        maxH={large ? "60vh" : "24"}
      >
        {src && src !== failedSrc ? (
          <Image
            src={src}
            alt={name + " cover image"}
            maxH={large ? "60vh" : "24"}
            w="full"
            objectFit="contain"
            onError={() => setFailedSrc(src)}
          />
        ) : (
          <Text
            fontSize="xs"
            color="fg.muted"
            textAlign="center"
            p="2"
            role={content.isPending ? "status" : undefined}
          >
            {content.isPending ? "Loading image…" : "Preview unavailable"}
          </Text>
        )}
      </Flex>
      {(content.isError || (!!src && src === failedSrc)) && (
        <Button
          size="xs"
          variant="outline"
          disabled={content.isFetching}
          onClick={() => {
            setFailedSrc(undefined);
            void client.invalidateQueries({
              queryKey: [...libraryImagesKey(ownerId), "content", kind, id, image.revision],
            });
            // A 404 can mean another client changed the active revision.
            if (content.error instanceof LibraryImageError && content.error.status === 404)
              void client.invalidateQueries({ queryKey: libraryImagesKey(ownerId), exact: true });
          }}
        >
          Retry preview
        </Button>
      )}
    </Stack>
  );
};

type Mode = "upload" | "remove" | "view";
type DialogState = { mode: Mode; image: LibraryImage | null };
export const LibraryCoverPanel = ({
  ownerId,
  kind,
  id,
  name,
  image,
  loading,
  unavailable,
  retry,
}: NamedIdentity & {
  image: LibraryImage | null;
  loading: boolean;
  unavailable: boolean;
  retry: () => void;
}) => {
  const [dialog, setDialog] = useState<DialogState>();
  const open = (mode: Mode) => setDialog({ mode, image });
  if (loading)
    return (
      <Text fontSize="xs" color="fg.muted" role="status">
        Loading cover…
      </Text>
    );
  if (unavailable && !dialog)
    return (
      <Flex gap="2" align="center" wrap="wrap">
        <Text fontSize="xs" color="fg.muted" role="status">
          Cover images unavailable
        </Text>
        <Button size="xs" variant="outline" onClick={retry}>
          Retry covers
        </Button>
      </Flex>
    );
  return (
    <Stack gap="2">
      {image ? (
        <Flex gap="3" align="start" wrap="wrap">
          <CoverPreview
            key={image.revision}
            ownerId={ownerId}
            kind={kind}
            id={id}
            image={image}
            name={name}
          />
          <Stack gap="1" align="start">
            <Button size="xs" variant="outline" onClick={() => open("view")}>
              View image
            </Button>
            <Button size="xs" variant="outline" onClick={() => open("upload")}>
              Replace image
            </Button>
            <Button size="xs" variant="ghost" onClick={() => open("remove")}>
              Remove image
            </Button>
          </Stack>
        </Flex>
      ) : (
        <Button size="xs" variant="outline" alignSelf="start" onClick={() => open("upload")}>
          + Add image
        </Button>
      )}
      {dialog && (
        <CoverDialog
          key={dialog.mode + ":" + (dialog.image?.revision ?? "none")}
          ownerId={ownerId}
          kind={kind}
          id={id}
          name={name}
          state={dialog}
          close={() => setDialog(undefined)}
        />
      )}
    </Stack>
  );
};

const CoverDialog = ({
  ownerId,
  kind,
  id,
  name,
  state,
  close,
}: NamedIdentity & { state: DialogState; close: () => void }) => {
  const { mode, image } = state;
  const client = useQueryClient();
  const key = libraryImagesKey(ownerId);
  const [file, setFile] = useState<File>();
  const [validation, setValidation] = useState("");
  const [decoded, setDecoded] = useState<File>();
  const preview = useObjectUrl(file);
  const expectedRevision = image?.revision ?? "none";
  const change = useMutation({
    mutationFn: () =>
      mode === "remove"
        ? libraryImagesApi.remove(ownerId, kind, id, expectedRevision)
        : libraryImagesApi.set(ownerId, kind, id, expectedRevision, file!),
    retry: false,
    onSuccess: async (result: LibraryImageMetadata) => {
      if (!isImageOwner(ownerId)) return;
      await client.cancelQueries({ queryKey: key, exact: true });
      if (!isImageOwner(ownerId)) return;
      // Publish the authoritative receipt before refetch, preserving other item covers.
      client.setQueryData<LibraryImageList>(key, (current) => ({
        items: [
          ...(current?.items ?? []).filter(
            (entry) => entry.itemKind !== kind || entry.itemId !== id,
          ),
          ...(result.image ? [result] : []),
        ],
      }));
      close();
      void client.invalidateQueries({ queryKey: key, exact: true });
    },
    onError: (error) => {
      if (
        error instanceof LibraryImageError &&
        (error.status === 409 || error.status === 404) &&
        isImageOwner(ownerId)
      )
        void client.invalidateQueries({ queryKey: key, exact: true });
    },
  });
  const conflict =
    change.error instanceof LibraryImageError && [409, 404].includes(change.error.status);
  const title =
    mode === "view"
      ? "Cover image"
      : mode === "remove"
        ? "Remove cover image?"
        : image
          ? "Replace cover image"
          : "Add cover image";
  const selectFile = (selected?: File) => {
    setFile(undefined);
    setDecoded(undefined);
    setValidation("");
    if (!conflict) change.reset();
    if (!selected) return;
    const error = validateImageFile(selected);
    if (error) setValidation(error);
    else setFile(selected);
  };
  return (
    <Dialog.Root
      open
      placement="center"
      scrollBehavior="inside"
      size="md"
      closeOnEscape={!change.isPending}
      closeOnInteractOutside={false}
      onOpenChange={({ open }) => {
        if (!open && !change.isPending) close();
      }}
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content>
            <Dialog.Header>
              <Dialog.Title>{title}</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body pb="4">
              <Stack gap="3">
                <Text fontWeight="medium">{name}</Text>
                {kind === "session" && mode !== "view" && (
                  <Text fontSize="xs" color="fg.muted">
                    The cover is shared across versions of this session definition.
                  </Text>
                )}
                {mode === "view" && image && (
                  <CoverPreview
                    ownerId={ownerId}
                    kind={kind}
                    id={id}
                    name={name}
                    image={image}
                    large
                  />
                )}
                {mode === "remove" && (
                  <Text fontSize="sm">
                    Remove only the cover image? The library item and its training history will stay
                    unchanged.
                  </Text>
                )}
                {mode === "upload" && (
                  <>
                    <FormField>
                      Choose image
                      <Input
                        type="file"
                        accept={imageTypes.join(",") + ",.jpg,.jpeg,.png,.webp"}
                        size="sm"
                        disabled={change.isPending || conflict}
                        onChange={(event) => {
                          selectFile(event.target.files?.[0]);
                          event.target.value = "";
                        }}
                      />
                    </FormField>
                    <Text fontSize="xs" color="fg.muted">
                      Static JPEG, PNG or WebP · Up to 5 MiB
                    </Text>
                    {file && preview && (
                      <Stack gap="1">
                        <Box bg="bg.inset" borderRadius="md" borderWidth="1px" overflow="hidden">
                          <Image
                            key={preview}
                            src={preview}
                            alt="Selected image preview"
                            w="full"
                            maxH="52vh"
                            objectFit="contain"
                            onLoad={(ev) => {
                              const { naturalWidth, naturalHeight } = ev.currentTarget;
                              if (
                                !naturalWidth ||
                                !naturalHeight ||
                                naturalWidth > 8192 ||
                                naturalHeight > 8192 ||
                                naturalWidth * naturalHeight > 16777216
                              ) {
                                setValidation(
                                  "Image dimensions are too large. Choose a smaller image.",
                                );
                                setDecoded(undefined);
                              } else setDecoded(file);
                            }}
                            onError={() => {
                              setDecoded(undefined);
                              setValidation(
                                "This image could not be previewed. Choose a different file.",
                              );
                            }}
                          />
                        </Box>
                        <Text fontSize="xs" color="fg.muted" overflowWrap="anywhere">
                          {file.name}
                        </Text>
                      </Stack>
                    )}
                    {validation && <Notice role="alert">{validation}</Notice>}
                  </>
                )}
                {change.isError && (
                  <Notice role="alert">
                    {imageErrorMessage(change.error, "Unable to save the image. Try again.")}
                  </Notice>
                )}
                <Flex gap="2" wrap="wrap" justify="end">
                  <Button variant="outline" disabled={change.isPending} onClick={close}>
                    {mode === "view" || conflict ? "Close" : "Cancel"}
                  </Button>
                  {mode !== "view" && (
                    <Button
                      colorPalette={mode === "remove" ? "red" : undefined}
                      loading={change.isPending}
                      loadingText={mode === "remove" ? "Removing…" : "Uploading…"}
                      disabled={
                        conflict ||
                        change.isPending ||
                        (mode === "upload" && (!file || decoded !== file || !!validation))
                      }
                      onClick={() => change.mutate()}
                    >
                      {mode === "remove" ? "Remove image" : image ? "Replace image" : "Save image"}
                    </Button>
                  )}
                </Flex>
              </Stack>
            </Dialog.Body>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
};
