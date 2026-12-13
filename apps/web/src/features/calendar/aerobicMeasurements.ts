import type { PrescriptionComponent } from "../prescriptions/components";
import type { SamplingKind, SamplingProtocol } from "../prescriptions/samplingProtocols";

export type TalkScore = "POS" | "EQ" | "NEG";
export const talkLabels: Record<TalkScore, string> = {
  POS: "Comfortable",
  EQ: "Uncertain or noticeably uncomfortable",
  NEG: "Uncomfortable",
};

export type AerobicSample = {
  elapsedSeconds: number;
  sectionStartedAt?: number | null;
  cueSeconds?: number | null;
  bout?: number | null;
  phase?: "work" | "recovery";
  minute?: number | null;
  watts?: number | null;
  rpm?: number | null;
  resistance?: number | null;
  talk?: TalkScore | null;
};

export type BenchmarkSetup = { bike: string; resistance: number | null; targetRpm: number | null };

export type AerobicLog = {
  componentKey: string;
  protocol: SamplingProtocol;
  samples: AerobicSample[];
  consoleWatts?: number | null;
  consoleRpm?: number | null;
  benchmark?: BenchmarkSetup | null;
  benchmarkSeconds?: number | null;
  benchmarkRpe?: number | null;
};

export type ObservationEntry = {
  componentKey: string;
  kind: SamplingKind;
  sample: AerobicSample;
  index?: number;
};

export const hasMeasurement = ({ watts, rpm, resistance, talk }: AerobicSample) =>
  watts != null || rpm != null || resistance != null || talk != null;

export const intervalSettingsIndex = (log: AerobicLog, { sample, index }: ObservationEntry) =>
  log.protocol.kind === "cycling_4x4" && sample.bout != null
    ? log.samples.findIndex(
        (other, position) =>
          position !== index &&
          other.bout === sample.bout &&
          (other.rpm != null || other.resistance != null),
      )
    : -1;

export const saveObservationSamples = (log: AerobicLog, entry: ObservationEntry) => {
  const settingsIndex = intervalSettingsIndex(log, entry);
  const { index, sample } = entry;
  const observation = settingsIndex < 0 ? sample : { ...sample, rpm: null, resistance: null };
  const samples = log.samples.map((saved, position) => {
    if (position === index) return observation;
    if (position !== settingsIndex) return saved;
    return {
      ...saved,
      rpm: sample.rpm ?? saved.rpm,
      resistance: sample.resistance ?? saved.resistance,
    };
  });
  if (index == null && hasMeasurement(observation)) samples.push(observation);
  return samples;
};

export type AerobicReview = {
  protocols: {
    protocol: SamplingProtocol;
    logs: number;
    observations: number;
    watts: number | null;
    powerSamples: number;
    expectedPowerSamples: number;
    talk: Record<TalkScore, number>;
  }[];
  benchmarks: { current: BenchmarkResult; previous: BenchmarkResult | null }[];
};

type BenchmarkResult = {
  sessionId: string;
  date: string;
  setup: BenchmarkSetup;
  watts: number | null;
  heartRate: number | null;
  rpe: number | null;
};

type Cue = {
  seconds: number;
  power: boolean;
  talk: boolean;
  bout?: number;
  phase?: "work" | "recovery";
  minute?: number;
};

export const isCycling = (kind: SamplingKind) => kind.startsWith("cycling_");

export const sampleMean = (samples: AerobicSample[], field: "watts" | "rpm") => {
  const recorded = samples.flatMap((sample) => sample[field] ?? []);
  return recorded.length
    ? recorded.reduce((total, value) => total + value, 0) / recorded.length
    : null;
};

export const workOffsetSeconds = (component?: PrescriptionComponent) => {
  let seconds = 0;
  for (const segment of component?.targets?.segments ?? []) {
    if (segment.type !== "warmup") break;
    seconds += segment.duration_seconds;
  }
  return seconds;
};

export const intervalTimeline = (component: PrescriptionComponent, cycling: boolean) => {
  const targets = component.targets;
  const segments = targets?.segments ?? [];
  const workSeconds = targets?.work_seconds || (cycling ? 240 : 0);
  const restSeconds = targets?.rest_seconds ?? (cycling ? 180 : 0);
  const repetitions = Math.min(targets?.repetitions ?? (cycling ? 4 : 0), cycling ? 4 : 360);
  const timeline = segments.some(({ type }) => type === "work")
    ? segments
    : Array.from({ length: workSeconds ? repetitions : 0 }, (_, index) => [
        { type: "work" as const, duration_seconds: workSeconds },
        ...(restSeconds && index < repetitions - 1
          ? [{ type: "recovery" as const, duration_seconds: restSeconds }]
          : []),
      ]).flat();
  let elapsed = timeline === segments ? -workOffsetSeconds(component) : 0;
  let bout = 0;
  const phases: { start: number; end: number; bout: number; phase: "work" | "recovery" }[] = [];
  for (const { type, duration_seconds: duration } of timeline) {
    if (duration <= 0) continue;
    if (type === "work") bout++;
    if (cycling && bout > 4) break;
    if (bout > 0 && (type === "work" || type === "recovery")) {
      phases.push({ start: elapsed, end: elapsed + duration, bout, phase: type });
    }
    elapsed += duration;
  }
  return phases;
};

export const samplingCues = (
  protocol: SamplingProtocol,
  component: PrescriptionComponent,
  seconds: number,
): Cue[] => {
  if (protocol.kind === "run_walk") return [];
  if (protocol.kind === "cycling_4x4" || protocol.kind === "walking_intervals") {
    const cycling = protocol.kind === "cycling_4x4";
    const phases = intervalTimeline(component, cycling);
    if (!cycling) {
      return phases.map(({ end, bout, phase }) => ({
        seconds: end,
        bout,
        phase,
        power: false,
        talk: true,
      }));
    }
    return phases.flatMap(({ start, end, bout, phase }) =>
      phase === "work"
        ? Array.from({ length: Math.min(4, Math.floor((end - start) / 60)) }, (_, index) => ({
            seconds: start + (index + 1) * 60,
            bout,
            minute: index + 1,
            power: true,
            talk: false,
          }))
        : [],
    );
  }

  const segments = component.targets?.segments ?? [];
  const benchmark = protocol.kind === "cycling_benchmark";
  const walking = protocol.kind === "walking";
  const step = benchmark
    ? 60
    : 60 *
      (protocol.kind === "cycling_endurance" ? 10 : walking ? (protocol.intervalMinutes ?? 10) : 5);
  const workEnd = segments.findIndex(({ type }) => type === "cooldown");
  const end =
    workEnd >= 0
      ? segments.slice(0, workEnd).reduce((sum, segment) => sum + segment.duration_seconds, 0) -
        workOffsetSeconds(component)
      : 21600;
  const count = Math.max(
    0,
    Math.floor(Math.min(seconds + 600, benchmark ? Math.min(900, end) : end, 21600) / step),
  );
  return Array.from({ length: count }, (_, index) => {
    const elapsed = (index + 1) * step;
    return {
      seconds: elapsed,
      power: !walking && (!benchmark || elapsed % 180 === 0),
      talk: !benchmark || elapsed % 300 === 0,
    };
  }).filter(({ power, talk }) => power || talk);
};

export const sampleTime = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
