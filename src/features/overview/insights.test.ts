import { describe, expect, it } from "vitest";
import { sampleInventory } from "../../lib/sample";
import { diskSegments, sharePercents } from "./insights";

/** The points written out, with "<1%" counted as none. */
function total(labels: string[]): number {
  return labels.reduce((sum, label) => sum + (label.startsWith("<") ? 0 : Number.parseInt(label, 10)), 0);
}

describe("sharePercents", () => {
  it("adds up to exactly 100", () => {
    expect(sharePercents([1, 1, 1])).toEqual(["34%", "33%", "33%"]);
    expect(total(sharePercents([1, 1, 1, 1, 1, 1]))).toBe(100);
    expect(total(sharePercents([9651, 1084, 473, 283, 87, 52]))).toBe(100);
    expect(sharePercents([50, 50])).toEqual(["50%", "50%"]);
    expect(sharePercents([7])).toEqual(["100%"]);
  });

  it("never calls a part that is there 0%", () => {
    expect(sharePercents([99_999, 1])).toEqual(["100%", "<1%"]);
    expect(sharePercents([1000, 3, 2])).toEqual(["100%", "<1%", "<1%"]);
  });

  it("keeps an empty part at 0% and copes with nothing at all", () => {
    expect(sharePercents([10, 0])).toEqual(["100%", "0%"]);
    expect(sharePercents([0, 0])).toEqual(["0%", "0%"]);
    expect(sharePercents([])).toEqual([]);
    expect(sharePercents([Number.NaN, -5, 5])).toEqual(["0%", "0%", "100%"]);
  });

  it("gives the storage legend of the sample data honest numbers", () => {
    const segments = diskSegments(sampleInventory().disk, 5);
    const labels = sharePercents(segments.map((segment) => segment.bytes));
    expect(total(labels)).toBe(100);
    segments.forEach((segment, index) => {
      expect(segment.bytes > 0 && labels[index] === "0%").toBe(false);
    });
  });
});
