export const samplingProtocolLabels = {
  cycling_continuous: "Short continuous cycling",
  cycling_endurance: "Long endurance cycling",
  cycling_benchmark: "15-minute cycling benchmark",
  cycling_4x4: "Norwegian 4×4",
  walking: "Outdoor walking",
  run_walk: "Run-walk",
} as const;

export type SamplingKind = keyof typeof samplingProtocolLabels;
export type SamplingProtocol = { kind: SamplingKind; intervalMinutes?: 5 | 10 };

export const samplingProtocolLabel = (protocol: SamplingProtocol) =>
  protocol.kind === "walking"
    ? `${samplingProtocolLabels.walking} · every ${protocol.intervalMinutes ?? 10} min`
    : samplingProtocolLabels[protocol.kind];
