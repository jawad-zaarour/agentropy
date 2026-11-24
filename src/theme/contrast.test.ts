import { describe, expect, it } from "vitest";
import { contrastRatio, luminance } from "./contrast";
import { resolveTheme, THEME_NAMES, THEMES } from "./tokens";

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

describe("theme mode", () => {
  it("follows the operating system only when set to system", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });
});

describe.each(THEME_NAMES)("%s theme", (name) => {
  const theme = THEMES[name];
  const backgrounds = [
    ["bg", theme.bg],
    ["sidebar", theme.sidebar],
    ["surface", theme.surface],
    ["raised", theme.raised],
  ] as const;
  const tinted = [
    ["accent", theme.accent, theme.accentSoft],
    ["success", theme.success, theme.successSoft],
    ["warn", theme.warn, theme.warnSoft],
    ["danger", theme.danger, theme.dangerSoft],
    ["violet", theme.violet, theme.violetSoft],
    ["teal", theme.teal, theme.tealSoft],
  ] as const;

  it("never uses pure black as the background", () => {
    expect(theme.bg.toUpperCase()).not.toBe("#000000");
  });

  it.each(backgrounds)("body text is AAA on %s", (_label, background) => {
    expect(contrastRatio(theme.fg, background)).toBeGreaterThanOrEqual(AAA_TEXT);
  });

  it.each(backgrounds)("secondary and coloured text are at least AA on %s", (_label, background) => {
    const colours = [theme.fgDim, ...tinted.map(([, colour]) => colour)];
    for (const colour of colours) {
      expect(contrastRatio(colour, background), `${colour} on ${background}`).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });

  it.each(tinted)("%s text is AA on its own tint (badges)", (_label, colour, soft) => {
    expect(contrastRatio(colour, soft)).toBeGreaterThanOrEqual(AA_TEXT);
    expect(contrastRatio(theme.fg, soft)).toBeGreaterThanOrEqual(AAA_TEXT);
  });

  it.each(backgrounds)("control edges are visible on %s", (_label, background) => {
    expect(contrastRatio(theme.lineStrong, background)).toBeGreaterThanOrEqual(AA_NON_TEXT);
  });

  it("the primary button and the selected navigation entry stay readable", () => {
    expect(contrastRatio(theme.onPrimary, theme.primary)).toBeGreaterThanOrEqual(AAA_TEXT);
  });

  it("the cursor of the logo stands out on its tile", () => {
    expect(contrastRatio(theme.accentOnPrimary, theme.primary)).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it("chart colours stand out from the surfaces a chart is drawn on", () => {
    // The three were checked together for colour-blind readers with the data-viz palette validator.
    // Here: each is a mark that can be seen. Names and numbers are always written beside the bars.
    const series = [theme.series1, theme.series2, theme.series3];
    expect(new Set(series.map((colour) => colour.toUpperCase())).size).toBe(3);
    for (const colour of series) {
      for (const background of [theme.surface, theme.raised]) {
        expect(contrastRatio(colour, background), `${colour} on ${background}`).toBeGreaterThanOrEqual(2.4);
      }
    }
  });

  it("the focus ring is visible on every background", () => {
    for (const [, background] of backgrounds) {
      expect(contrastRatio(theme.accent, background)).toBeGreaterThanOrEqual(AA_NON_TEXT);
    }
  });
});
