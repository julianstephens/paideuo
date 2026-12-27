import { Flex, Grid, Heading, Link, Stack, Text } from "@chakra-ui/react";
import { Link as RouterLink } from "react-router";
import { Disclosure, Notice, Panel } from "../../components/ui";
import { sessionCalendarUrl } from "../calendar/session-links";
import type { ComponentAdherence as Evidence } from "../compliance/metrics";

const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const rate = (value: number | null) => (value === null ? "—" : number.format(value * 100) + "%");
const statusLabels = {
  completed_as_prescribed: "As prescribed",
  modified: "Modified",
  skipped: "Skipped",
  unresolved: "Unresolved",
  unknown: "Unknown",
} satisfies Record<Evidence["sources"][number]["components"][number]["status"], string>;

export const ComponentAdherence = ({ evidence }: { evidence?: Evidence }) => (
  <Panel as="section" p="3" gap="3" aria-label="Component adherence and participation">
    <Heading as="h2" size="sm">
      Component adherence and participation
    </Heading>
    {!evidence ? (
      <Notice>Component status coverage is unavailable for this report.</Notice>
    ) : (
      <>
        {!evidence.scheduled ? (
          <Notice>No required components in this period.</Notice>
        ) : (
          <>
            <Grid templateColumns="repeat(3, minmax(0,1fr))" gap="2">
              {[
                {
                  label: "Participation",
                  value: evidence.participation,
                  count: evidence.completedAsPrescribed + evidence.modified,
                  of: evidence.resolved,
                },
                {
                  label: "Adherence",
                  value: evidence.adherence,
                  count: evidence.completedAsPrescribed,
                  of: evidence.resolved,
                },
                {
                  label: "Status coverage",
                  value: evidence.statusCoverage,
                  count: evidence.declared,
                  of: evidence.due,
                },
              ].map((item) => (
                <Stack key={item.label} gap="0">
                  <Text fontSize="xs" color="fg.muted">
                    {item.label}
                  </Text>
                  <Heading size="lg">{rate(item.value)}</Heading>
                  <Text fontSize="xs" color="fg.muted">
                    {item.count}/{item.of}
                  </Text>
                </Stack>
              ))}
            </Grid>
            <Text fontSize="xs" color="fg.muted">
              {evidence.resolved} resolved · {evidence.unresolved} explicitly unresolved ·{" "}
              {evidence.unknown} unknown · {evidence.notDue} not due
            </Text>
            {evidence.unknown > 0 && (
              <Text fontSize="xs" color="fg.muted">
                Unknown includes legacy records with no declared component outcome.
              </Text>
            )}
            {!evidence.resolved && (
              <Notice>No explicitly resolved required components in this period.</Notice>
            )}
            <Stack gap="2">
              {evidence.groups.map((group) => (
                <Stack key={group.name} gap="0" borderTopWidth="1px" pt="2">
                  <Flex justify="space-between" gap="2" align="baseline" wrap="wrap">
                    <Text fontSize="sm" fontWeight="medium" textTransform="capitalize">
                      {group.name}
                    </Text>
                    <Text fontSize="xs" fontVariantNumeric="tabular-nums" color="fg.muted">
                      {rate(group.participation)} participation · {rate(group.adherence)} adherence
                    </Text>
                  </Flex>
                  <Text fontSize="xs" color="fg.muted">
                    {group.declared}/{group.due} declared · {group.completedAsPrescribed} as
                    prescribed · {group.modified} modified · {group.skipped} skipped
                  </Text>
                  <Text fontSize="xs" color="fg.muted">
                    {group.unresolved} unresolved · {group.unknown} unknown · {group.notDue} not due
                  </Text>
                </Stack>
              ))}
            </Stack>
            {evidence.sources.length > 0 && (
              <Disclosure label={`Source workouts (${evidence.sources.length})`}>
                <Stack gap="2">
                  {evidence.sources.map((source) => (
                    <Stack key={source.sessionId} gap="0" borderBottomWidth="1px" pb="2">
                      <Link asChild variant="underline" fontSize="sm">
                        <RouterLink to={sessionCalendarUrl(source.date, source.sessionId)}>
                          {source.title} · {source.date}
                        </RouterLink>
                      </Link>
                      {source.components.map((component) => (
                        <Flex
                          key={component.position}
                          justify="space-between"
                          gap="2"
                          fontSize="xs"
                        >
                          <Text>{component.name}</Text>
                          <Text color="fg.muted">{statusLabels[component.status]}</Text>
                        </Flex>
                      ))}
                    </Stack>
                  ))}
                </Stack>
              </Disclosure>
            )}
            <Disclosure label="How these rates are calculated">
              <Text fontSize="xs" color="fg.muted">
                Participation counts as-prescribed and modified outcomes; adherence counts only
                as-prescribed outcomes. Both divide by explicitly resolved required components,
                including explicit skips. Status coverage divides all declarations (including
                unresolved) by required components in completed, skipped or past-due workouts.
                Today's planned and future workouts are not due. Rest and optional work are
                excluded; a workout's status or measurements do not imply component outcomes.
              </Text>
            </Disclosure>
          </>
        )}
      </>
    )}
  </Panel>
);
