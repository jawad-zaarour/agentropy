import { describe, expect, it } from "vitest";
import appIcon from "../../docs/logo/app-icon.svg?raw";
import icon from "../../docs/logo/icon.svg?raw";
import reversed from "../../docs/logo/icon-reversed.svg?raw";
import markDark from "../../docs/logo/mark-dark.svg?raw";
import markLight from "../../docs/logo/mark-light.svg?raw";
import favicon from "../../public/favicon.svg?raw";
import { LOGO } from "./logo";

const drawings = { favicon, icon, reversed, markDark, markLight, appIcon };

/** The value of an attribute in every element of that name. */
function attributes(svg: string, element: string, attribute: string): string[] {
  const found: string[] = [];
  for (const tag of svg.match(new RegExp(`<${element}\\b[^>]*>`, "g")) ?? []) {
    const value = new RegExp(`\\s${attribute}="([^"]*)"`).exec(tag);
    if (value) {
      found.push(value[1]);
    }
  }
  return found;
}

describe("the logo", () => {
  it.each(Object.entries(drawings))("is the same drawing in %s as in the sidebar", (_name, svg) => {
    // The ring and the stem, and nothing else that is drawn as a line.
    expect(attributes(svg, "path", "d")).toEqual([LOGO.bowl, LOGO.stem]);
    expect(new Set(attributes(svg, "path", "stroke-width"))).toEqual(new Set([String(LOGO.weight)]));
    expect(new Set(attributes(svg, "path", "stroke-linecap"))).toEqual(new Set(["round"]));
    // The particles, nearest first.
    const circles = attributes(svg, "circle", "cx").map((cx, index) => [
      Number(cx),
      Number(attributes(svg, "circle", "cy")[index]),
      Number(attributes(svg, "circle", "r")[index]),
    ]);
    expect(circles).toEqual(LOGO.particles.map((particle) => [...particle]));
  });

  it("is drawn on a square of the size the sidebar uses, except for the app icon", () => {
    for (const [name, svg] of Object.entries(drawings)) {
      const viewBox = attributes(svg, "svg", "viewBox")[0];
      expect(viewBox, name).toBe(name === "appIcon" ? "0 0 512 512" : `0 0 ${LOGO.size} ${LOGO.size}`);
    }
  });

  it("fills the app icon with the mark alone: no tile, one colour, in the middle of the square", () => {
    // A taskbar draws the icon at 16 to 48 pixels: on a tile the letter was a few pixels wide.
    expect(attributes(appIcon, "rect", "width")).toEqual([]);
    const colours = new Set([...attributes(appIcon, "path", "stroke"), ...attributes(appIcon, "g", "fill")]);
    expect(colours.size).toBe(1);
    // What the mark covers on its square of 96: the ring, the stem and the furthest particle, with the width of the line.
    const half = LOGO.weight / 2;
    const [farX, farY, farR] = LOGO.particles[2];
    const box = { left: farX - farR, top: farY - farR, right: 64.75 + half, bottom: 66 + half };
    const transform = attributes(appIcon, "g", "transform")[0];
    const [, x, y, scale] = /translate\((-?[\d.]+) (-?[\d.]+)\) scale\(([\d.]+)\)/.exec(transform) ?? [];
    const at = (value: number, moved: string) => value * Number(scale) + Number(moved);
    const margins = [at(box.left, x), at(box.top, y), 512 - at(box.right, x), 512 - at(box.bottom, y)];
    // In the middle, and close to the edge without touching it.
    expect(margins[0]).toBeCloseTo(margins[2], 0);
    expect(margins[1]).toBeCloseTo(margins[3], 0);
    for (const margin of margins) {
      expect(margin).toBeGreaterThan(512 * 0.04);
      expect(margin).toBeLessThan(512 * 0.08);
    }
  });

  it("has particles that shrink and draw apart as they leave the ring", () => {
    const [near, middle, far] = LOGO.particles;
    expect(near[2]).toBeGreaterThan(middle[2]);
    expect(middle[2]).toBeGreaterThan(far[2]);
    // Each is about three quarters the size of the one before, and no wider than the line.
    expect(middle[2] / near[2]).toBeCloseTo(0.75, 1);
    expect(far[2] / middle[2]).toBeCloseTo(0.75, 1);
    expect(near[2] * 2).toBeLessThan(LOGO.weight);
    // They lie on one diagonal: each step moves as far left as it moves up.
    for (const [from, to] of [
      [near, middle],
      [middle, far],
    ]) {
      expect(from[0] - to[0]).toBeCloseTo(from[1] - to[1], 1);
    }
    const gap = (from: readonly number[], to: readonly number[]) => Math.hypot(from[0] - to[0], from[1] - to[1]) - from[2] - to[2];
    expect(gap(near, middle)).toBeGreaterThan(2);
    expect(gap(middle, far)).toBeGreaterThan(gap(near, middle));
  });
});
