import {
  createSystem,
  defaultConfig,
  defineConfig,
  defineRecipe,
  defineSlotRecipe,
} from "@chakra-ui/react";
import { dialogAnatomy, drawerAnatomy } from "@chakra-ui/react/anatomy";
import { webDarkPalette as dark } from "./webPalette.ts";

const fieldTextSize = "md";

const color = (light: string, dark: string) => ({
  value: { base: light, _light: light, _dark: dark },
});

export const theme = createSystem(
  defaultConfig,
  defineConfig({
    globalCss: {
      html: { colorPalette: "teal", bg: "bg.canvas" },
      body: { bg: "bg.canvas", color: "fg", fontVariantNumeric: "tabular-nums" },
      "button:focus-visible": {
        outline: "2px solid",
        outlineColor: "focusRing",
        outlineOffset: "2px",
      },
      "*": { focusRingColor: "focusRing" },
      "a:focus-visible, summary:focus-visible, [tabindex]:focus-visible": {
        outline: "2px solid",
        outlineColor: "focusRing",
        outlineOffset: "2px",
      },
      "main a": { color: "teal.fg", overflowWrap: "anywhere" },
    },
    theme: {
      tokens: {
        radii: {
          sm: { value: "0.1875rem" },
          md: { value: "0.25rem" },
          lg: { value: "0.3125rem" },
          xl: { value: "0.375rem" },
          "2xl": { value: "0.5rem" },
        },
        fonts: {
          heading: { value: "system-ui, sans-serif" },
          body: { value: "system-ui, sans-serif" },
        },
      },
      semanticTokens: {
        colors: {
          bg: {
            DEFAULT: color("#ffffff", dark.surface.panel),
            canvas: color("#f3f5f7", dark.surface.canvas),
            panel: color("#ffffff", dark.surface.panel),
            chrome: color("#ffffff", dark.surface.chrome),
            inset: color("#eaedf1", dark.surface.inset),
            input: color("transparent", dark.surface.input),
            emptyCell: color("{colors.gray.50}", dark.surface.emptyCell),
            rest: color("{colors.gray.100}", dark.surface.rest),
            subtle: color("{colors.gray.50}", dark.surface.input),
            muted: color("{colors.gray.100}", dark.surface.inset),
            emphasized: color("{colors.gray.200}", dark.surface.rest),
            backdrop: color("{colors.blackAlpha.500}", dark.surface.backdrop + "c7"),
            error: color("{colors.red.50}", dark.status.dangerSurface),
            warning: color("{colors.orange.50}", dark.status.warningSurface),
            info: color("{colors.blue.50}", dark.status.infoSurface),
            success: color("{colors.green.50}", dark.accent.subtle),
          },
          fg: {
            DEFAULT: color("#161b23", dark.text.primary),
            // Categorical fills are not primary action surfaces. Preserve contrast
            // when switching between dark track colors and light pastel tracks.
            onTrack: color("#161b23", "#ffffff"),
            muted: color("#4e5967", dark.text.secondary),
            subtle: color("{colors.gray.400}", dark.text.muted),
            disabled: color("#64748b", dark.text.disabled),
            error: color("{colors.red.500}", dark.status.danger),
            warning: color("{colors.orange.600}", dark.status.warning),
            info: color("{colors.blue.600}", dark.data.blue),
            success: color("{colors.green.600}", dark.accent.text),
          },
          border: {
            DEFAULT: color("#dce1e7", dark.border.default),
            control: color("#64748b", dark.border.control),
            muted: color("{colors.gray.100}", dark.border.default),
            subtle: color("{colors.gray.50}", dark.border.default),
            emphasized: color("{colors.gray.300}", dark.border.control),
            error: color("{colors.red.500}", dark.status.danger),
            warning: color("{colors.orange.500}", dark.status.warning),
            info: color("{colors.blue.500}", dark.data.blue),
            success: color("{colors.green.500}", dark.accent.solid),
          },
          focusRing: color("#08756d", dark.accent.solid),
          teal: {
            solid: color("#08665e", dark.accent.solid),
            contrast: color("#ffffff", dark.text.onAccent),
            fg: color("#075e56", dark.accent.text),
            subtle: color("#d9f2ed", dark.accent.subtle),
            muted: color("#bfe7df", "#2a4b47"),
            border: color("#47867d", "#65958c"),
            focusRing: color("{colors.teal.500}", dark.accent.solid),
          },
          red: {
            fg: color("{colors.red.700}", dark.status.danger),
            subtle: color("{colors.red.100}", dark.status.dangerSurface),
            border: color("{colors.red.500}", dark.status.danger),
          },
          orange: {
            fg: color("{colors.orange.700}", dark.status.warning),
            subtle: color("{colors.orange.100}", dark.status.warningSurface),
            border: color("{colors.orange.500}", dark.status.warning),
          },
          blue: {
            fg: color("{colors.blue.700}", dark.data.blue),
            subtle: color("{colors.blue.100}", dark.status.infoSurface),
            border: color("{colors.blue.500}", dark.data.blue),
          },
          cyan: {
            fg: color("{colors.cyan.700}", dark.data.cyan),
          },
          purple: {
            fg: color("{colors.purple.700}", dark.data.indigo),
          },
          gray: {
            fg: color("{colors.gray.800}", dark.text.muted),
            subtle: color("{colors.gray.100}", dark.surface.inset),
            muted: color("{colors.gray.200}", dark.surface.rest),
            border: color("{colors.gray.200}", dark.border.default),
          },
        },
      },
      slotRecipes: {
        drawer: defineSlotRecipe({
          slots: drawerAnatomy.keys(),
          base: { backdrop: { bg: "bg.backdrop" } },
        }),
        dialog: defineSlotRecipe({
          slots: dialogAnatomy.keys(),
          base: { backdrop: { bg: "bg.backdrop" } },
        }),
        segmentGroup: defineSlotRecipe({
          slots: ["root", "item", "indicator"],
          base: {
            root: {
              bg: "bg.inset",
              borderWidth: "1px",
              borderColor: "border",
              boxShadow: "none",
              "--segment-indicator-bg": "colors.colorPalette.solid",
              "--segment-indicator-shadow": "none",
            },
            item: {
              "&[data-state=unchecked]:not([data-disabled]):hover": { bg: "bg.panel" },
              "&[data-state=checked]": { color: "colorPalette.contrast" },
              "&[data-state=checked][data-ssr]": {
                bg: "colorPalette.solid",
                shadow: "none",
              },
            },
          },
        }),
        nativeSelect: defineSlotRecipe({
          slots: ["root", "field", "indicator"],
          variants: {
            size: {
              md: {
                root: { "--select-field-height": { base: "sizes.11", md: "sizes.10" } },
                field: { textStyle: fieldTextSize },
              },
            },
            variant: {
              outline: {
                field: {
                  bg: "bg.input",
                  borderColor: "border.control",
                  _disabled: { _dark: { opacity: 1, color: "fg.disabled" } },
                },
              },
            },
          },
        }),
      },
      recipes: {
        button: defineRecipe({
          base: {
            minH: { base: "11", md: "unset" },
            fontWeight: "semibold",
            maxW: "full",
            whiteSpace: "normal",
            overflowWrap: "anywhere",
          },
          variants: {
            variant: {
              outline: {
                color: "fg",
                borderColor: { base: "border", _dark: "border.control" },
                bg: { _dark: "bg.panel" },
                _hover: { bg: "bg.inset" },
                _disabled: { _dark: { opacity: 1, color: "fg.disabled", bg: "bg.input" } },
              },
              solid: {
                _disabled: {
                  _dark: {
                    opacity: 1,
                    bg: "bg.input",
                    color: "fg.disabled",
                    borderColor: "border.control",
                  },
                },
              },
            },
          },
        }),
        input: defineRecipe({
          variants: {
            size: { md: { minH: { base: "11", md: "10" }, textStyle: fieldTextSize } },
            variant: {
              outline: {
                bg: "bg.input",
                borderColor: "border.control",
                _disabled: { _dark: { opacity: 1, color: "fg.disabled" } },
              },
            },
          },
        }),
        textarea: defineRecipe({
          variants: {
            size: { md: { textStyle: fieldTextSize } },
            variant: {
              outline: {
                bg: "bg.input",
                borderColor: "border.control",
                _disabled: { _dark: { opacity: 1, color: "fg.disabled" } },
              },
            },
          },
        }),
      },
    },
  }),
);
