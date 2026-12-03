import type { WorkoutTiming } from "./WorkoutTimer";

type Sample = readonly [timestamp: number, bpm: number];

export type HeartRateRecording = {
  startedAt: number;
  stoppedAt: number;
  syncedAt: number;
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

export const sectionHeartRates = (samples: Sample[], sections: WorkoutTiming["sections"]) => {
  let index = 0;
  return sections.map((section) => {
    while (index < samples.length && samples[index][0] < section.startedAt) index++;
    const start = index;
    while (index < samples.length && samples[index][0] < section.stoppedAt) index++;
    return {
      section,
      stats: summarizeHeartRate(samples.slice(start, index), section.startedAt, section.stoppedAt),
    };
  });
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
