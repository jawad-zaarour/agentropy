import { describe, expect, it } from "vitest";
import { formatHash, HOME, listOf, parseHash, sameScreen, type View } from "./routes";

describe("the address of a screen", () => {
  const views: View[] = [
    HOME,
    { type: "map", focus: null },
    { type: "map", focus: "skill:C:\\Users\\me\\.claude\\skills\\a b/SKILL.md" },
    { type: "discover", kind: "agent" },
    listOf("mcp-server"),
    { type: "kind", kind: "skill", project: "c:/work/app & co", selected: "skill:x?y=1" },
    { type: "kind", kind: "skill", project: null, selected: null, show: "unused" },
    { type: "kind", kind: "session", project: "c:/work/app", selected: null, sort: "size-desc" },
    { type: "kind", kind: "session", project: "c:/work/app", selected: "session:1", show: "day-2026-11-03" },
    { type: "duplicates" },
    { type: "trash" },
  ];

  it.each(views)("reads back what it wrote: %o", (view) => {
    expect(parseHash(formatHash(view))).toEqual(view);
  });

  it("opens the overview for an empty or unknown address", () => {
    expect(parseHash("")).toEqual(HOME);
    expect(parseHash("#/")).toEqual(HOME);
    expect(parseHash("#/nonsense")).toEqual(HOME);
    expect(parseHash("#/list/not-a-kind")).toEqual(HOME);
  });

  it("falls back to skills for an unknown catalog section", () => {
    expect(parseHash("#/discover/widgets")).toEqual({ type: "discover", kind: "skill" });
  });

  it("survives a badly encoded item id", () => {
    expect(parseHash("#/map/%E0%A4%A")).toEqual({ type: "map", focus: null });
  });
});

describe("sameScreen", () => {
  it("ignores what is selected, but not which list is showing", () => {
    expect(sameScreen(listOf("skill"), { type: "kind", kind: "skill", project: "p", selected: "s" })).toBe(true);
    expect(sameScreen(listOf("skill"), listOf("agent"))).toBe(false);
    expect(sameScreen({ type: "map", focus: null }, { type: "map", focus: "x" })).toBe(true);
    expect(sameScreen(HOME, { type: "trash" })).toBe(false);
  });
});
