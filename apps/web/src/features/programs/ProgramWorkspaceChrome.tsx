import type { ReactNode } from "react";
import { Badge, Button, Flex, Heading, Menu, Portal, Stack, Text } from "@chakra-ui/react";

import { AppIcon } from "../../app/AppIcon";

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
  <Flex align="start" justify="space-between" gap={{ base: "2", md: "3" }} wrap="wrap" minW="0">
    <Stack gap="1" minW="0" flex={{ base: "1 1 100%", md: "1 1 18rem" }}>
      <Flex align="center" gap="2" wrap="wrap" minW="0">
        <Heading as="h2" size="xl" lineHeight="short" overflowWrap="anywhere">
          {name}
        </Heading>
        <Badge
          colorPalette={
            /^(Draft|Active|Published|Working draft|Unpublished)(?:$|[ ·])/.test(status)
              ? "teal"
              : "gray"
          }
        >
          {status}
        </Badge>
      </Flex>
      {dates && (
        <Text fontSize="sm" color="fg.muted" lineHeight="short" overflowWrap="anywhere">
          {dates}
        </Text>
      )}
      {objective && (
        <Text color="fg.muted" fontSize="sm" whiteSpace="pre-wrap">
          {objective}
        </Text>
      )}
    </Stack>
    {settings}
  </Flex>
);

type WorkspaceTab = { label: string; disabled?: boolean; onSelect: () => void };

export const WorkspaceViewTabs = ({
  active,
  tabs,
  panelPrefix,
}: {
  active?: string;
  tabs: WorkspaceTab[];
  panelPrefix?: string;
}) => (
  <Flex
    role="group"
    aria-label="Authoring views"
    gap={{ base: "1", md: "2" }}
    borderBottomWidth="1px"
    wrap="wrap"
  >
    {tabs.map(({ label, disabled, onSelect }) => (
      <Button
        key={label}
        size="sm"
        variant="plain"
        colorPalette="teal"
        borderRadius="0"
        px={{ base: "2", sm: "4" }}
        h={{ base: "11", md: "8" }}
        minH={{ base: "11", md: "8" }}
        borderBottomWidth="3px"
        borderColor={active === label ? "teal.solid" : "transparent"}
        color={active === label ? "teal.fg" : "fg.muted"}
        aria-pressed={active === label}
        aria-controls={panelPrefix ? panelPrefix + label : undefined}
        disabled={disabled}
        onClick={onSelect}
      >
        {label}
      </Button>
    ))}
  </Flex>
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
  <WorkspaceViewTabs
    active={view}
    panelPrefix={panelPrefix}
    tabs={(["Program", "Microcycle", "Calendar"] as const).map((tab) => ({
      label: tab,
      disabled: tab === "Microcycle" && microcycleDisabled,
      onSelect: () => onChange(tab),
    }))}
  />
);

export type WorkspaceCommand = {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
};

export const ProgramWorkspaceActions = ({
  commands,
  label = "Program actions",
  disabled = false,
  withinOverlay = false,
}: {
  commands: WorkspaceCommand[];
  label?: string;
  disabled?: boolean;
  withinOverlay?: boolean;
}) => (
  <Menu.Root positioning={{ placement: "bottom-end", strategy: "fixed", hideWhenDetached: true }}>
    <Menu.Trigger asChild>
      <Button size="sm" variant="outline" aria-label={label} disabled={disabled} minW="9" px="2">
        <AppIcon name="more" />
      </Button>
    </Menu.Trigger>
    <Portal disabled={withinOverlay}>
      <Menu.Positioner>
        <Menu.Content minW="12rem" maxW="calc(100vw - 2rem)">
          {commands.map(({ label, onSelect, disabled }) => (
            <Menu.Item key={label} value={label} disabled={disabled} onSelect={onSelect}>
              {label}
            </Menu.Item>
          ))}
        </Menu.Content>
      </Menu.Positioner>
    </Portal>
  </Menu.Root>
);
