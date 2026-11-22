import { describe, expect, it } from "vitest";
import type { Entity } from "./api";
import { sampleInventory } from "./sample";
import { usageByEntity, usedEntries } from "./usage";

function session(id: string, attrs: Record<string, unknown>): Entity {
  return {
    id,
    provider: "claude",
    kind: "session",
    scope: "project",
    name: id,
    description: null,
    source: { path: id, pointer: null },
    project: "c:/work/app",
    consumers: [],
    status: "active",
    sizeBytes: 0,
    modifiedMs: null,
    sensitive: false,
    attrs,
  };
}

describe("usedEntries", () => {
  it("reads names, counts and ids, and skips anything malformed", () => {
    const entity = session("s", { usedSkills: [{ name: "a", count: 3, id: "skill:a" }, { name: "b" }, "junk", { count: 2 }, null] });
    expect(usedEntries(entity, "usedSkills")).toEqual([
      { name: "a", count: 3, id: "skill:a", builtIn: false },
      { name: "b", count: 1, id: null, builtIn: false },
    ]);
    expect(usedEntries(entity, "usedAgents")).toEqual([]);
  });
});

describe("usageByEntity", () => {
  it("counts sessions and total uses per item", () => {
    const usage = usageByEntity([
      session("one", { usedSkills: [{ name: "a", count: 3, id: "skill:a" }], usedMcpServers: [{ name: "db", count: 7, id: "mcp:db" }] }),
      session("two", { usedSkills: [{ name: "a", count: 1, id: "skill:a" }] }),
    ]);
    expect(usage.get("skill:a")).toEqual({ sessions: 2, uses: 4 });
    expect(usage.get("mcp:db")).toEqual({ sessions: 1, uses: 7 });
  });

  it("counts two names for one item as one session, and ignores uses with no local item", () => {
    const usage = usageByEntity([
      session("one", {
        usedSkills: [
          { name: "paint", count: 1, id: "skill:paint" },
          { name: "demo:paint", count: 3, id: "skill:paint" },
          { name: "pdf", count: 9, id: null },
        ],
      }),
    ]);
    expect(usage.get("skill:paint")).toEqual({ sessions: 1, uses: 4 });
    expect(usage.size).toBe(1);
  });

  it("only points at items that exist in the sample data", () => {
    const inventory = sampleInventory();
    const ids = new Set(inventory.entities.map((entity) => entity.id));
    const usage = usageByEntity(inventory.entities);
    expect(usage.size).toBeGreaterThan(0);
    for (const id of usage.keys()) {
      expect(ids.has(id)).toBe(true);
    }
  });
});
