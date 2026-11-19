import { describe, expect, it } from "vitest";
import { attrLabel, attrValue, formatBytes, formatCount, formatTime, padCount } from "./format";

describe("formatBytes", () => {
  it("uses binary units with one decimal", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(10.9 * 1024 ** 3)).toBe("10.9 GB");
  });

  it("treats nonsense as zero", () => {
    expect(formatBytes(-5)).toBe("0 B");
    expect(formatBytes(Number.NaN)).toBe("0 B");
  });
});

describe("counts", () => {
  it("groups thousands with a space", () => {
    expect(formatCount(7)).toBe("7");
    expect(formatCount(12345)).toBe("12 345");
  });

  it("pads like an instrument display", () => {
    expect(padCount(27, 4)).toEqual({ zeros: "00", digits: "27" });
    expect(padCount(12345, 4)).toEqual({ zeros: "", digits: "12345" });
  });
});

describe("formatTime", () => {
  it("shows a dash when the time is unknown", () => {
    expect(formatTime(null)).toBe("—");
    expect(formatTime(undefined)).toBe("—");
  });

  it("formats as YYYY-MM-DD HH:MM", () => {
    expect(formatTime(new Date(2026, 10, 19, 9, 5).getTime())).toBe("2026-11-19 09:05");
  });
});

describe("attributes", () => {
  it("turns camelCase keys into labels", () => {
    expect(attrLabel("transcriptBytes")).toBe("TRANSCRIPT BYTES");
    expect(attrLabel("argument-hint")).toBe("ARGUMENT HINT");
  });

  it("renders values by type", () => {
    expect(attrValue("transcriptBytes", 2048)).toBe("2.0 KB");
    expect(attrValue("sessions", 1200)).toBe("1 200");
    expect(attrValue("autoMemory", true)).toBe("YES");
    expect(attrValue("envNames", ["A", "B"])).toBe("A  B");
    expect(attrValue("envNames", [])).toBe("—");
    expect(attrValue("gitBranch", null)).toBe("—");
  });

  it("renders what a session used as names with counts", () => {
    const used = [
      { name: "code-review", count: 1200, id: "skill:1" },
      { name: "claude.ai Gmail", count: 3, id: null },
      { name: "no-count" },
    ];
    expect(attrValue("usedSkills", used)).toBe("code-review ×1 200  claude.ai Gmail ×3  no-count");
    expect(attrValue("odd", [{ other: 1 }])).toBe('{"other":1}');
  });
});
