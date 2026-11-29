import { Badge, Box, Button, Flex, Heading, Stack, Text } from "@chakra-ui/react";
import { useId, useState } from "react";
import { Disclosure } from "../../components/ui";
import { componentDraft, targetDefinitions } from "../prescriptions/components";
import { formatPlannedDuration, formatPlannedRpe } from "../prescriptions/format";
import { groupComponents } from "../prescriptions/routines";
import type { SessionSnapshot } from "./scheduling";

export const PrescriptionSnapshot = ({
  prescription,
  compact = false,
}: {
  prescription: SessionSnapshot;
  compact?: boolean;
}) => {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const componentListId = useId();
  const hasDetails = prescription.components.some(
    ({ instructions, targets }) => instructions.trim() || Object.keys(targets ?? {}).length > 0,
  );
  const showDetails = !compact || detailsOpen;

  const renderComponent = (component: SessionSnapshot["components"][number], index: number) => {
    const duration = formatPlannedDuration(component.durationMin, component.durationMax);
    const targets = showDetails ? componentDraft(index, component).targets : undefined;
    return (
      <Box as="li" key={component.key ?? prescription.components.indexOf(component)}>
        <Flex gapX="2" wrap="wrap" align="baseline">
          <Text fontWeight="medium">{component.name}</Text>
          {compact && duration && (
            <Text fontSize="xs" color="fg.muted">
              {duration}
            </Text>
          )}
        </Flex>
        {showDetails && component.instructions && (
          <Text whiteSpace="pre-wrap">{component.instructions}</Text>
        )}
        <Flex gap="2" wrap="wrap">
          {targetDefinitions.map(
            ({ key, label }) =>
              targets?.[key] &&
              (!compact || key !== "duration") && (
                <Badge key={key} whiteSpace="normal">
                  {label}{" "}
                  {key === "duration"
                    ? duration
                    : key === "intensity" && targets.intensity?.[1]
                      ? `RPE ${targets.intensity[0] || targets.intensity[1]}–${targets.intensity[1]}`
                      : targets[key]?.filter(Boolean).join(key === "grade" ? " – " : " ")}
                </Badge>
              ),
          )}
        </Flex>
      </Box>
    );
  };

  return (
    <Stack gap="3">
      {!compact && (
        <Text textTransform="capitalize">
          {formatPlannedDuration(
            prescription.plannedDurationMin,
            prescription.plannedDurationMax,
          ) ?? "Duration unspecified"}
          {" · "}
          {formatPlannedRpe(prescription.plannedRpeMin, prescription.plannedRpeMax) ??
            prescription.plannedIntensity ??
            "Intensity unspecified"}
        </Text>
      )}
      {prescription.description && <Text whiteSpace="pre-wrap">{prescription.description}</Text>}
      {!compact && prescription.notes && (
        <Stack gap="1">
          <Heading as="h3" size="sm">
            Programming notes
          </Heading>
          <Text whiteSpace="pre-wrap">{prescription.notes}</Text>
        </Stack>
      )}
      {prescription.components.length > 0 && (
        <Stack gap="2">
          <Flex align="center" justify="space-between" gap="2" wrap="wrap">
            <Heading as="h3" size="sm">
              Components
            </Heading>
            {compact && hasDetails && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                color="teal.fg"
                aria-expanded={detailsOpen}
                aria-controls={componentListId}
                onClick={() => setDetailsOpen((open) => !open)}
              >
                {detailsOpen ? "Hide details" : "Show details"}
                <Box
                  as="span"
                  aria-hidden="true"
                  boxSize="1.5"
                  borderBottomWidth="2px"
                  borderRightWidth="2px"
                  borderColor="currentColor"
                  transform={detailsOpen ? "rotate(225deg)" : "rotate(45deg)"}
                  mb={detailsOpen ? "0" : "0.5"}
                />
              </Button>
            )}
          </Flex>
          <Stack id={componentListId} as="ol" gap="2" ps="5">
            {groupComponents(prescription.components).map(({ routine, entries }) => {
              if (!routine) return renderComponent(entries[0], 0);
              const rounds = new Map<number, typeof entries>();
              for (const entry of entries) {
                const round = entry.routine?.round ?? 1;
                if (!rounds.has(round)) rounds.set(round, []);
                rounds.get(round)?.push(entry);
              }
              return (
                <Box
                  as="li"
                  key={entries[0].key ?? prescription.components.indexOf(entries[0])}
                  listStyleType="none"
                  borderWidth="1px"
                  borderInlineStartWidth="3px"
                  borderColor="teal.muted"
                  borderInlineStartColor="teal.solid"
                  borderRadius="md"
                  bg="teal.subtle"
                >
                  <details open={rounds.size === 1}>
                    <Box
                      as="summary"
                      cursor="pointer"
                      px="3"
                      py="2"
                      color="teal.fg"
                      fontWeight="semibold"
                    >
                      {routine.name}{" "}
                      <Badge colorPalette="teal" ms="1" whiteSpace="normal">
                        Routine · {rounds.size} {rounds.size === 1 ? "round" : "rounds"}
                      </Badge>
                    </Box>
                    <Stack gap="3" px="3" pb="3">
                      {[...rounds].map(([round, components]) => (
                        <Stack key={round} gap="1">
                          {rounds.size > 1 && (
                            <Text fontSize="sm" fontWeight="medium" color="teal.fg">
                              Round {round}
                            </Text>
                          )}
                          <Stack as="ol" ps="5" gap="2">
                            {components.map(renderComponent)}
                          </Stack>
                        </Stack>
                      ))}
                    </Stack>
                  </details>
                </Box>
              );
            })}
          </Stack>
        </Stack>
      )}
      {compact && prescription.notes && (
        <Disclosure label="Programming notes">
          <Text whiteSpace="pre-wrap">{prescription.notes}</Text>
        </Disclosure>
      )}
    </Stack>
  );
};
