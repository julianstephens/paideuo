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

export const samplingCues = (
  protocol: SamplingProtocol,
  component: PrescriptionComponent,
  seconds: number,
): Cue[] => {
  if (protocol.kind === "run_walk") return [];
  const segments = component.targets?.segments ?? [];
  if (protocol.kind === "cycling_4x4") {
    const work: { start: number; duration: number }[] = [];
    let offset = -workOffsetSeconds(component);
    for (const segment of segments) {
      if (segment.type === "work") work.push({ start: offset, duration: segment.duration_seconds });
      offset += segment.duration_seconds;
    }
    const recovery = component.targets?.rest_seconds ?? 180;
    const intervals =
      work.length >= 4
        ? work.slice(0, 4)
        : Array.from({ length: 4 }, (_, index) => ({
            start: index * (240 + recovery),
            duration: 240,
          }));
    return intervals.flatMap(({ start, duration }, index) =>
      [1, 2, 3, 4]
        .filter((minute) => minute * 60 <= duration)
        .map((minute) => ({
          seconds: start + minute * 60,
          bout: index + 1,
          minute,
          power: true,
          talk: false,
        })),
    );
  }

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
