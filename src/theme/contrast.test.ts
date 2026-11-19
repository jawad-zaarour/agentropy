import { describe, expect, it } from "vitest";
import { contrastRatio, luminance } from "./contrast";
import { THEME_NAMES, THEMES } from "./tokens";

// WCAG 2.x thresholds.
const AAA_TEXT = 7;
const AA_TEXT = 4.5;
const AA_NON_TEXT = 3;

describe("contrast maths", () => {
  it("matches the reference values", () => {
    expect(luminance("#000000")).toBe(0);
    expect(luminance("#FFFFFF")).toBeCloseTo(1, 5);
    expect(contrastRatio("#000000", "#FFFFFF")).toBeCloseTo(21, 5);
    expect(contrastRatio("#777777", "#FFFFFF")).toBeCloseTo(4.48, 2);
  });
});

describe.each(THEME_NAMES)("%s theme", (name) => {
  const theme = THEMES[name];
  const backgrounds = [
    ["bg", theme.bg],
    ["bgRaised", theme.bgRaised],
  ] as const;

  it("never uses pure black as the background", () => {
    expect(theme.bg.toUpperCase()).not.toBe("#000000");
  });

  it.each(backgrounds)("body text is AAA on %s", (_label, background) => {
    expect(contrastRatio(theme.fg, background)).toBeGreaterThanOrEqual(AAA_TEXT);
  });

  it.each(backgrounds)("secondary, accent, cyan and danger text are at least AA on %s", (_label, background) => {
    for (const colour of [theme.fgDim, theme.accent, theme.cyan, theme.danger]) {
      expect(contrastRatio(colour, background), `${colour} on ${background}`).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });

  it.each(backgrounds)("borders are visible on %s", (_label, background) => {
    expect(contrastRatio(theme.border, background)).toBeGreaterThanOrEqual(AA_NON_TEXT);
  });

  it("inverse video (selection, badges) stays readable", () => {
    expect(contrastRatio(theme.bg, theme.fg)).toBeGreaterThanOrEqual(AAA_TEXT);
    expect(contrastRatio(theme.bg, theme.accent)).toBeGreaterThanOrEqual(AA_TEXT);
    expect(contrastRatio(theme.bg, theme.danger)).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it("the focus ring is visible", () => {
    expect(contrastRatio(theme.accent, theme.bg)).toBeGreaterThanOrEqual(AA_NON_TEXT);
  });
});
