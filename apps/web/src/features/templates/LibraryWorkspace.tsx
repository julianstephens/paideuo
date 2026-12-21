import { Box, Button, Flex, Grid, Heading, Input, Stack, Text } from "@chakra-ui/react";
import type { ReactNode } from "react";
import { Panel } from "../../components/ui";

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
  resource: string;
  metadata: (item: T) => ReactNode;
  detail: ReactNode;
  onCreate: () => void;
  empty?: string;
}) => {
  return (
    <Grid
      templateColumns={{ base: "1fr", lg: selected ? "minmax(0, 1.7fr) minmax(0, 1fr)" : "1fr" }}
      gap="4"
      alignItems="stretch"
    >
      <Panel gap="0" minW="0">
        <Flex gap="3" align="center" wrap="wrap" pb="3">
          <Input
            type="search"
            flex="1"
            minW="160px"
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
          <Stack gap="0">
            {items.map((item) => (
              <Button
                key={item.id}
                type="button"
                variant="ghost"
                height="auto"
                minH="76px"
                borderTopWidth="1px"
                borderRadius="none"
                justifyContent="start"
                textAlign="start"
                whiteSpace="normal"
                px="3"
                py="3"
                bg={selected?.id === item.id ? "bg.emphasized" : undefined}
                aria-pressed={selected?.id === item.id}
                onClick={() => onSelect(item.id)}
              >
                <Box flexShrink={0} boxSize="9" bg="teal.subtle" borderRadius="md" />
                <Stack gap="1" align="start" minW="0">
                  <Text fontWeight="semibold" overflowWrap="anywhere">
                    {item.name}
                  </Text>
                  <Text fontSize="xs" color="fg.muted" textTransform="uppercase">
                    {metadata(item)}
                  </Text>
                </Stack>
              </Button>
            ))}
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
        <Panel minW="0" gap="4">
          {detail}
        </Panel>
      )}
    </Grid>
  );
};
