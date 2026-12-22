import type { PhasePattern, PhaseTrack } from "./PhasePatternEditor";

// Saved explicit ordering is presentation only. Retain all tracks even when
// reading a legacy draft without an order or adding/removing a track.
export const orderedTracks = (pattern: PhasePattern): PhaseTrack[] => {
  const byKey = new Map(pattern.tracks.map((t) => [t.key, t]));
  const ordered: PhaseTrack[] = [];
  for (const key of pattern.trackOrder ?? []) {
    const track = byKey.get(key);
    if (track) {
      ordered.push(track);
      byKey.delete(key);
    }
  }
  return [...ordered, ...byKey.values()];
};

export const moveTrack = (
  keys: string[],
  source: string,
  target: string,
  after: boolean,
): string[] => {
  if (!source || !target || source === target || !keys.includes(source) || !keys.includes(target))
    return keys;
  const next = keys.filter((key) => key !== source);
  next.splice(next.indexOf(target) + (after ? 1 : 0), 0, source);
  return next.every((key, i) => key === keys[i]) ? keys : next;
};
