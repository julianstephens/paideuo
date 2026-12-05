import { Box, Heading, Stack, Table, Text } from "@chakra-ui/react";
import type { AerobicReview } from "../calendar/aerobicMeasurements";
import { samplingProtocolLabel } from "../prescriptions/samplingProtocols";

const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const value = (amount: number | null, unit = "") =>
  amount == null ? "—" : number.format(amount) + unit;

export const WeeklyAerobicMeasurements = ({ review }: { review: AerobicReview }) => {
  if (!review.protocols.length) return null;
  return (
    <Stack gap="2">
      <Heading as="h4" size="sm">
        Aerobic measurements
      </Heading>
      <Box overflowX="auto">
        <Table.Root size="sm">
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeader>Protocol</Table.ColumnHeader>
              <Table.ColumnHeader>Logs</Table.ColumnHeader>
              <Table.ColumnHeader>Observations</Table.ColumnHeader>
              <Table.ColumnHeader>Power samples</Table.ColumnHeader>
              <Table.ColumnHeader>Sample mean</Table.ColumnHeader>
              <Table.ColumnHeader>Talk test</Table.ColumnHeader>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {review.protocols.map((group) => (
              <Table.Row key={samplingProtocolLabel(group.protocol)}>
                <Table.Cell>{samplingProtocolLabel(group.protocol)}</Table.Cell>
                <Table.Cell>{group.logs}</Table.Cell>
                <Table.Cell>{group.observations}</Table.Cell>
                <Table.Cell>
                  {group.powerSamples}
                  {group.expectedPowerSamples > 0 ? ` / ${group.expectedPowerSamples}` : ""}
                </Table.Cell>
                <Table.Cell>{value(group.watts, " W")}</Table.Cell>
                <Table.Cell whiteSpace="nowrap">
                  {group.talk.POS} POS · {group.talk.EQ} EQ · {group.talk.NEG} NEG
                </Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table.Root>
      </Box>
      {review.benchmarks.map(({ current, previous }, index) => (
        <Stack gap="1" key={`${current.sessionId}:${index}`}>
          <Text fontWeight="semibold">
            {current.setup.bike} · Resistance {current.setup.resistance} · Target{" "}
            {current.setup.targetRpm} RPM
          </Text>
          <Box overflowX="auto">
            <Table.Root size="sm" aria-label="15-minute benchmark comparison">
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeader>Assessment</Table.ColumnHeader>
                  <Table.ColumnHeader>Sample mean</Table.ColumnHeader>
                  <Table.ColumnHeader>Average heart rate</Table.ColumnHeader>
                  <Table.ColumnHeader>RPE</Table.ColumnHeader>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {[current, ...(previous ? [previous] : [])].map((attempt) => (
                  <Table.Row key={attempt.sessionId}>
                    <Table.Cell>{attempt.date}</Table.Cell>
                    <Table.Cell>{value(attempt.watts, " W")}</Table.Cell>
                    <Table.Cell>{value(attempt.heartRate, " bpm")}</Table.Cell>
                    <Table.Cell>{value(attempt.rpe)}</Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table.Root>
          </Box>
          {!previous && (
            <Text fontSize="sm" color="fg.muted">
              No previous complete benchmark with these settings.
            </Text>
          )}
        </Stack>
      ))}
    </Stack>
  );
};
