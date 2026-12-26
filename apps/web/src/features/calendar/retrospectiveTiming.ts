import type { WorkoutTiming } from "./WorkoutTimer";

const minute = 60_000;
const maximumWindow = 6 * 60 * minute;

const localValue = (timestamp: number) => {
  const date = new Date(timestamp);
  return new Date(timestamp - date.getTimezoneOffset() * minute).toISOString().slice(0, 16);
};

const parseLocal = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) && timestamp > 0 && localValue(timestamp) === value
    ? timestamp
    : null;
};

export const retrospectiveTiming = (
  start: string,
  end: string,
  duration: string,
  now = Date.now(),
  unchangedActiveMs?: number,
): { timing?: WorkoutTiming; error?: string } => {
  if (!start && !end) return {};
  const startedAt = parseLocal(start);
  const stoppedAt = parseLocal(end);
  if (startedAt === null || stoppedAt === null)
    return { error: "Enter both valid actual workout times." };
  if (stoppedAt <= startedAt || stoppedAt > now)
    return { error: "The workout must end after it starts and not in the future." };
  if (stoppedAt - startedAt > maximumWindow)
    return { error: "Heart-rate sync supports workout windows of up to six hours." };
  const minutes = duration === "" ? null : Number(duration);
  const activeMs = minutes === null ? undefined : (unchangedActiveMs ?? minutes * minute);
  if (
    minutes !== null &&
    (!Number.isSafeInteger(minutes) ||
      minutes < 0 ||
      activeMs === undefined ||
      !Number.isSafeInteger(activeMs) ||
      activeMs < 0 ||
      activeMs > stoppedAt - startedAt)
  )
    return {
      error:
        "Training duration must fit within the actual workout window. Clear it to use elapsed time.",
    };
  return {
    timing: {
      startedAt,
      stoppedAt,
      ...(activeMs !== undefined ? { activeDurationMs: activeMs } : {}),
      sections: [],
    },
  };
};
