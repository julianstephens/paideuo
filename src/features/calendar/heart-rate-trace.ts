import type { WorkoutTiming } from "./WorkoutTimer";

type Sample = readonly [timestamp: number, bpm: number];

export type HeartRateRecording = {
  startedAt: number;
  stoppedAt: number;
  syncedAt: number;
  exerciseId?: string;
  stale: boolean;
  series: {
    source: { id?: string; platform?: string; app?: string; device?: string };
    samples: Sample[];
  }[];
};

export type HeartRatePoint = {
  elapsed: number;
  bpm: number | null;
  isolated?: boolean;
};

const gapMs = 5000;
const bucketCount = 600;

export const defaultHeartRateSource = (series: HeartRateRecording["series"]) =>
  series.reduce((best, candidate, index) => {
    return candidate.samples.length > series[best].samples.length ? index : best;
  }, 0);

export const summarizeHeartRate = (samples: Sample[], start: number, stop: number) => {
  let count = 0;
  let total = 0;
  let peak = 0;
  for (const [time, bpm] of samples) {
    if (time < start) continue;
    if (time >= stop) break;
    count++;
    total += bpm;
    peak = Math.max(peak, bpm);
  }
  return count ? { count, average: total / count, peak } : null;
};

export const recordingSections = (
  recording: HeartRateRecording,
  timing: WorkoutTiming | undefined,
) =>
  !recording.stale &&
  timing?.startedAt === recording.startedAt &&
  timing.stoppedAt === recording.stoppedAt
    ? timing.sections
    : [];

type AnalysisSection = { label: string; startedAt: number; stoppedAt: number };

export const sectionHeartRates = (samples: Sample[], sections: AnalysisSection[]) => {
  let index = 0;
  return sections.map((section) => {
    while (index < samples.length && samples[index][0] < section.startedAt) index++;
    const start = index;
    while (index < samples.length && samples[index][0] < section.stoppedAt) index++;
    let covered = 0;
    for (let pair = Math.max(0, start - 1); pair < index && pair + 1 < samples.length; pair++) {
      const from = samples[pair][0];
      const to = samples[pair + 1][0];
      if (to - from <= gapMs) {
        covered += Math.max(0, Math.min(to, section.stoppedAt) - Math.max(from, section.startedAt));
      }
    }
    return {
      section,
      stats: summarizeHeartRate(samples.slice(start, index), section.startedAt, section.stoppedAt),
      coverage:
        section.stoppedAt > section.startedAt
          ? covered / (section.stoppedAt - section.startedAt)
          : 0,
    };
  });
};

export type ComponentRange = {
  componentKey: string;
  startOffsetMs: number;
  endOffsetMs: number;
};

export type RecordingBasis = { startedAt: number; stoppedAt: number; exerciseId: string | null };

export type ComponentRangeState = {
  basis: RecordingBasis;
  current: boolean;
  components: { key: string; name: string }[];
  saved: {
    basis: RecordingBasis;
    revision: string;
    ranges: ComponentRange[];
    stale: boolean;
  } | null;
};

export const sameRecordingBasis = (basis: RecordingBasis, recording: HeartRateRecording) =>
  basis.startedAt === recording.startedAt &&
  basis.stoppedAt === recording.stoppedAt &&
  basis.exerciseId === (recording.exerciseId ?? null);

export const componentSections = (state: ComponentRangeState): AnalysisSection[] => {
  const labels = new Map(state.components.map(({ key, name }) => [key, name]));
  return (state.saved?.ranges ?? []).flatMap(({ componentKey, startOffsetMs, endOffsetMs }) => {
    const label = labels.get(componentKey);
    return label === undefined
      ? []
      : [
          {
            startedAt: state.basis.startedAt + startOffsetMs,
            stoppedAt: state.basis.startedAt + endOffsetMs,
            label,
          },
        ];
  });
};

export const parseRangeOffset = (input: string) => {
  const match = /^(\d+):([0-5]\d)(?:\.(\d{1,3}))?$/.exec(input.trim());
  if (!match) return null;
  const time =
    Number(match[1]) * 60000 + Number(match[2]) * 1000 + Number((match[3] ?? "").padEnd(3, "0"));
  return Number.isSafeInteger(time) ? time : null;
};

export const formatRangeOffset = (ms: number) => {
  const seconds = Math.floor(ms / 1000);
  const millis = ms % 1000;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}${millis ? "." + String(millis).padStart(3, "0") : ""}`;
};

export const heartRateTrace = (
  samples: Sample[],
  start: number,
  stop: number,
): HeartRatePoint[] => {
  const points: HeartRatePoint[] = [];
  const bucketWidth = (stop - start) / bucketCount;
  let first = 0;
  while (first < samples.length) {
    let end = first + 1;
    while (end < samples.length && samples[end][0] - samples[end - 1][0] <= gapMs) end++;
    if (first > 0) {
      points.push({ elapsed: (samples[first - 1][0] + samples[first][0]) / 2 - start, bpm: null });
    }
    let index = first;
    while (index < end) {
      const bucket = Math.floor((samples[index][0] - start) / bucketWidth);
      const startIndex = index;
      let min = index;
      let max = index;
      index++;
      while (index < end && Math.floor((samples[index][0] - start) / bucketWidth) === bucket) {
        if (samples[index][1] < samples[min][1]) min = index;
        if (samples[index][1] > samples[max][1]) max = index;
        index++;
      }
      for (const kept of [...new Set([startIndex, min, max, index - 1])].sort((a, b) => a - b)) {
        const [time, bpm] = samples[kept];
        points.push({ elapsed: time - start, bpm, isolated: end - first === 1 });
      }
    }
    first = end;
  }
  return points;
};

export const nearestHeartRate = (samples: Sample[], timestamp: number) => {
  let low = 0;
  let high = samples.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (samples[middle][0] < timestamp) low = middle + 1;
    else high = middle;
  }
  const before = samples[low - 1];
  const after = samples[low];
  const nearest =
    before && (!after || timestamp - before[0] <= after[0] - timestamp) ? before : after;
  return nearest && Math.abs(nearest[0] - timestamp) <= gapMs ? nearest[1] : null;
};
