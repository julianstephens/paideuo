import { Box, Stack, Table, Text } from "@chakra-ui/react";
import { Disclosure } from "../../components/ui";
import type { PrescriptionComponent } from "../prescriptions/components";
import { samplingProtocolLabel } from "../prescriptions/samplingProtocols";
import { sampleMean, sampleTime, type AerobicLog, type AerobicSample } from "./aerobicMeasurements";

const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const value = (amount?: number | null) => (amount == null ? "—" : number.format(amount));

export const AerobicMeasurementResults = ({
  logs,
  components,
  heartRate,
}: {
  logs: AerobicLog[];
  components?: PrescriptionComponent[];
  heartRate?: (componentKey: string, sample: AerobicSample) => number | null;
}) =>
  logs.length > 0 && (
    <Disclosure label="Aerobic measurements">
      <Stack gap="3">
        {logs.map((log) => {
          const intervals = log.protocol.kind === "cycling_4x4";
          const cycling = log.protocol.kind.startsWith("cycling_");
          const component = components?.find(({ key }) => key === log.componentKey);
          const powerSamples = intervals
            ? log.samples.filter(({ minute }) => minute != null)
            : log.samples;
          return (
            <Stack key={log.componentKey} gap="1">
              <Text fontWeight="semibold">
                {component?.name && `${component.name} · `}
                {samplingProtocolLabel(log.protocol)}
              </Text>
              {cycling && (
                <Text fontSize="sm">
                  Sample mean {value(sampleMean(powerSamples, "watts"))} W ·{" "}
                  {value(sampleMean(log.samples, "rpm"))} RPM
                </Text>
              )}
              {intervals && (
                <Text fontSize="sm">
                  {powerSamples.filter(({ watts }) => watts != null).length}/16 power samples
                  {[1, 2, 3, 4].map((bout) => {
                    const samples = powerSamples.filter((sample) => sample.bout === bout);
                    return ` · Interval ${bout} ${value(sampleMean(samples, "watts"))} W (${samples.filter(({ watts }) => watts != null).length}/4)`;
                  })}
                </Text>
              )}
              {(log.consoleWatts != null || log.consoleRpm != null) && (
                <Text fontSize="sm">
                  Console averages {value(log.consoleWatts)} W · {value(log.consoleRpm)} RPM
                </Text>
              )}
              {log.benchmark && (
                <Text fontSize="sm">
                  {log.benchmark.bike} · Resistance {value(log.benchmark.resistance)} · Target{" "}
                  {value(log.benchmark.targetRpm)} RPM
                </Text>
              )}
              {log.benchmarkSeconds != null && (
                <Text fontSize="sm">
                  Benchmark time {sampleTime(log.benchmarkSeconds)} · RPE {value(log.benchmarkRpe)}
                </Text>
              )}
              {log.samples.length > 0 && (
                <Box overflowX="auto">
                  <Table.Root
                    size="sm"
                    aria-label={`${component?.name ?? "Component"} observations`}
                  >
                    <Table.Header>
                      <Table.Row>
                        <Table.ColumnHeader>Elapsed</Table.ColumnHeader>
                        {(intervals || log.protocol.kind === "run_walk") && (
                          <Table.ColumnHeader>Bout</Table.ColumnHeader>
                        )}
                        {cycling && (
                          <>
                            <Table.ColumnHeader>Watts</Table.ColumnHeader>
                            <Table.ColumnHeader>RPM</Table.ColumnHeader>
                            <Table.ColumnHeader>Resistance</Table.ColumnHeader>
                          </>
                        )}
                        <Table.ColumnHeader>Talk test</Table.ColumnHeader>
                        <Table.ColumnHeader>HR (bpm)</Table.ColumnHeader>
                      </Table.Row>
                    </Table.Header>
                    <Table.Body>
                      {log.samples.map((sample, index) => (
                        <Table.Row key={index}>
                          <Table.Cell>{sampleTime(sample.elapsedSeconds)}</Table.Cell>
                          {(intervals || log.protocol.kind === "run_walk") && (
                            <Table.Cell>
                              {value(sample.bout)}
                              {sample.minute != null && ` · min ${sample.minute}`}
                            </Table.Cell>
                          )}
                          {cycling && (
                            <>
                              <Table.Cell>{value(sample.watts)}</Table.Cell>
                              <Table.Cell>{value(sample.rpm)}</Table.Cell>
                              <Table.Cell>{value(sample.resistance)}</Table.Cell>
                            </>
                          )}
                          <Table.Cell>{sample.talk ?? "—"}</Table.Cell>
                          <Table.Cell>{value(heartRate?.(log.componentKey, sample))}</Table.Cell>
                        </Table.Row>
                      ))}
                    </Table.Body>
                  </Table.Root>
                </Box>
              )}
            </Stack>
          );
        })}
      </Stack>
    </Disclosure>
  );
