import { describe, expect, it } from "vitest";
import type { Entity, Kind } from "../../lib/api";
import type { Usage } from "../../lib/usage";
import {
  compareEntities,
  keepListed,
  matchesShow,
  parseShow,
  rangeBetween,
  type ShowContext,
  showApplies,
  showChoices,
  showLabel,
  sortChoices,
  sortId,
} from "./shows";

const NOW = new Date(2026, 10, 22, 12, 0, 0).getTime();
const DAY = 24 * 60 * 60 * 1000;

function item(kind: Kind, id: string, more: Partial<Entity> = {}): Entity {
  return {
    id,
    provider: "claude",
    kind,
    name: id,
    description: null,
    scope: "user",
    project: null,
    source: { path: `/x/${id}`, pointer: null },
    status: "active",
    consumers: [],
    sizeBytes: 0,
    modifiedMs: null,
    sensitive: false,
    attrs: {},
    ...more,
  };
}

function session(id: string, started: number, last: number): Entity {
  return item("session", id, {
    modifiedMs: last,
    attrs: { started: new Date(started).toISOString(), lastActivity: new Date(last).toISOString() },
  });
}

const used: Usage = { sessions: 3, uses: 7, lastUsedMs: null } as unknown as Usage;
const context: ShowContext = {
  usage: new Map([["skill-used", used]]),
  duplicateIds: new Set(["skill-twice"]),
  overriddenIds: new Set(["skill-hidden"]),
  nowMs: NOW,
};

describe("a narrowing read from the address", () => {
  it("accepts the known ones and a calendar day, and nothing else", () => {
    expect(parseShow("unused")).toBe("unused");
    expect(parseShow("old")).toBe("old");
    expect(parseShow("day-2026-11-03")).toBe("day-2026-11-03");
    expect(parseShow("day-3-nov")).toBeNull();
    expect(parseShow("anything")).toBeNull();
    expect(parseShow("")).toBeNull();
    expect(parseShow(null)).toBeNull();
  });

  it("applies only to the kinds it means something for", () => {
    expect(showApplies("skill", "unused")).toBe(true);
    expect(showApplies("session", "unused")).toBe(false);
    expect(showApplies("session", "old")).toBe(true);
    expect(showApplies("skill", "old")).toBe(false);
    expect(showApplies("skill", "duplicated")).toBe(true);
    expect(showApplies("agent", "duplicated")).toBe(false);
    expect(showApplies("session", "day-2026-11-03")).toBe(true);
    expect(showApplies("hook", "attention")).toBe(true);
  });
});

describe("matching", () => {
  it("finds what has no recorded use, among the kinds whose use is recorded", () => {
    expect(matchesShow(item("skill", "skill-used"), "unused", context)).toBe(false);
    expect(matchesShow(item("skill", "skill-idle"), "unused", context)).toBe(true);
    // A hook's use is not recorded at all: it is never called unused.
    expect(matchesShow(item("hook", "a-hook"), "unused", context)).toBe(false);
  });

  it("finds what needs attention and what is duplicated", () => {
    expect(matchesShow(item("skill", "a", { status: "broken" }), "attention", context)).toBe(true);
    expect(matchesShow(item("skill", "a", { status: "disabled" }), "attention", context)).toBe(true);
    expect(matchesShow(item("skill", "a"), "attention", context)).toBe(false);
    expect(matchesShow(item("skill", "skill-twice"), "duplicated", context)).toBe(true);
    expect(matchesShow(item("skill", "skill-once"), "duplicated", context)).toBe(false);
  });

  it("finds what another item of the same name is used instead of", () => {
    expect(matchesShow(item("skill", "skill-hidden"), "overridden", context)).toBe(true);
    expect(matchesShow(item("skill", "skill-used"), "overridden", context)).toBe(false);
    expect(showApplies("mcp-server", "overridden")).toBe(true);
    expect(showApplies("hook", "overridden")).toBe(false);
  });

  it("calls a session old after thirty days without activity", () => {
    expect(matchesShow(session("recent", NOW - 40 * DAY, NOW - 29 * DAY), "old", context)).toBe(false);
    expect(matchesShow(session("stale", NOW - 40 * DAY, NOW - 31 * DAY), "old", context)).toBe(true);
    expect(matchesShow(item("session", "no-dates"), "old", context)).toBe(false);
  });

  it("finds the sessions of a day by the day they started or were last active, in local time", () => {
    const start = new Date(2026, 10, 3, 23, 30).getTime();
    const end = new Date(2026, 10, 5, 0, 30).getTime();
    const long = session("long", start, end);
    expect(matchesShow(long, "day-2026-11-03", context)).toBe(true);
    expect(matchesShow(long, "day-2026-11-05", context)).toBe(true);
    // Not the day in between: only the two ends are recorded.
    expect(matchesShow(long, "day-2026-11-04", context)).toBe(false);
    expect(matchesShow(item("skill", "s"), "day-2026-11-03", context)).toBe(false);
  });
});

describe("the choices offered for a list", () => {
  const skills = [item("skill", "skill-used"), item("skill", "skill-idle"), item("skill", "skill-twice", { status: "broken" })];

  it("offers what matches something, with the count", () => {
    const choices = showChoices("skill", skills, context, null);
    expect(choices.map((choice) => [choice.show, choice.count])).toEqual([
      ["unused", 2],
      ["attention", 1],
      ["duplicated", 1],
    ]);
    expect(choices[0].label).toBe("No recorded use (2)");
  });

  it("offers nothing when nothing matches, except the one in use", () => {
    const healthy = [item("skill", "skill-used")];
    expect(showChoices("skill", healthy, context, null)).toEqual([]);
    expect(showChoices("skill", healthy, context, "attention").map((choice) => choice.show)).toEqual(["attention"]);
  });

  it("keeps a day that is in use among the choices of the sessions list", () => {
    const sessions = [session("a", new Date(2026, 10, 3, 9).getTime(), new Date(2026, 10, 3, 10).getTime())];
    const choices = showChoices("session", sessions, context, "day-2026-11-03");
    expect(choices.map((choice) => [choice.show, choice.count])).toEqual([["day-2026-11-03", 1]]);
  });

  it("names a day in words", () => {
    expect(showLabel("day-2026-11-03")).toContain("2026");
    expect(showLabel("old")).toBe("Older than 30 days");
  });
});

describe("sorting", () => {
  it("offers use only where use is recorded", () => {
    expect(sortChoices("skill").map((choice) => choice.id)).toContain("used-desc");
    expect(sortChoices("session").map((choice) => choice.id)).not.toContain("used-desc");
  });

  it("names every order so that the menu and the column headers agree", () => {
    for (const choice of sortChoices("skill")) {
      expect(sortId(choice.sort)).toBe(choice.id);
    }
  });

  it("orders by use, size, date and name, and never leaves two rows tied", () => {
    const a = item("skill", "skill-used", { name: "beta", sizeBytes: 10, modifiedMs: 5 });
    const b = item("skill", "skill-idle", { name: "Alpha", sizeBytes: 20, modifiedMs: 9 });
    const by = (key: "name" | "size" | "modified" | "used", descending: boolean) =>
      [a, b].sort((x, y) => compareEntities(x, y, { key, descending }, context.usage)).map((entity) => entity.name);
    expect(by("name", false)).toEqual(["Alpha", "beta"]);
    expect(by("size", true)).toEqual(["Alpha", "beta"]);
    expect(by("modified", false)).toEqual(["beta", "Alpha"]);
    expect(by("used", true)).toEqual(["beta", "Alpha"]);
    const twin = item("skill", "zz", { name: "beta", sizeBytes: 10, modifiedMs: 5 });
    expect(compareEntities(a, twin, { key: "size", descending: false }, context.usage)).not.toBe(0);
  });
});

describe("a range of rows", () => {
  const ids = ["a", "b", "c", "d", "e"];
  it("runs from one row to the other, whichever comes first", () => {
    expect(rangeBetween(ids, "b", "d")).toEqual(["b", "c", "d"]);
    expect(rangeBetween(ids, "d", "b")).toEqual(["b", "c", "d"]);
    expect(rangeBetween(ids, "c", "c")).toEqual(["c"]);
  });
  it("is the clicked row alone when the other end is no longer listed", () => {
    expect(rangeBetween(ids, "gone", "c")).toEqual(["c"]);
    expect(rangeBetween(ids, "c", "gone")).toEqual([]);
  });
});

describe("ticks and the rows that are listed", () => {
  const rows = (...ids: string[]) => ids.map((id) => ({ id }));
  it("drops the tick of a row that a filter took out of the list", () => {
    const ticked = new Set(["a", "b", "c"]);
    expect([...keepListed(ticked, rows("a", "c", "d"))]).toEqual(["a", "c"]);
    expect(keepListed(ticked, rows()).size).toBe(0);
  });
  it("hands back the same set when every ticked row is still listed", () => {
    const ticked = new Set(["a", "b"]);
    expect(keepListed(ticked, rows("b", "a", "z"))).toBe(ticked);
    const none = new Set<string>();
    expect(keepListed(none, rows("a"))).toBe(none);
  });
});
