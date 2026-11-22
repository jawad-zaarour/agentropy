import { describe, expect, it } from "vitest";
import { attrLabel, attrValue, formatBytes, formatCompact, formatCount, formatRelative, formatTime, plural } from "./format";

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

  it("shortens download and star counts", () => {
    expect(formatCompact(907)).toBe("907");
    expect(formatCompact(22185)).toBe("22.2k");
    expect(formatCompact(3000)).toBe("3k");
    expect(formatCompact(1_250_000)).toBe("1.3M");
  });

  it("picks the singular for exactly one", () => {
    expect(plural(1, "skill")).toBe("1 skill");
    expect(plural(0, "skill")).toBe("0 skills");
    expect(plural(1200, "entry", "entries")).toBe("1 200 entries");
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

describe("formatRelative", () => {
  const now = new Date(2026, 10, 19, 12, 0).getTime();
  const minute = 60_000;

  it("counts in the largest unit that fits", () => {
    expect(formatRelative(now - 20_000, now)).toBe("just now");
    expect(formatRelative(now - 5 * minute, now)).toBe("5 min ago");
    expect(formatRelative(now - 3 * 60 * minute, now)).toBe("3 h ago");
    expect(formatRelative(now - 2 * 24 * 60 * minute, now)).toBe("2 d ago");
  });

  it("falls back to the date after a month, and a dash when unknown", () => {
    expect(formatRelative(new Date(2026, 7, 1, 9, 0).getTime(), now)).toBe("2026-08-01");
    expect(formatRelative(null, now)).toBe("—");
  });
});

describe("attributes", () => {
  it("turns camelCase keys into labels", () => {
    expect(attrLabel("transcriptBytes")).toBe("Transcript bytes");
    expect(attrLabel("argument-hint")).toBe("Argument hint");
  });

  it("writes acronyms in capitals and uses plainer words where the key is jargon", () => {
    expect(attrLabel("sessionId")).toBe("Session ID");
    expect(attrLabel("pluginId")).toBe("Plugin ID");
    expect(attrLabel("usedMcpServers")).toBe("MCP servers used");
    expect(attrLabel("cwd")).toBe("Working folder");
    // A key that only contains the letters is left alone.
    expect(attrLabel("hidden")).toBe("Hidden");
  });

  it("shows a timestamp as a local time", () => {
    const iso = new Date(2026, 10, 19, 9, 5).toISOString();
    expect(attrValue("lastActivity", iso)).toBe("2026-11-19 09:05");
    expect(attrValue("version", "2.4.0")).toBe("2.4.0");
  });

  it("renders values by type", () => {
    expect(attrValue("transcriptBytes", 2048)).toBe("2.0 KB");
    expect(attrValue("sessions", 1200)).toBe("1 200");
    expect(attrValue("autoMemory", true)).toBe("Yes");
    expect(attrValue("envNames", ["A", "B"])).toBe("A, B");
    expect(attrValue("knownFrom", ["state"])).toBe("state");
    expect(attrValue("envNames", [])).toBe("—");
    expect(attrValue("gitBranch", null)).toBe("—");
  });

  it("renders what a session used as names with counts", () => {
    const used = [
      { name: "code-review", count: 1200, id: "skill:1" },
      { name: "claude.ai Gmail", count: 3, id: null },
      { name: "no-count" },
    ];
    expect(attrValue("usedSkills", used)).toBe("code-review ×1 200, claude.ai Gmail ×3, no-count");
    expect(attrValue("odd", [{ other: 1 }])).toBe('{"other":1}');
  });
});
