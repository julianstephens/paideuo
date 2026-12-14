export const samplingProtocolLabels = {
  cycling_continuous: "Short continuous cycling",
  cycling_endurance: "Long endurance cycling",
  cycling_benchmark: "15-minute cycling benchmark",
  cycling_4x4: "Cycling work intervals",
  walking: "Outdoor walking",
  walking_intervals: "Uphill walking intervals",
  run_walk: "Run-walk",
} as const;

export type SamplingKind = keyof typeof samplingProtocolLabels;
export type CueMeasurement = "watts" | "talk";
export type SamplingProtocol = {
  kind: SamplingKind;
  intervalMinutes?: 5 | 10;
  requiredCueMeasurements?: CueMeasurement[];
};
export const supportedCueMeasurements = (kind: SamplingKind): CueMeasurement[] =>
  kind === "run_walk"
    ? []
    : kind === "cycling_4x4"
      ? ["watts"]
      : kind.startsWith("cycling_")
        ? ["watts", "talk"]
        : ["talk"];

const baseProtocolLabel = (protocol: SamplingProtocol) =>
  protocol.kind === "walking"
    ? `${samplingProtocolLabels.walking} · every ${protocol.intervalMinutes ?? 10} min`
    : samplingProtocolLabels[protocol.kind];

export const samplingProtocolLabel = (protocol: SamplingProtocol) =>
  baseProtocolLabel(protocol) +
  (protocol.requiredCueMeasurements?.length
    ? " · Required cues: " + protocol.requiredCueMeasurements.join(", ")
    : "");
