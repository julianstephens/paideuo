import assert from "node:assert/strict";
import test from "node:test";
import { theme } from "../../app/theme.ts";
import { webDarkPalette } from "../../app/webPalette.ts";
import { colorById, trainingTrackColors } from "./phaseTrackColors.ts";

const conditions = (name) => theme.tokens.getByName("colors." + name)?.extensions.conditions;
const dark = (name) => conditions(name)?._dark;
const light = (name) => conditions(name)?._light;

test("web theme follows the true-black Figma surface, control, text and accent tokens", () => {
  const expected = {
    "bg.canvas": "#000000",
    "bg.chrome": "#0b0c0d",
    "bg.panel": "#111214",
    "bg.inset": "#1b1d20",
    "bg.input": "#0b0c0d",
    "bg.emptyCell": "#0b0c0d",
    "bg.rest": "#25272b",
    "bg.backdrop": "#000000c7",
    border: "#30343a",
    "border.control": "#8b9eb5",
    fg: "#f2f5f7",
    "fg.onTrack": "#ffffff",
    "fg.muted": "#aebaca",
    "fg.subtle": "#8c98a7",
    "fg.disabled": "#77828e",
    "teal.solid": "#70e5ce",
    "teal.contrast": "#000000",
    "teal.fg": "#91ecdb",
    "teal.subtle": "#203d3b",
    focusRing: "#70e5ce",
    "fg.error": "#ff9894",
    "red.subtle": "#492e35",
    "fg.warning": "#f5cd80",
    "orange.subtle": "#3c3021",
    "blue.subtle": "#203b51",
  };
  for (const [name, value] of Object.entries(expected)) {
    assert.equal(dark(name), value, name);
  }
  assert.equal(conditions("authoring.panel"), undefined, "no second authoring surface palette");
  assert.equal(light("bg.canvas"), "#f3f5f7");
  assert.equal(light("bg.panel"), "#ffffff");
  assert.equal(light("bg.input"), "transparent");
  assert.equal(light("teal.solid"), "#08665e");
  assert.equal(light("teal.contrast"), "#ffffff");
  assert.equal(light("fg.onTrack"), "#161b23");
});

test("shared form and modal recipes consume the same semantic tokens", () => {
  for (const name of ["input", "textarea"]) {
    const recipe = theme.getRecipe(name);
    assert.equal(recipe.variants.variant.outline.bg, "bg.input");
    assert.equal(recipe.variants.variant.outline.borderColor, "border.control");
    assert.equal(recipe.base._invalid.borderColor, "var(--error-color)");
  }
  const select = theme.getSlotRecipe("nativeSelect");
  assert.equal(select.variants.variant.outline.field.bg, "bg.input");
  assert.equal(select.variants.variant.outline.field.borderColor, "border.control");
  for (const name of ["drawer", "dialog"]) {
    const recipe = theme.getSlotRecipe(name);
    assert.equal(recipe.base.backdrop.bg, "bg.backdrop");
    assert.equal(recipe.base.content.bg, "bg.panel");
  }
});

test("canonical track IDs retain their revised Figma colors with readable text", () => {
  assert.deepEqual(
    trainingTrackColors.map((c) => c.id),
    ["teal", "indigo", "amber", "violet", "green", "neutral"],
  );
  const luminance = (hex) =>
    [1, 3, 5]
      .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((s) => (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4))
      .reduce((sum, s, i) => sum + s * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a, b) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  for (const c of trainingTrackColors) {
    assert.equal(colorById(c.id).dark, webDarkPalette.track[c.id]);
    assert.ok(contrast(dark("fg.onTrack"), c.dark) >= 4.5, c.id);
    assert.ok(contrast(light("fg.onTrack"), c.light) >= 4.5, c.id);
  }
  assert.ok(contrast(webDarkPalette.text.onAccent, webDarkPalette.accent.solid) >= 4.5);
  assert.ok(contrast(webDarkPalette.text.secondary, webDarkPalette.surface.panel) >= 4.5);
  assert.ok(contrast(webDarkPalette.status.warning, webDarkPalette.status.warningSurface) >= 4.5);
  assert.ok(contrast(webDarkPalette.status.danger, webDarkPalette.status.dangerSurface) >= 4.5);
});
