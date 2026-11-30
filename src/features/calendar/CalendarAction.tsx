import { Box, IconButton, Portal, Tooltip } from "@chakra-ui/react";
import type { ComponentProps, MouseEventHandler } from "react";
import { AppIcon } from "../../app/AppIcon";

export const CalendarAction = ({
  icon,
  label,
  id,
  compact,
  complete,
  disabled,
  hasPopup = "dialog",
  onClick,
}: {
  icon: ComponentProps<typeof AppIcon>["name"];
  label: string;
  id?: string;
  compact?: boolean;
  complete?: boolean;
  disabled?: boolean;
  hasPopup?: "dialog" | false;
  onClick: MouseEventHandler<HTMLButtonElement>;
}) => (
  <Tooltip.Root openDelay={200}>
    <Tooltip.Trigger asChild>
      <IconButton
        id={id}
        type="button"
        aria-label={label}
        aria-haspopup={hasPopup}
        disabled={disabled}
        size="xs"
        boxSize={compact ? "32px" : "44px"}
        minW={compact ? "32px" : "44px"}
        variant={complete ? "subtle" : "ghost"}
        colorPalette={complete ? "green" : undefined}
        focusVisibleRing="inside"
        position="relative"
        onClick={onClick}
      >
        <AppIcon name={icon} size={18} />
        {complete && (
          <Box position="absolute" bottom="0.5" insetInlineEnd="0.5">
            <AppIcon name="check" size={11} />
          </Box>
        )}
      </IconButton>
    </Tooltip.Trigger>
    <Portal>
      <Tooltip.Positioner>
        <Tooltip.Content>{label}</Tooltip.Content>
      </Tooltip.Positioner>
    </Portal>
  </Tooltip.Root>
);
