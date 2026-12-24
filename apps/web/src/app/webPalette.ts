// Figma: Paideuo / Web · True black (node 273:1092).
// Keep the app's dark surfaces, semantic states and canonical track colors in
// one palette. Light mode is defined separately by the Chakra semantic tokens.
export const webDarkPalette = {
  surface: {
    canvas: "#000000",
    chrome: "#0b0c0d",
    panel: "#111214",
    inset: "#1b1d20",
    input: "#0b0c0d",
    emptyCell: "#0b0c0d",
    rest: "#25272b",
    backdrop: "#000000",
  },
  border: { default: "#30343a", control: "#8b9eb5" },
  text: {
    primary: "#f2f5f7",
    secondary: "#aebaca",
    muted: "#8c98a7",
    disabled: "#77828e",
    onAccent: "#000000",
  },
  accent: { solid: "#70e5ce", text: "#91ecdb", subtle: "#203d3b" },
  track: {
    teal: "#21433d",
    indigo: "#343e5d",
    amber: "#51432c",
    violet: "#4c3b54",
    green: "#46604a",
    neutral: "#35383e",
  },
  status: {
    warning: "#f5cd80",
    warningSurface: "#3c3021",
    danger: "#ff9894",
    dangerSurface: "#492e35",
    infoSurface: "#203b51",
  },
  data: { blue: "#7fafe1", cyan: "#79bbd4", indigo: "#8a9bcd" },
} as const;
