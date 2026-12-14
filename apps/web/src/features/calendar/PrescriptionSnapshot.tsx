import { samplingProtocolLabel } from "../prescriptions/samplingProtocols";
import { Badge, Box, Button, Flex, Heading, Stack, Text } from "@chakra-ui/react";
import { useId, useState } from "react";
import { Disclosure } from "../../components/ui";
import { componentDraft, measurementLabels, targetDefinitions } from "../prescriptions/components";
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
    ({ instructions, targets }) =>
      instructions.trim() ||
      Object.keys(targets ?? {}).some((key) => key !== "sets" && key !== "reps"),
  );
  const showDetails = !compact || detailsOpen;

  const renderComponent = (component: SessionSnapshot["components"][number]) => {
    const duration = formatPlannedDuration(component.durationMin, component.durationMax);
    const targets = showDetails ? componentDraft(0, component).targets : undefined;
    const sets = component.targets?.sets;
    const reps = component.targets?.reps?.trim();
    const dosage = [
      sets != null && reps
        ? `${sets} × ${reps}`
        : sets != null
          ? `${sets} sets`
          : reps && `${reps} reps`,
      duration,
    ]
      .filter(Boolean)
      .join(" · ");
    const fontSize = compact || component.routine ? "sm" : undefined;
    return (
      <Box
        as="li"
        key={component.key ?? prescription.components.indexOf(component)}
        px="3"
        py="1.5"
      >
        <Flex gapX="3" gapY="0" wrap="wrap" align="baseline" justify="space-between">
          <Text
            fontSize={fontSize}
            fontWeight={component.routine ? "normal" : "medium"}
            overflowWrap="anywhere"
          >
            {component.name}
          </Text>
          {dosage && (
            <Text fontSize="xs" color="fg.muted" fontVariantNumeric="tabular-nums">
              {dosage}
            </Text>
          )}
        </Flex>
        {showDetails && component.instructions.trim() && (
          <Text fontSize="sm" color="fg.muted" whiteSpace="pre-wrap" mt="1">
            {component.instructions}
          </Text>
        )}
        <Flex
          gap="1"
          wrap="wrap"
          css={{ "&:not(:empty)": { marginTop: "var(--chakra-spacing-1)" } }}
        >
          {component.samplingProtocol && (
            <Badge>{samplingProtocolLabel(component.samplingProtocol)}</Badge>
          )}
          {showDetails && !!component.targets?.requiredMeasurements?.length && (
            <Badge whiteSpace="normal">
              Required records:{" "}
              {component.targets.requiredMeasurements
                .map((field) => measurementLabels[field])
                .join(", ")}
            </Badge>
          )}
          {targetDefinitions.map(
            ({ key, label }) =>
              targets?.[key] &&
              key !== "duration" &&
              key !== "sets" &&
              key !== "reps" && (
                <Badge key={key} whiteSpace="normal">
                  {label}{" "}
                  {key === "intensity" && targets.intensity?.[1]
                    ? `RPE ${targets.intensity[0] || targets.intensity[1]}–${targets.intensity[1]}`
                    : targets[key]?.filter(Boolean).join(key === "grade" ? " – " : " ")}
                  {(key === "rest_seconds" || key === "work_seconds") && " s"}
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
      {!!prescription.requiredMeasurements?.length && (
        <Text fontSize="sm">
          Required session records:{" "}
          {prescription.requiredMeasurements
            .map((field) => (field === "duration" ? "Actual duration" : "Session RPE"))
            .join(", ")}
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
        <Stack gap="1">
          <Flex align="center" justify="space-between" gap="2" wrap="wrap">
            <Heading as="h3" size="sm">
              Components
            </Heading>
            {compact && hasDetails && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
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
          <Stack
            id={componentListId}
            as="ol"
            role="list"
            gap="0"
            ps="0"
            listStyleType="none"
            borderWidth="1px"
            borderColor="border.subtle"
            borderRadius="md"
            divideY="1px"
            divideColor="border.subtle"
          >
            {groupComponents(prescription.components).map(({ routine, entries }) => {
              if (!routine) return renderComponent(entries[0]);
              const rounds = new Map<number, typeof entries>();
              for (const entry of entries) {
                const round = entry.routine?.round ?? 1;
                if (!rounds.has(round)) rounds.set(round, []);
                rounds.get(round)?.push(entry);
              }
              const roundEntries = [...rounds];
              const roundSignature = (components: typeof entries) =>
                JSON.stringify(
                  components.map(
                    ({
                      name,
                      instructions,
                      durationMin,
                      durationMax,
                      targets,
                      optional,
                      classification,
                    }) => [
                      name,
                      instructions,
                      durationMin,
                      durationMax,
                      targets,
                      optional,
                      classification,
                    ],
                  ),
                );
              const firstRoundSignature = roundSignature(roundEntries[0][1]);
              const sameExercises = roundEntries.every(
                ([, components]) => roundSignature(components) === firstRoundSignature,
              );
              return (
                <Box
                  as="li"
                  key={entries[0].key ?? prescription.components.indexOf(entries[0])}
                  listStyleType="none"
                  css={{
                    "& > details[open] > summary > [data-chevron]": { transform: "rotate(45deg)" },
                  }}
                >
                  <details open={compact || rounds.size === 1}>
                    <Flex
                      as="summary"
                      align="center"
                      gap="2"
                      cursor="pointer"
                      px="3"
                      py="1.5"
                      bg="bg.subtle"
                      fontSize="sm"
                      fontWeight="semibold"
                      css={{ "&::-webkit-details-marker": { display: "none" } }}
                    >
                      <Box
                        as="span"
                        aria-hidden="true"
                        data-chevron=""
                        alignSelf="center"
                        boxSize="1.5"
                        flexShrink={0}
                        borderBottomWidth="1px"
                        borderRightWidth="1px"
                        borderColor="fg.muted"
                        transform="rotate(-45deg)"
                      />
                      <Text as="span" flex="1" overflowWrap="anywhere">
                        {routine.name}
                      </Text>
                      <Text
                        as="span"
                        fontSize="xs"
                        fontWeight="normal"
                        color="fg.muted"
                        whiteSpace="nowrap"
                      >
                        {rounds.size} {rounds.size === 1 ? "round" : "rounds"}
                      </Text>
                    </Flex>
                    <Stack gap="0" divideY="1px" divideColor="border.subtle">
                      {(sameExercises ? roundEntries.slice(0, 1) : roundEntries).map(
                        ([round, components]) => (
                          <Box key={round} ps="3">
                            {!sameExercises && (
                              <Text
                                px="3"
                                pt="1.5"
                                fontSize="xs"
                                fontWeight="medium"
                                color="fg.muted"
                              >
                                Round {round}
                              </Text>
                            )}
                            <Stack as="ol" role="list" listStyleType="none" ps="0" gap="0">
                              {components.map(renderComponent)}
                            </Stack>
                          </Box>
                        ),
                      )}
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
