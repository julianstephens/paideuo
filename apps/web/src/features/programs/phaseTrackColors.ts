// Shared timeline and microcycle palette. Explicit canonical track colors take precedence.
import { webDarkPalette } from "../../app/webPalette.ts";
import {
  programTrackForLocal,
  type StructuralModel,
  type TrackColorId,
} from "./structuralWorkspaceModel.ts";
type TrackColor = { id: string; light: string; dark: string; accent: string; darkAccent: string };
const colors = [
  {
    id: "teal",
    light: "#D5EEE8",
    dark: webDarkPalette.track.teal,
    accent: "#176F65",
    darkAccent: webDarkPalette.accent.text,
  },
  {
    id: "indigo",
    light: "#E1E6F6",
    dark: webDarkPalette.track.indigo,
    accent: "#465BA2",
    darkAccent: "#A9B9F4",
  },
  {
    id: "amber",
    light: "#F6E9CE",
    dark: webDarkPalette.track.amber,
    accent: "#8C5C15",
    darkAccent: webDarkPalette.status.warning,
  },
  {
    id: "violet",
    light: "#EDE1F5",
    dark: webDarkPalette.track.violet,
    accent: "#79519B",
    darkAccent: "#D5A9F0",
  },
  {
    id: "green",
    light: "#E1EED5",
    dark: webDarkPalette.track.green,
    accent: "#46752D",
    darkAccent: "#B0D98F",
  },
  { id: "rose", light: "#F5DFE6", dark: "#50333F", accent: "#A14666", darkAccent: "#F1A4BD" },
  { id: "blue", light: "#DceCF8", dark: "#29465B", accent: "#286B9C", darkAccent: "#9CCBF1" },
  { id: "coral", light: "#F9E3D9", dark: "#56382F", accent: "#A65032", darkAccent: "#F3AB8F" },
  { id: "lime", light: "#EDF0CF", dark: "#44482A", accent: "#6B741E", darkAccent: "#D1D782" },
] as const satisfies readonly TrackColor[];
export const unassignedColor: TrackColor = {
  id: "neutral",
  light: "#E7E9EC",
  dark: webDarkPalette.track.neutral,
  accent: "#56636C",
  darkAccent: webDarkPalette.text.secondary,
};
const normalize = (name: string) => name.trim().toLowerCase();
const preferred = (name: string) =>
  /climb|boulder/.test(name)
    ? 0
    : /strength|fingerboard|hangboard/.test(name)
      ? 1
      : /condition|aerobic|cardio|endurance/.test(name)
        ? 2
        : undefined;
export const trackColorMap = (names: string[]): Map<string, TrackColor> => {
  const unique = [...new Set(names.map(normalize).filter(Boolean))].sort();
  const result = new Map<string, TrackColor>(),
    used = new Set<number>();
  // Reserve the mockup's three category colors before assigning custom colors.
  const categoryNames = ["climbing", "strength", "conditioning"];
  for (const name of [...unique].sort(
    (a, b) => Number(categoryNames.includes(b)) - Number(categoryNames.includes(a)),
  )) {
    const index = preferred(name);
    if (index !== undefined && !used.has(index)) {
      result.set(name, colors[index]);
      used.add(index);
    }
  }
  for (const name of unique) {
    if (result.has(name)) continue;
    const order = [3, 4, 5, 6, 7, 8, 0, 1, 2];
    const index =
      order.find((i) => !used.has(i)) ?? order[(result.size - colors.length) % order.length];
    result.set(name, colors[index]);
    used.add(index);
  }
  return result;
};
export const colorForTrack = (palette: Map<string, TrackColor>, name: string) =>
  palette.get(normalize(name)) ?? unassignedColor;

export const trainingTrackColors = [
  ...colors.slice(0, 5),
  unassignedColor,
] as readonly (TrackColor & { id: TrackColorId })[];
export const colorById = (id?: string) => trainingTrackColors.find((c) => c.id === id);
export const canonicalTrackColor = (
  model: StructuralModel,
  palette: Map<string, TrackColor>,
  identity: string,
  name: string,
) => {
  const track =
    model.planning?.trainingTracks?.find((t) => t.key === identity) ??
    programTrackForLocal(model, identity);
  return colorById(track?.color) ?? colorForTrack(palette, name);
};
export const suggestedTrackColor = (name: string): TrackColorId => {
  const id = colorForTrack(trackColorMap([name]), name).id;
  return (colorById(id)?.id ?? "neutral") as TrackColorId;
};

// Phase bands describe chronological groups, not training tracks. Derive their
// colors from the full ordered program so paging never changes a phase color.
export const phaseBandColor = (phaseOrder: string[], key: string) => {
  const index = phaseOrder.indexOf(key);
  return index < 0 ? unassignedColor : colors[index % colors.length];
};
