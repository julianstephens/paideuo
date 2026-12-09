/* oxlint-disable import/no-commonjs */
/**
 * Select a workout recording without merging samples from independent providers.
 * Freshness is determined against the currently completed workout's exact timing.
 * When both providers are fresh, prefer the direct on-device Health Connect copy.
 * When neither is fresh, retain the historical Health Connect preference, but
 * explicitly return stale=true to the caller.
 */
const stale = (recording, window) =>
  !window ||
  recording.startedAt !== window.startedAt ||
  recording.stoppedAt !== window.stoppedAt;

const select = (local, cloud, window) => {
  const candidates = [local, cloud].filter(Boolean);
  if (!candidates.length) return null;
  const fresh = candidates.find((recording) => !stale(recording, window));
  const recording = fresh ?? candidates[0];
  return { recording, stale: stale(recording, window) };
};

module.exports = { select, stale };
