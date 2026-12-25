import { Button, Dialog, Flex, Grid, Heading, Input, Portal, Stack, Text } from "@chakra-ui/react";
import type { ReactNode } from "react";
import { Panel } from "../../components/ui";
import { useSession } from "../auth/session";
import { LibraryCoverPanel, LibraryCoverPlaceholder, LibraryCoverThumbnail } from "./LibraryCover";
import { useLibraryImages } from "./libraryImages";
import type { LibraryImageKind } from "./libraryImages";

const resourceKinds = {
  exercises: "exercise",
  routines: "routine",
  templates: "template",
  sessions: "session",
} as const satisfies Record<string, LibraryImageKind>;

export const LibraryWorkspace = <T extends { id: string; name: string }>({
  items,
  selected,
  onSelect,
  search,
  onSearch,
  resource,
  metadata,
  detail,
  onCreate,
  empty,
}: {
  items: T[];
  selected?: T;
  onSelect: (id: string) => void;
  search: string;
  onSearch: (value: string) => void;
  resource: keyof typeof resourceKinds;
  metadata: (item: T) => ReactNode;
  detail: (cover: ReactNode) => ReactNode;
  onCreate: () => void;
  empty?: string;
}) => {
  const session = useSession();
  const ownerId = session.status === "signed-in" ? session.ownerId : "";
  const kind = resourceKinds[resource];
  const covers = useLibraryImages(ownerId);
  const images = new Map(
    covers.data?.items
      .filter((item) => item.itemKind === kind)
      .map((item) => [item.itemId, item.image]),
  );
  return (
    <Grid
      templateColumns={{ base: "1fr", lg: selected ? "minmax(0, 1.7fr) minmax(0, 1fr)" : "1fr" }}
      gap="3"
      alignItems="start"
    >
      <Panel as="section" aria-label={`${resource} list`} gap="0" minW="0" p="3">
        <Flex gap="2" align="center" wrap="wrap" pb="2">
          <Input
            type="search"
            flex="1"
            minW="0"
            size="sm"
            aria-label={`Search ${resource}`}
            placeholder={`Search ${resource}…`}
            value={search}
            onChange={(event) => onSearch(event.target.value)}
          />
          <Text fontSize="sm" color="fg.muted" whiteSpace="nowrap">
            {items.length} {resource}
          </Text>
        </Flex>
        {items.length ? (
          <Stack
            gap="0"
            maxH={{ base: "18rem", lg: "65vh" }}
            overflowY="auto"
            overscrollBehavior="contain"
          >
            {items.map((item) => {
              const image = images.get(item.id);
              return (
                <Button
                  key={item.id}
                  type="button"
                  variant="ghost"
                  height="auto"
                  minH="60px"
                  borderTopWidth="1px"
                  borderRadius="none"
                  justifyContent="start"
                  textAlign="start"
                  whiteSpace="normal"
                  px="2"
                  py="2"
                  bg={selected?.id === item.id ? "bg.emphasized" : undefined}
                  aria-pressed={selected?.id === item.id}
                  onClick={() => onSelect(item.id)}
                >
                  {image ? (
                    <LibraryCoverThumbnail
                      key={image.revision}
                      ownerId={ownerId}
                      kind={kind}
                      id={item.id}
                      image={image}
                    />
                  ) : (
                    <LibraryCoverPlaceholder />
                  )}
                  <Stack gap="1" align="start" minW="0">
                    <Text fontWeight="semibold" overflowWrap="anywhere">
                      {item.name}
                    </Text>
                    <Text fontSize="xs" color="fg.muted" textTransform="uppercase">
                      {metadata(item)}
                    </Text>
                  </Stack>
                </Button>
              );
            })}
          </Stack>
        ) : (
          <Stack align="center" textAlign="center" py="12" gap="3">
            <Heading size="md">
              {search.trim() ? `No matching ${resource}` : `No ${resource} to display`}
            </Heading>
            <Text color="fg.muted">
              {search.trim()
                ? "Try a different search term."
                : (empty ?? "Create a reusable planning asset to get started.")}
            </Text>
            {!search.trim() && <Button onClick={onCreate}>Create new</Button>}
          </Stack>
        )}
      </Panel>
      {selected && (
        <Panel as="section" aria-label={`${resource} detail`} minW="0" gap="3" p="3">
          {detail(
            <LibraryCoverPanel
              key={kind + ":" + selected.id}
              ownerId={ownerId}
              kind={kind}
              id={selected.id}
              name={selected.name}
              image={images.get(selected.id) ?? null}
              loading={covers.isPending}
              unavailable={covers.isError && !covers.data}
              retry={() => void covers.refetch()}
            />,
          )}
        </Panel>
      )}
    </Grid>
  );
};

export const LibraryEditorDialog = ({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) => (
  <Dialog.Root
    open
    placement="center"
    scrollBehavior="inside"
    closeOnEscape={false}
    closeOnInteractOutside={false}
    size="lg"
  >
    <Portal>
      <Dialog.Backdrop />
      <Dialog.Positioner>
        <Dialog.Content>
          <Dialog.Header>
            <Dialog.Title>{title}</Dialog.Title>
          </Dialog.Header>
          <Dialog.Body pb="4">
            <Stack gap="3">{children}</Stack>
          </Dialog.Body>
        </Dialog.Content>
      </Dialog.Positioner>
    </Portal>
  </Dialog.Root>
);
