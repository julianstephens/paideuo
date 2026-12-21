import type { ReactNode } from "react";
import { Badge, Button, Flex, Heading, Stack, Text } from "@chakra-ui/react";

export type ProgramWorkspaceView = "Program" | "Microcycle" | "Calendar";

export const ProgramWorkspaceHeader = ({
  name,
  status,
  objective,
  dates,
  settings,
}: {
  name: string;
  status: string;
  objective?: string;
  dates?: string;
  settings?: ReactNode;
}) => (
  <Stack gap="2" minW="0">
    <Flex align="center" justify="space-between" gap="3" wrap="wrap">
      <Flex align="center" gap="3" wrap="wrap" minW="0">
        <Heading as="h2" size="xl" lineHeight="short" overflowWrap="anywhere">
          {name}
        </Heading>
        <Badge colorPalette={["Draft", "Active", "Published"].includes(status) ? "teal" : "gray"}>
          {status}
        </Badge>
      </Flex>
      {settings}
    </Flex>
    {dates && (
      <Text fontSize="sm" color="fg.muted" overflowWrap="anywhere">
        {dates}
      </Text>
    )}
    {objective && (
      <Text color="fg.muted" fontSize="sm" whiteSpace="pre-wrap">
        {objective}
      </Text>
    )}
  </Stack>
);

export const ProgramWorkspaceTabs = ({
  view,
  onChange,
  microcycleDisabled = false,
  panelPrefix,
}: {
  view: ProgramWorkspaceView;
  onChange: (view: ProgramWorkspaceView) => void;
  microcycleDisabled?: boolean;
  panelPrefix?: string;
}) => (
  <Flex
    role="group"
    aria-label="Authoring views"
    gap={{ base: "1", sm: "3" }}
    borderBottomWidth="1px"
    wrap="wrap"
  >
    {(["Program", "Microcycle", "Calendar"] as const).map((tab) => (
      <Button
        key={tab}
        size="sm"
        variant="plain"
        colorPalette="teal"
        borderRadius="0"
        px={{ base: "2", sm: "4" }}
        h="10"
        borderBottomWidth="3px"
        borderColor={view === tab ? "teal.solid" : "transparent"}
        color={view === tab ? "teal.fg" : "fg.muted"}
        aria-pressed={view === tab}
        aria-controls={panelPrefix ? panelPrefix + tab : undefined}
        disabled={tab === "Microcycle" && microcycleDisabled}
        onClick={() => onChange(tab)}
      >
        {tab}
      </Button>
    ))}
  </Flex>
);
